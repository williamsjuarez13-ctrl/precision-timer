// PrecisionTimer engine — reads one wallet's position from an Aave v4 lending market ("spoke") over plain JSON-RPC.
//
// Read-only by construction: it sends public eth_call requests and nothing else — no wallet connection, no
// signature, no key. It cannot move funds. The same file runs in Node and in the browser (the page imports it),
// and the address it is given goes to the RPC endpoint and nowhere else.
//
// One snapshot = one block: the block number is read first and every call is pinned to it, so the health factor,
// the balances and the prices all describe the same instant.
//
// What it returns is exactly what engine/position.js takes: collateral legs, debt, and the market's liquidation
// settings — plus the market's own health factor, so the page can show that its sums agree with the chain.

// Function selectors of the spoke (ISpoke), its oracle and ERC-20 — first 4 bytes of keccak256(signature).
export const SEL = {
  reserveCount: '0x99806546',   // getReserveCount()
  account: '0xbf92857c',        // getUserAccountData(address) → riskPremium, avgCollateralFactor, healthFactor, totalCollateralValue, totalDebtValueRay, collaterals, borrows
  liqConfig: '0xe0fd5c5c',      // getLiquidationConfig() → targetHealthFactor, healthFactorForMaxBonus, liquidationBonusFactor
  oracle: '0x38013f02',         // ORACLE()
  reserve: '0x77778db3',        // getReserve(uint256) → underlying, hub, assetId, decimals, collateralRisk, flags, dynamicConfigKey
  supplied: '0xf1568a89',       // getUserSuppliedAssets(uint256,address)
  debt: '0x9b7172a6',           // getUserTotalDebt(uint256,address)
  status: '0xa2a522f1',         // getUserReserveStatus(uint256,address) → usingAsCollateral, borrowing
  userPosition: '0x869da9db',   // getUserPosition(uint256,address) → …, dynamicConfigKey (5th word)
  dynConfig: '0xec17bb00',      // getDynamicReserveConfig(uint256,uint32) → collateralFactor, maxLiquidationBonus, liquidationFee (basis points)
  price: '0xd45c35ff',          // oracle.getReservePrice(uint256) → USD, 8 decimals
  symbol: '0x95d89b41',         // ERC-20 symbol()
};
const MAX_RESERVES = 64;

export const isAddress = a => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a.trim());
const pad = x => (typeof x === 'string' ? x.toLowerCase().replace(/^0x/, '') : BigInt(x).toString(16)).padStart(64, '0');
const words = hex => (hex.slice(2).match(/.{64}/g) || []).map(w => BigInt('0x' + w));
const num = (x, decimals) => Number(x) / 10 ** decimals;
// ABI string → text (symbol() of a token)
function text(hex) {
  const w = hex.slice(2); if (w.length < 128) return '';
  const len = Number(BigInt('0x' + w.slice(64, 128))), body = w.slice(128, 128 + len * 2);
  return new TextDecoder().decode(Uint8Array.from(body.match(/../g) || [], b => parseInt(b, 16))).replace(/\0/g, '');
}

// One JSON-RPC batch, tried against each endpoint in turn. Replies are matched by id (servers may reorder them).
async function send(urls, reqs, { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  const body = JSON.stringify(reqs.map((r, id) => ({ jsonrpc: '2.0', id, ...r })));
  let last = null;
  for (const url of urls) {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: ctl.signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json(); if (!Array.isArray(j) || j.length !== reqs.length) throw new Error('unexpected reply');
      const out = new Array(reqs.length);
      for (const x of j) { if (x.error || typeof x.result !== 'string') throw new Error(x.error ? String(x.error.message || 'call failed') : 'empty reply'); out[x.id] = x.result; }
      if (out.includes(undefined)) throw new Error('incomplete reply');
      return out;
    } catch (e) { last = e.name === 'AbortError' ? new Error('timed out') : e; } finally { clearTimeout(timer); }
  }
  throw new Error('chain not reachable — ' + (last ? last.message : 'no endpoint'));
}

// → { block, at, chain: { hf, avgCf, collateral, debt }, liq: { targetHf, hfForMaxBonus, bonusFactor },
//     legs, idle, debts, debt, maxRepay, check: { hf, diff } }
// coins maps the market's token symbols to board tickers ({ 'WETH.e': 'ETH' }); a mapped token is one whose price
// moves with the market, an unmapped one (a stablecoin) is treated as flat.
export async function readPosition({ rpc, spoke, wallet, coins = {}, fetchImpl, timeoutMs }) {
  if (!isAddress(wallet)) throw new Error('not a wallet address');
  const urls = [].concat(rpc), opt = { fetchImpl, timeoutMs }, user = pad(wallet.trim());
  const [bn] = await send(urls, [{ method: 'eth_blockNumber', params: [] }], opt);
  const call = (to, data) => ({ method: 'eth_call', params: [{ to, data }, bn] });

  const [nHex, acctHex, liqHex, oracleHex] = await send(urls, [call(spoke, SEL.reserveCount), call(spoke, SEL.account + user), call(spoke, SEL.liqConfig), call(spoke, SEL.oracle)], opt);
  const n = Number(BigInt(nHex)); if (!(n >= 1 && n <= MAX_RESERVES)) throw new Error('unexpected reserve count ' + n);
  const A = words(acctHex), L = words(liqHex), oracle = '0x' + oracleHex.slice(26);
  if (A.length < 7 || L.length < 3) throw new Error('unexpected account data');
  const chain = { hf: A[2] > 10n ** 30n ? Infinity : num(A[2], 18), avgCf: num(A[1], 18), collateral: num(A[3], 26), debt: num(A[4] / 10n ** 27n, 26) };
  const liq = { targetHf: num(L[0], 18), hfForMaxBonus: num(L[1], 18), bonusFactor: num(L[2], 4) };

  const ids = Array.from({ length: n }, (_, i) => i), PER = 6;
  const r2 = await send(urls, ids.flatMap(id => [call(spoke, SEL.reserve + pad(id)), call(spoke, SEL.supplied + pad(id) + user), call(spoke, SEL.debt + pad(id) + user),
    call(spoke, SEL.status + pad(id) + user), call(spoke, SEL.userPosition + pad(id) + user), call(oracle, SEL.price + pad(id))]), opt);
  const held = ids.map(id => { const [res, sup, debt, st, up, px] = r2.slice(id * PER, id * PER + PER).map(words), decimals = Number(res[3]);
    return { id, underlying: '0x' + res[0].toString(16).padStart(40, '0'), supplied: num(sup[0], decimals), owed: num(debt[0], decimals), collateral: st[0] === 1n, key: up[4], price: num(px[0], 8) };
  }).filter(x => x.supplied > 0 || x.owed > 0);

  // token names for everything held or owed; collateral settings (under the wallet's own config key) for what is supplied
  const supplied = held.filter(x => x.supplied > 0);
  const r3 = held.length ? await send(urls, [...held.map(x => call(x.underlying, SEL.symbol)), ...supplied.map(x => call(spoke, SEL.dynConfig + pad(x.id) + pad(x.key)))], opt) : [];
  const legs = [], idle = [], debts = [];
  held.forEach((x, i) => { const token = text(r3[i]) || 'reserve ' + x.id, sym = coins[token] || token, k = supplied.indexOf(x);
    if (k >= 0) { const cfg = words(r3[held.length + k]);
      (x.collateral ? legs : idle).push({ id: x.id, token, sym, volatile: token in coins, amount: x.supplied, price: x.price, cf: num(cfg[0], 4), maxBonus: num(cfg[1], 4), fee: num(cfg[2], 4) }); }
    if (x.owed > 0) debts.push({ id: x.id, token, amount: x.owed, price: x.price, value: x.owed * x.price }); });
  const debt = debts.reduce((t, d) => t + d.value, 0), w = legs.reduce((t, l) => t + l.amount * l.price * l.cf, 0), hf = debt > 0 ? w / debt : Infinity;
  // the legs must add up to the market's own health factor; the page refuses to draw lines when they do not
  const diff = Number.isFinite(chain.hf) && Number.isFinite(hf) ? Math.abs(hf / chain.hf - 1) : (chain.hf === hf ? 0 : Infinity);
  return { block: Number(BigInt(bn)), at: Date.now(), chain, liq, legs, idle, debts, debt, maxRepay: debts.reduce((m, d) => Math.max(m, d.value), 0), check: { hf, diff } };
}
