// PrecisionTimer engine — reads one wallet's position from an Aave v4 lending market ("spoke") over plain JSON-RPC.
//
// Read-only by construction: it sends public eth_call requests and nothing else — no wallet connection, no
// signature, no key. It cannot move funds. The same file runs in Node and in the browser (the page imports it),
// and the address it is given goes to the RPC endpoint and nowhere else.
//
// One snapshot = one endpoint, one chain, one block:
//   • the endpoint first says which chain it serves and gives its newest block header (number, hash, time);
//   • every call is pinned to that block number, so the health factor, balances and prices describe one instant;
//   • the header is read again at the end — a different hash means the block was replaced (or a second server
//     behind the same address answered) and the whole read is thrown away;
//   • an endpoint that fails part-way is abandoned and the next one starts again from the top: one read never
//     mixes two servers' views of the chain.
// The block's own timestamp comes back with the position. Whether that is fresh enough to say anything is decided
// by engine/position.js → assess(), not here: a reply that arrives is not proof of a current chain.
//
// What it returns is what engine/position.js takes: collateral legs and debts (each classed as a market coin, a
// listed stablecoin or UNSUPPORTED — never silently "flat"), the collateral settings this wallet is held to and the
// market's latest ones, the oracle feed's last update where the feed exposes it, and the market's liquidation
// settings — plus the market's own health factor, so the page can show that its sums agree with the chain.

// Function selectors of the spoke (ISpoke), its oracle, a price feed and ERC-20 — first 4 bytes of keccak256(signature).
export const SEL = {
  reserveCount: '0x99806546',   // getReserveCount()
  account: '0xbf92857c',        // getUserAccountData(address) → riskPremium, avgCollateralFactor, healthFactor, totalCollateralValue, totalDebtValueRay, collaterals, borrows
  liqConfig: '0xe0fd5c5c',      // getLiquidationConfig() → targetHealthFactor, healthFactorForMaxBonus, liquidationBonusFactor
  oracle: '0x38013f02',         // ORACLE()
  reserve: '0x77778db3',        // getReserve(uint256) → underlying, hub, assetId, decimals, collateralRisk, flags, dynamicConfigKey (the market's LATEST)
  supplied: '0xf1568a89',       // getUserSuppliedAssets(uint256,address)
  debt: '0x9b7172a6',           // getUserTotalDebt(uint256,address)
  status: '0xa2a522f1',         // getUserReserveStatus(uint256,address) → usingAsCollateral, borrowing
  userPosition: '0x869da9db',   // getUserPosition(uint256,address) → …, dynamicConfigKey (5th word: the one this wallet is held to)
  dynConfig: '0xec17bb00',      // getDynamicReserveConfig(uint256,uint32) → collateralFactor, maxLiquidationBonus, liquidationFee (basis points)
  price: '0xd45c35ff',          // oracle.getReservePrice(uint256) → USD, 8 decimals
  source: '0xe4337e38',         // oracle.getReserveSource(uint256) → the price feed behind a reserve
  roundData: '0xfeaf968c',      // feed.latestRoundData() → roundId, answer, startedAt, updatedAt, answeredInRound (capped adapters do not answer it)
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

// One JSON-RPC batch against ONE endpoint. Replies are matched by id (servers may reorder them). A request marked
// `soft` may fail on its own (→ null); any other failure fails the batch.
async function batch(url, reqs, { fetchImpl = globalThis.fetch, timeoutMs = 12000 } = {}) {
  const body = JSON.stringify(reqs.map(({ soft: _s, ...r }, id) => ({ jsonrpc: '2.0', id, ...r })));
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const j = await res.json(); if (!Array.isArray(j)) throw new Error('unexpected reply');
    const out = new Array(reqs.length), seen = new Array(reqs.length).fill(false);
    for (const x of j) {
      const q = reqs[x.id]; if (!q) throw new Error('unexpected reply');
      seen[x.id] = true;
      if (x.error || x.result === undefined || x.result === null) { if (q.soft) { out[x.id] = null; continue; } throw new Error(x.error ? String(x.error.message || 'call failed') : 'empty reply'); }
      out[x.id] = x.result;
    }
    if (j.length !== reqs.length || seen.includes(false)) throw new Error('incomplete reply');
    return out;
  } catch (e) { throw e && e.name === 'AbortError' ? new Error('timed out') : e; } finally { clearTimeout(timer); }
}

// → { block, blockHash, blockTime, chainId, endpoint, at, chain: { hf, avgCf, collateral, debt },
//     liq: { targetHf, hfForMaxBonus, bonusFactor }, legs, idle, debts, debt, maxRepay, check: { hf, diff } }
//   coins   maps the market's token symbols to board tickers ({ 'WETH.e': 'ETH' }): a market coin, repriced in stress
//   stable  lists the tokens treated as a fixed number of dollars ([ 'USDC', 'USDt' ])
//   anything else is kind 'unsupported': it is reported, counted at the oracle price in the health factor, and
//   makes the assessment incomplete — it is never assumed to hold its value.
//   chainId (optional) is the chain the market lives on; an endpoint answering for another chain is refused.
export async function readPosition({ rpc, spoke, wallet, coins = {}, stable = [], chainId = null, fetchImpl, timeoutMs, now = Date.now }) {
  if (!isAddress(wallet)) throw new Error('not a wallet address');
  const urls = [].concat(rpc), ctx = { spoke, user: pad(wallet.trim()), coins, stable, chainId, opt: { fetchImpl, timeoutMs }, now };
  let last = null;
  for (let k = 0; k < urls.length; k++) { try { return await readOn(urls[k], k, ctx); } catch (e) { last = e; } }
  throw new Error('chain not reachable — ' + (last ? last.message : 'no endpoint'));
}

async function readOn(url, endpoint, { spoke, user, coins, stable, chainId, opt, now }) {
  const [cidHex, head] = await batch(url, [{ method: 'eth_chainId', params: [] }, { method: 'eth_getBlockByNumber', params: ['latest', false] }], opt);
  const cid = Number(BigInt(cidHex));
  if (chainId !== null && chainId !== undefined && cid !== Number(chainId)) throw new Error(`wrong chain (the endpoint serves chain ${cid}, the market is on ${chainId})`);
  if (!head || typeof head !== 'object' || !head.number || !head.hash || !head.timestamp) throw new Error('no block header');
  const bn = head.number, call = (to, data, soft) => ({ method: 'eth_call', params: [{ to, data }, bn], ...(soft ? { soft: true } : {}) });

  const [nHex, acctHex, liqHex, oracleHex] = await batch(url, [call(spoke, SEL.reserveCount), call(spoke, SEL.account + user), call(spoke, SEL.liqConfig), call(spoke, SEL.oracle)], opt);
  const n = Number(BigInt(nHex)); if (!(n >= 1 && n <= MAX_RESERVES)) throw new Error('unexpected reserve count ' + n);
  const A = words(acctHex), L = words(liqHex), oracle = '0x' + oracleHex.slice(26);
  if (A.length < 7 || L.length < 3) throw new Error('unexpected account data');
  const chain = { hf: A[2] > 10n ** 30n ? Infinity : num(A[2], 18), avgCf: num(A[1], 18), collateral: num(A[3], 26), debt: num(A[4] / 10n ** 27n, 26) };
  const liq = { targetHf: num(L[0], 18), hfForMaxBonus: num(L[1], 18), bonusFactor: num(L[2], 4) };

  const ids = Array.from({ length: n }, (_, i) => i), PER = 7;
  const r2 = await batch(url, ids.flatMap(id => [call(spoke, SEL.reserve + pad(id)), call(spoke, SEL.supplied + pad(id) + user), call(spoke, SEL.debt + pad(id) + user),
    call(spoke, SEL.status + pad(id) + user), call(spoke, SEL.userPosition + pad(id) + user), call(oracle, SEL.price + pad(id)), call(oracle, SEL.source + pad(id), true)]), opt);
  const held = ids.map(id => { const part = r2.slice(id * PER, id * PER + PER), [res, sup, debt, st, up, px] = part.slice(0, 6).map(words), decimals = Number(res[3]);
    const feed = part[6] && part[6].length >= 66 && BigInt(part[6]) !== 0n ? '0x' + part[6].slice(26) : null;
    return { id, underlying: '0x' + res[0].toString(16).padStart(40, '0'), supplied: num(sup[0], decimals), owed: num(debt[0], decimals), collateral: st[0] === 1n, key: up[4], latestKey: res[6] ?? up[4], price: num(px[0], 8), feed };
  }).filter(x => x.supplied > 0 || x.owed > 0);

  // token names for everything held or owed; collateral settings for what is supplied — under the wallet's own config
  // key (what it is held to today) and under the market's latest key (what a borrow or a withdrawal would move it to);
  // when each price feed last updated, where the feed says; and the block header once more, to prove nothing moved.
  const supplied = held.filter(x => x.supplied > 0), feeds = held.filter(x => x.feed), H = held.length, SN = supplied.length;
  const r3 = await batch(url, [...held.map(x => call(x.underlying, SEL.symbol)), ...supplied.map(x => call(spoke, SEL.dynConfig + pad(x.id) + pad(x.key))),
    ...supplied.map(x => call(spoke, SEL.dynConfig + pad(x.id) + pad(x.latestKey))), ...feeds.map(x => call(x.feed, SEL.roundData, true)),
    { method: 'eth_getBlockByNumber', params: [bn, false] }], opt);
  const again = r3[r3.length - 1];
  if (!again || typeof again !== 'object' || again.hash !== head.hash) throw new Error(`inconsistent read (block ${Number(BigInt(bn))} changed while it was being read)`);

  const kindOf = token => (Object.prototype.hasOwnProperty.call(coins, token) ? 'market' : stable.includes(token) ? 'stable' : 'unsupported');
  const legs = [], idle = [], debts = [];
  held.forEach((x, i) => { const token = text(r3[i]) || 'reserve ' + x.id, sym = coins[token] || token, kind = kindOf(token), k = supplied.indexOf(x), f = feeds.indexOf(x);
    const rd = f >= 0 && r3[H + 2 * SN + f] ? words(r3[H + 2 * SN + f]) : null, oracleAt = rd && rd.length >= 4 && rd[3] > 0n ? Number(rd[3]) : null;
    if (k >= 0) { const cfg = words(r3[H + k]), lat = words(r3[H + SN + k]);
      (x.collateral ? legs : idle).push({ id: x.id, token, sym, kind, volatile: kind === 'market', amount: x.supplied, price: x.price, cf: num(cfg[0], 4), maxBonus: num(cfg[1], 4), fee: num(cfg[2], 4), key: Number(x.key),
        latest: { key: Number(x.latestKey), cf: num(lat[0], 4), maxBonus: num(lat[1], 4), fee: num(lat[2], 4) }, oracleAt }); }
    if (x.owed > 0) debts.push({ id: x.id, token, sym, kind, volatile: kind === 'market', amount: x.owed, price: x.price, value: x.owed * x.price, oracleAt }); });
  const debt = debts.reduce((t, d) => t + d.value, 0), w = legs.reduce((t, l) => t + l.amount * l.price * l.cf, 0), hf = debt > 0 ? w / debt : Infinity;
  // the legs must add up to the market's own health factor; the page refuses to draw lines when they do not
  const diff = Number.isFinite(chain.hf) && Number.isFinite(hf) ? Math.abs(hf / chain.hf - 1) : (chain.hf === hf ? 0 : Infinity);
  return { block: Number(BigInt(bn)), blockHash: head.hash, blockTime: Number(BigInt(head.timestamp)), chainId: cid, endpoint, at: now(), chain, liq, legs, idle, debts, debt,
    maxRepay: debts.reduce((m, d) => Math.max(m, d.value), 0), check: { hf, diff } };
}
