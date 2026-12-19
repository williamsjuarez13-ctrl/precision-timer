import test from 'node:test';
import assert from 'node:assert/strict';
import { healthFactor, summary, liquidationLine, shifted, repayFor, sellFor, liquidationBonus, liquidation, report, DUST, stressedHf, boundary, payDown, assess, debtsOf } from '../engine/position.js';
import { readPosition, isAddress, SEL } from '../engine/aave4.js';

const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), `${a} ≉ ${b}`);
// a made-up position: 10 ETH, 1,000 AVAX and 5,000 of a stablecoin against 20,000 of debt
const legs = () => [
  { sym: 'ETH', amount: 10, price: 2000, cf: 0.8, maxBonus: 1.05, volatile: true },
  { sym: 'AVAX', amount: 1000, price: 10, cf: 0.7, maxBonus: 1.10, volatile: true },
  { sym: 'USDC', amount: 5000, price: 1, cf: 0.78, maxBonus: 1.04, volatile: false },
];
const L = { targetHf: 1.25, hfForMaxBonus: 0.9, bonusFactor: 0.8 };

test('position: health factor, leverage and the liquidation line', () => {
  const S = summary(legs(), 20000);
  near(S.hf, 26900 / 20000); near(S.collateral, 35000); near(S.net, 15000); near(S.leverage, 35000 / 15000); near(S.avgCf, 26900 / 35000);
  assert.equal(healthFactor(legs(), 0), Infinity); assert.equal(summary(legs(), 40000).leverage, null);
  // both coins 30% lower puts the health factor at exactly 1
  const both = liquidationLine(legs(), 20000, ['ETH', 'AVAX']);
  near(both.drop, 0.3); near(both.prices.ETH, 1400); near(both.prices.AVAX, 7); assert.deepEqual(both.moving, ['ETH', 'AVAX']);
  near(healthFactor(shifted(legs(), both.moving, both.drop), 20000), 1);
  // one coin alone has further to fall; the stablecoin never moves
  const eth = liquidationLine(legs(), 20000, ['ETH']); near(eth.drop, 6900 / 16000); near(healthFactor(shifted(legs(), ['ETH'], eth.drop), 20000), 1);
  assert.ok(liquidationLine(legs(), 20000, ['AVAX']).drop > 0.98);
  assert.equal(liquidationLine(legs(), 19000, ['AVAX']), null, 'AVAX at zero still leaves the debt covered');
  assert.equal(liquidationLine(legs(), 20000, ['SOL']), null); assert.equal(liquidationLine(legs(), 0, ['ETH']), null);
  assert.equal(liquidationLine(legs(), 30000, ['ETH', 'AVAX']).drop, 0, 'already under the line');
});

test('position: what gets the health factor to a target — new money, or selling collateral', () => {
  const repay = repayFor(legs(), 20000, 1.5); near(repay, 20000 - 26900 / 1.5); near(healthFactor(legs(), 20000 - repay), 1.5);
  assert.equal(repayFor(legs(), 20000, 1.2), 0, 'already above the target');
  const sell = sellFor(legs(), 20000, 1.5, 'ETH'); near(sell.value, 3100 / 0.7); near(sell.amount, 3100 / 0.7 / 2000);
  near(healthFactor(sell.legs, sell.debt), 1.5); near(sell.debt, 20000 - sell.value);
  assert.ok(sell.value > repay, 'selling collateral takes more than repaying with new money');
  assert.equal(sellFor(legs(), 20000, 3, 'AVAX'), null, 'not enough AVAX to get there'); assert.equal(sellFor(legs(), 20000, 1.5, 'SOL'), null);
});

test('position: liquidation bonus follows the contract — min at 1, max at hfForMaxBonus, floored to basis points', () => {
  const A = { targetHf: 1.24, hfForMaxBonus: 0.9, bonusFactor: 0.9 };
  assert.equal(liquidationBonus(1, 1.0555, A), 1.0499); assert.equal(liquidationBonus(0.9999, 1.0555, A), 1.0499);
  assert.equal(liquidationBonus(0.95, 1.0555, A), 1.0527); assert.equal(liquidationBonus(0.9, 1.0555, A), 1.0555); assert.equal(liquidationBonus(0.5, 1.0555, A), 1.0555);
  assert.equal(liquidationBonus(1, 1.10, A), 1.09); assert.equal(liquidationBonus(1.3, 1.10, A), 1.09, 'above 1 it is the minimum (nothing to liquidate)');
});

test('position: one liquidation repays to the target health factor, or takes all of the collateral it picked', () => {
  const at = shifted(legs(), ['ETH', 'AVAX'], 0.3); near(healthFactor(at, 20000), 1);
  // through ETH: bonus 1 + 5% × 0.8 = 1.04; debt repaid = debt × (1.25 − 1) / (1.25 − 1.04 × 0.8)
  const e = liquidation(at, 20000, 'ETH', L);
  assert.equal(e.bonus, 1.04); near(e.repaid, 5000 / 0.418); near(e.taken, e.repaid * 1.04); near(e.amount, e.taken / 1400); near(e.penalty, e.repaid * 0.04);
  near(e.hfAfter, 1.25); near(e.debtAfter, 20000 - e.repaid); assert.equal(e.all, false);
  // through AVAX: there is not enough of it to reach the target, so all of it goes and the health factor stays low
  const a = liquidation(at, 20000, 'AVAX', L);
  assert.equal(a.bonus, 1.08); assert.equal(a.all, true); near(a.taken, 7000); near(a.repaid, 7000 / 1.08); near(a.amount, 1000);
  near(a.hfAfter, (20000 - 4900) / (20000 - 7000 / 1.08)); assert.ok(a.hfAfter > 1 && a.hfAfter < L.targetHf);
  // never more than the largest single loan
  const capped = liquidation(at, 20000, 'ETH', L, 6000); near(capped.repaid, 6000); near(capped.taken, 6240);
  // no dust: a debt that would be left under the threshold is repaid in full
  const small = [{ sym: 'ETH', amount: 1, price: 1400, cf: 0.8, maxBonus: 1.05, volatile: true }], d = liquidation(small, 1120, 'ETH', L);
  assert.ok(1120 - 1120 * 0.25 / 0.418 < DUST, 'repaying only to the target would leave dust'); near(d.repaid, 1120); near(d.debtAfter, 0); assert.equal(d.hfAfter, Infinity);
  assert.equal(liquidation(at, 20000, 'SOL', L), null); assert.equal(liquidation(at, 0, 'ETH', L), null);
});

test('position: the report puts the lines, the liquidation and the targets together', () => {
  const R = report({ legs: legs(), debt: 20000, liq: L }, { targets: [1.2, 1.5, 2] });
  assert.equal(R.main, 'ETH'); assert.deepEqual(R.coins, ['ETH', 'AVAX']);
  assert.deepEqual(R.lines.map(l => l.moving.join('+')), ['ETH+AVAX', 'ETH', 'AVAX']); near(R.lines[0].drop, 0.3);
  assert.deepEqual(R.atLine.map(x => x.sym), ['AVAX', 'ETH', 'USDC'], 'costliest first'); near(R.atLine[1].hfAfter, 1.25); near(R.atLine[1].penalty, 5000 / 0.418 * 0.04);
  assert.deepEqual(R.targets.map(t => t.hf), [1.5, 2], 'targets at or under today\'s health factor are dropped');
  const t = R.targets[0]; near(t.repay, 20000 - 26900 / 1.5);
  near(t.line.drop, (26900 - (20000 - t.repay)) / 23000); assert.ok(t.line.drop > R.lines[0].drop, 'repaying moves the line away');
  near(healthFactor(shifted(legs(), ['ETH', 'AVAX'], t.line.drop), 20000 - t.repay), 1);
  assert.equal(t.sell.sym, 'ETH'); assert.ok(t.sell.line.drop > R.lines[0].drop);
  // a line that cannot be reached is reported as such, not dropped
  const safe = report({ legs: legs(), debt: 3000, liq: L }, { targets: [20] });
  assert.equal(safe.lines[0].drop, null); assert.deepEqual(safe.atLine, []);
  // no debt: nothing to draw
  const none = report({ legs: legs(), debt: 0, liq: L }, { targets: [1.5] }); assert.equal(none.hf, Infinity); assert.deepEqual(none.lines, []); assert.deepEqual(none.targets, []);
  // a single market coin: one line, no "together" row
  assert.deepEqual(report({ legs: legs().slice(0, 1), debt: 9000, liq: L }).lines.map(l => l.moving.join('+')), ['ETH']);
});

/* ───────── the chain reader, against a made-up market served by a fake JSON-RPC endpoint ───────── */
const W = (...xs) => '0x' + xs.map(x => BigInt(x).toString(16).padStart(64, '0')).join('');
const str = t => '0x' + [32n, BigInt(t.length)].map(x => x.toString(16).padStart(64, '0')).join('') + Buffer.from(t).toString('hex').padEnd(64, '0');
const SPOKE = '0x' + '5'.repeat(40), ORACLE = '0x' + '0'.repeat(37) + 'abc', USER = '0x' + 'Ab'.repeat(20);
const T0 = 1797700000;            // the made-up chain's newest block time (unix seconds)
// opts: hf (what the market claims), chain (id the endpoints answer for), blockAge (s), flipHash (the block is replaced
// mid-read), latest (id → [cf, maxBonus, fee] under the market's newest config key), feedAge (id → seconds | null = the
// feed does not answer), extra (more reserves)
function fakeChain({ hf, chain = 43114, flipHash = false, latest = {}, feedAge = {}, extra = [] } = {}) {
  // id → token, decimals, price (8 decimals), supplied, owed, collateral?, config key, [cf, maxBonus, fee] in basis points
  const R = [
    { token: 'WAVAX', dec: 18, px: 10_00000000n, sup: 1000n * 10n ** 18n, owed: 0n, coll: 1n, key: 3n, cfg: [7000n, 11000n, 1000n] },
    { token: 'USDC', dec: 6, px: 99_990000n, sup: 0n, owed: 4_000_000000n, coll: 0n, key: 0n, cfg: null },
    { token: 'WETH.e', dec: 18, px: 2000_00000000n, sup: 10n * 10n ** 18n, owed: 0n, coll: 1n, key: 7n, cfg: [8000n, 10500n, 1000n] },
    { token: 'USDt', dec: 6, px: 1_00000000n, sup: 0n, owed: 16_000_000000n, coll: 0n, key: 0n, cfg: null },
    { token: 'BTC.b', dec: 8, px: 50000_00000000n, sup: 2n * 10n ** 7n, owed: 0n, coll: 0n, key: 1n, cfg: [7500n, 10500n, 1000n] },   // supplied, not used as collateral
    { token: 'EURC', dec: 6, px: 1_10000000n, sup: 0n, owed: 0n, coll: 0n, key: 0n, cfg: null },
    ...extra,
  ];
  const under = i => '0x' + (0x1000 + i).toString(16).padStart(40, '0'), feed = i => '0x' + (0xfeed00 + i).toString(16).padStart(40, '0'), log = [];
  const debt = 4000 * 0.9999 + 16000, w = 1000 * 10 * 0.7 + 10 * 2000 * 0.8, trueHf = w / debt;
  let headers = 0;
  const answer = ({ to, data }, tag) => {
    log.push({ to, data, tag }); const sel = data.slice(0, 10), a = data.length >= 74 ? Number(BigInt('0x' + data.slice(10, 74))) : null;
    if (to === ORACLE) { if (sel === SEL.source) return W(BigInt(feed(a))); assert.equal(sel, SEL.price); return W(R[a].px); }
    const fi = R.findIndex((_, k) => feed(k) === to);
    if (fi >= 0) { assert.equal(sel, SEL.roundData); const age = fi in feedAge ? feedAge[fi] : 60; if (age === null) throw new Error('execution reverted'); return W(1, R[fi].px, T0 - age, T0 - age, 1); }
    if (to !== SPOKE) { const i = R.findIndex((_, k) => under(k) === to); assert.equal(sel, SEL.symbol); return str(R[i].token); }
    if (sel === SEL.reserveCount) return W(R.length);
    if (sel === SEL.oracle) return W(BigInt(ORACLE));
    if (sel === SEL.liqConfig) return W(124n * 10n ** 16n, 9n * 10n ** 17n, 9000n);
    if (sel === SEL.account) { assert.equal(data.slice(10), USER.slice(2).toLowerCase().padStart(64, '0'));
      return W(0, BigInt(Math.round(w / 30000 * 1e18)), BigInt(Math.round((hf ?? trueHf) * 1e18)), 30000n * 10n ** 26n, BigInt(Math.round(debt * 1e8)) * 10n ** 45n, 2, 2); }
    const r = R[a], newest = a in latest ? r.key + 1n : r.key;
    if (sel === SEL.reserve) return W(BigInt(under(a)), 0x99, a, r.dec, 0, 0, newest);
    if (sel === SEL.supplied) return W(r.sup);
    if (sel === SEL.debt) return W(r.owed);
    if (sel === SEL.status) return W(r.coll, r.owed > 0n ? 1 : 0);
    if (sel === SEL.userPosition) return W(0, 0, 0, r.sup, r.key);
    if (sel === SEL.dynConfig) { assert.ok(r.cfg, 'collateral settings are only asked for what is supplied'); const key = BigInt('0x' + data.slice(74));
      assert.ok(key === r.key || key === newest, 'under the wallet\'s own config key, or the market\'s latest'); return W(...(key === r.key ? r.cfg : latest[a])); }
    throw new Error('unexpected call ' + sel);
  };
  const fetchImpl = async (url, init) => {
    log.push({ url }); if (url.includes('down')) return { ok: false, status: 503 };
    const reqs = JSON.parse(init.body), out = reqs.map(q => {
      try {
        if (q.method === 'eth_chainId') return { jsonrpc: '2.0', id: q.id, result: '0x' + (url.includes('other') ? 1 : chain).toString(16) };
        if (q.method === 'eth_getBlockByNumber') { headers++; return { jsonrpc: '2.0', id: q.id, result: { number: '0x1234', hash: flipHash && headers > 1 ? '0xbbbb' : '0xaaaa', timestamp: '0x' + T0.toString(16) } }; }
        return { jsonrpc: '2.0', id: q.id, result: answer(q.params[0], q.params[1]) };
      } catch (e) { if (/reverted/.test(e.message)) return { jsonrpc: '2.0', id: q.id, error: { message: e.message } }; throw e; } });
    return { ok: true, json: async () => out.reverse() };          // replies in the wrong order, as real endpoints sometimes send them
  };
  return { fetchImpl, log, trueHf, debt };
}
const READ = { rpc: ['https://down.example/rpc', 'https://up.example/rpc'], spoke: SPOKE, wallet: USER, coins: { 'WETH.e': 'ETH', WAVAX: 'AVAX', 'BTC.b': 'BTC' }, stable: ['USDC', 'USDt'], chainId: 43114, now: () => (T0 + 4) * 1000 };

test('aave4: reads a position at one block, falls back to the second endpoint, and matches the market\'s health factor', async () => {
  const C = fakeChain(), pos = await readPosition({ ...READ, fetchImpl: C.fetchImpl });
  assert.equal(pos.block, 0x1234); assert.equal(pos.blockHash, '0xaaaa'); assert.equal(pos.blockTime, T0); assert.equal(pos.chainId, 43114); assert.equal(pos.endpoint, 1); assert.equal(pos.at, (T0 + 4) * 1000);
  assert.deepEqual(pos.legs.map(l => [l.token, l.sym, l.volatile, l.amount, l.price, l.cf, l.maxBonus]), [['WAVAX', 'AVAX', true, 1000, 10, 0.7, 1.1], ['WETH.e', 'ETH', true, 10, 2000, 0.8, 1.05]]);
  assert.deepEqual(pos.legs.map(l => [l.kind, l.key, l.latest.key, l.latest.cf, l.oracleAt]), [['market', 3, 3, 0.7, T0 - 60], ['market', 7, 7, 0.8, T0 - 60]]);
  assert.deepEqual(pos.idle.map(l => [l.token, l.amount]), [['BTC.b', 0.2]], 'supplied but not collateral: listed apart, not counted');
  assert.deepEqual(pos.debts.map(d => [d.token, d.amount, d.kind, d.volatile]), [['USDC', 4000, 'stable', false], ['USDt', 16000, 'stable', false]]); near(pos.debt, C.debt); near(pos.maxRepay, 16000);
  assert.deepEqual(pos.liq, { targetHf: 1.24, hfForMaxBonus: 0.9, bonusFactor: 0.9 });
  near(pos.chain.hf, C.trueHf); near(pos.chain.debt, C.debt); near(pos.chain.collateral, 30000); near(pos.check.hf, C.trueHf); assert.ok(pos.check.diff < 1e-9);
  // every call was pinned to the block read first, and nothing went anywhere but the two endpoints given
  const calls = C.log.filter(x => x.data); assert.ok(calls.length > 20 && calls.every(x => x.tag === '0x1234'));
  assert.deepEqual([...new Set(C.log.filter(x => x.url).map(x => x.url))], READ.rpc);
  // and the numbers feed the position maths as they are
  const R = report(pos, { targets: [1.5] }); assert.equal(R.main, 'ETH'); near(R.hf, C.trueHf); assert.equal(R.atLine.find(x => x.sym === 'ETH').bonus, 1.045);
  assert.ok(R.complete && R.conditions.known && !R.conditions.changed.length); near(R.conditions.hfLatest, C.trueHf);
  assert.deepEqual(assess(pos, R, { now: (T0 + 30) * 1000, chainId: 43114, prices: { ETH: 2010, AVAX: 10.05 } }), { ok: true, stale: false, why: [] });
});

test('aave4: a mismatch with the market\'s health factor is reported, bad input and dead endpoints fail loudly', async () => {
  const off = await readPosition({ ...READ, fetchImpl: fakeChain({ hf: 1.5 }).fetchImpl });
  assert.ok(off.check.diff > 0.05, 'the page refuses to draw lines on this');
  assert.ok(assess(off, report(off), { now: (T0 + 30) * 1000 }).why.some(w => w.code === 'hf-mismatch'));
  assert.ok(isAddress(USER) && !isAddress('0x123') && !isAddress('vitalik.eth') && !isAddress(null));
  await assert.rejects(readPosition({ ...READ, wallet: '0x123', fetchImpl: fakeChain().fetchImpl }), /not a wallet address/);
  await assert.rejects(readPosition({ ...READ, rpc: ['https://down.example/a', 'https://down.example/b'], fetchImpl: fakeChain().fetchImpl }), /chain not reachable — HTTP 503/);
  const broken = async () => ({ ok: true, json: async () => [{ id: 0, error: { message: 'execution reverted' } }] });
  await assert.rejects(readPosition({ ...READ, fetchImpl: broken }), /chain not reachable — execution reverted/);
});

/* ───────── fail closed: what the guard must refuse to conclude (audit of 19 Dec 2026, stage 4) ───────── */
test('guard: one read is one endpoint, one chain and one unchanged block', async () => {
  // the block is replaced while it is being read → the snapshot is thrown away, not stitched together
  await assert.rejects(readPosition({ ...READ, fetchImpl: fakeChain({ flipHash: true }).fetchImpl }), /inconsistent read \(block 4660 changed/);
  // an endpoint answering for another chain is refused, and the next one is tried from the top
  const C = fakeChain(), pos = await readPosition({ ...READ, rpc: ['https://other.example/rpc', 'https://up.example/rpc'], fetchImpl: C.fetchImpl });
  assert.equal(pos.endpoint, 1); assert.equal(pos.chainId, 43114);
  await assert.rejects(readPosition({ ...READ, rpc: ['https://other.example/rpc'], fetchImpl: fakeChain().fetchImpl }), /wrong chain \(the endpoint serves chain 1, the market is on 43114\)/);
  // no call of the successful read went to the refused endpoint after its chain id was seen
  const urls = C.log.filter(x => x.url).map(x => x.url); assert.equal(urls.filter(u => u.includes('other')).length, 1);
  assert.ok(C.log.filter(x => x.data).length > 20);
});

test('guard: an unknown token is unsupported — never treated as flat — and blocks the reassuring state', async () => {
  // a volatile token the config does not map, used as collateral; and a loan in a token that is not a listed stablecoin
  const extra = [{ token: 'MYSTERY', dec: 18, px: 5_00000000n, sup: 2000n * 10n ** 18n, owed: 0n, coll: 1n, key: 0n, cfg: [6000n, 11000n, 1000n] }];
  const pos = await readPosition({ ...READ, stable: ['USDC'], fetchImpl: fakeChain({ extra }).fetchImpl });
  assert.equal(pos.legs.find(l => l.token === 'MYSTERY').kind, 'unsupported'); assert.equal(pos.legs.find(l => l.token === 'MYSTERY').volatile, false);
  assert.equal(pos.debts.find(d => d.token === 'USDt').kind, 'unsupported', 'a loan token that is not listed as a stablecoin is not assumed to be one');
  const R = report(pos, { targets: [1.5] }), g = R.gaps.find(x => x.code === 'unsupported-asset');
  assert.equal(R.complete, false); assert.deepEqual(g.assets.map(a => [a.token, a.side]), [['MYSTERY', 'collateral'], ['USDt', 'debt']]);
  const A = assess(pos, R, { now: (T0 + 30) * 1000, chainId: 43114, prices: { ETH: 2000, AVAX: 10 } });
  assert.equal(A.ok, false); assert.equal(A.stale, false); assert.ok(A.why.some(w => w.code === 'unsupported-asset'));
  // stablecoin-only collateral: no boundary can be drawn, and that is reported as a gap, not as safety
  const only = report({ legs: [{ sym: 'USDC', token: 'USDC', kind: 'stable', volatile: false, amount: 10000, price: 1, cf: 0.78, maxBonus: 1.04 }], debts: [{ token: 'USDt', sym: 'USDt', kind: 'stable', volatile: false, amount: 7700, price: 1, value: 7700 }], debt: 7700, liq: L });
  near(only.hf, 7800 / 7700); assert.deepEqual(only.lines, []); assert.equal(only.complete, false);
  assert.deepEqual(only.gaps.map(x => x.code), ['no-market-coin', 'stable-collateral']);
});

test('guard: a loan in a market coin is repriced with that coin — both sides of the balance sheet', () => {
  // 10 ETH supplied, 5 ETH borrowed, 80% counts: 1.6 at any ETH price. A fixed-dollar debt would say 1.28 after −20%.
  const eth = (amount, extra = {}) => ({ sym: 'ETH', token: 'WETH', kind: 'market', volatile: true, amount, price: 2000, cf: 0.8, maxBonus: 1.05, ...extra });
  const owe = (sym, amount, price, volatile) => ({ token: sym, sym, kind: volatile ? 'market' : 'stable', volatile, amount, price, value: amount * price });
  const legs = [eth(10)], debts = [owe('ETH', 5, 2000, true)];
  near(stressedHf(legs, debts), 1.6); near(stressedHf(legs, debts, { ETH: 0.8 }), 1.6); near(stressedHf(legs, debts, { ETH: 1.5 }), 1.6);
  near(healthFactor(shifted(legs, ['ETH'], 0.2), 10000), 1.28, 1e-9);                       // the old fixed-dollar arithmetic, for the record
  assert.equal(boundary(legs, debts, ['ETH']), null, 'no ETH price moves this position');
  const R = report({ legs, debts, debt: 10000, liq: L }, { targets: [2] }); assert.equal(R.lines[0].k, null); assert.equal(R.lines[0].drop, null);
  // mixed debt: 3 ETH and 4,000 dollars against 10 ETH → the boundary is where 8,000·k = 6,000·k + 4,000
  const mixed = [owe('ETH', 3, 2000, true), owe('USDC', 4000, 1, false)], b = boundary(legs, mixed, ['ETH']);
  assert.equal(b.dir, 'down'); near(b.k, 0.4); near(b.prices.ETH, 800); near(stressedHf(legs, mixed, { ETH: b.k }), 1);
  near(stressedHf(legs, mixed, { ETH: 0.8 }), 12800 / 8800); assert.ok(liquidationLine(legs, 10000, ['ETH']).drop < 1 - b.k, 'the fixed-dollar line was too close');
  // debt appreciation: dollars supplied, ETH borrowed → the boundary is ABOVE the price
  const short = [{ sym: 'USDC', token: 'USDC', kind: 'stable', volatile: false, amount: 10000, price: 1, cf: 0.78, maxBonus: 1.04 }], sd = [owe('ETH', 2, 2000, true)], up = boundary(short, sd, ['ETH']);
  assert.equal(up.dir, 'up'); assert.equal(up.drop, null); near(up.rise, 0.95); near(up.prices.ETH, 3900); near(stressedHf(short, sd, { ETH: up.k }), 1);
  const RS = report({ legs: short, debts: sd, debt: 4000, liq: L }); assert.deepEqual(RS.coins, ['ETH']); assert.equal(RS.lines[0].dir, 'up'); assert.equal(RS.main, null);
  // interest is a separate question: the accrued debt is what was read; a scenario adds none
  near(sumV(debtsOf({ debts: mixed })), 10000);
});
const sumV = a => a.reduce((t, d) => t + d.value, 0);

test('guard: repaying with outside money and selling collateral to repay are different operations with different boundaries', () => {
  const R = report({ legs: legs(), debt: 20000, liq: L }, { targets: [1.5] }), t = R.targets[0];
  near(t.repay, 2066.6667, 1e-6); near(t.line.prices.ETH, 1220.29, 1e-5); near(t.line.prices.AVAX, 6.10145, 1e-5);
  near(t.sell.value, 4428.5714, 1e-6); near(t.sell.amount, 2.2142857, 1e-6); near(t.sell.line.prices.ETH, 1199.71, 1e-5);
  assert.ok(Math.abs(t.line.prices.ETH - t.sell.line.prices.ETH) > 20, 'one number cannot stand for both');
  assert.equal(t.sell.basis, 'stored-unverified', 'made-up legs carry no latest settings: the sale is hypothetical arithmetic and says so');
  // both end at the target today; they differ in what is left to fall
  near(stressedHf(legs(), payDown(debtsOf({ debt: 20000 }), t.repay)), 1.5);
  // payDown takes the largest loan first and never goes negative
  assert.deepEqual(payDown([{ value: 100 }, { value: 300 }, { value: 50 }], 320).map(d => d.value), [80, 0, 50]);
  assert.deepEqual(payDown([{ value: 100 }], 500).map(d => d.value), [0]);
});

test('guard: a borrow or a withdrawal moves the wallet to the market\'s latest collateral settings — the sale is worked out under them', async () => {
  // the market has lowered ETH's collateral factor from 80% to 70% since this wallet's snapshot
  const pos = await readPosition({ ...READ, fetchImpl: fakeChain({ latest: { 2: [7000n, 10600n, 1000n] } }).fetchImpl });
  const e = pos.legs.find(l => l.sym === 'ETH'); assert.deepEqual([e.key, e.cf, e.latest.key, e.latest.cf, e.latest.maxBonus], [7, 0.8, 8, 0.7, 1.06]);
  const R = report(pos, { targets: [1.5] }), t = R.targets[0];
  assert.equal(R.conditions.known, true); assert.deepEqual(R.conditions.changed.map(c => [c.sym, c.stored.cf, c.latest.cf]), [['ETH', 0.8, 0.7]]);
  near(R.conditions.hfLatest, (7000 + 14000) / pos.debt); assert.ok(R.conditions.hfLatest < R.hf, 'the same position reads lower the moment a risk-increasing action refreshes it');
  near(R.hf, 23000 / pos.debt, 1e-9);                       // today's health factor still uses the stored settings
  assert.equal(t.sell.basis, 'latest');
  const stored = sellFor(pos.legs, pos.debt, 1.5, 'ETH'); assert.ok(t.sell.value > stored.value, 'under the latest settings the sale has to be larger');
  near(t.repay, pos.debt - 23000 / 1.5);                    // repaying refreshes nothing: stored settings
});

test('guard: stale or unverifiable data blocks every conclusion — the debt-free one included', async () => {
  const pos = await readPosition({ ...READ, fetchImpl: fakeChain().fetchImpl }), R = report(pos), px = { ETH: 2000, AVAX: 10 }, at = s => (T0 + s) * 1000;
  const codes = (p, o) => assess(p, report(p), { chainId: 43114, prices: px, ...o }).why.map(w => w.code);
  assert.deepEqual(codes(pos, { now: at(30) }), []);
  // the page kept an old snapshot because refreshes failed: an hour later it is not a fact about now
  const old = assess(pos, R, { now: at(3600), chainId: 43114, prices: px }); assert.equal(old.ok, false); assert.equal(old.stale, true); assert.deepEqual(old.why.map(w => w.code), ['stale-read']);
  // the endpoint answered, but its newest block was already old (a stalled node): a successful reply is not a fresh chain
  assert.deepEqual(codes({ ...pos, at: at(900) }, { now: at(905) }), ['stale-block']);
  assert.deepEqual(codes({ ...pos, blockTime: undefined }, { now: at(30) }), ['no-block-time']);
  assert.deepEqual(codes({ ...pos, chainId: 1 }, { now: at(30) }), ['wrong-chain']);
  // a debt-free snapshot gets no exemption
  const free = { ...pos, debts: [], debt: 0 }, f = assess(free, report(free), { now: at(3600), chainId: 43114, prices: px });
  assert.equal(report(free).hf, Infinity); assert.equal(f.ok, false); assert.equal(f.stale, true);
  assert.equal(assess(null, null).stale, true);
  // oracle: a feed that stopped updating, a price far from the exchange's, and a price nothing can vouch for
  const stale = await readPosition({ ...READ, fetchImpl: fakeChain({ feedAge: { 2: 4 * 86400 } }).fetchImpl });
  assert.deepEqual(codes(stale, { now: at(30) }), ['stale-oracle']);
  assert.deepEqual(assess(pos, R, { now: at(30), chainId: 43114, prices: { ETH: 2200, AVAX: 10 } }).why.map(w => [w.code, w.sym]), [['oracle-deviation', 'ETH']]);
  const mute = await readPosition({ ...READ, fetchImpl: fakeChain({ feedAge: { 0: null, 2: null } }).fetchImpl });
  assert.deepEqual(mute.legs.map(l => l.oracleAt), [null, null]);
  assert.deepEqual(codes(mute, { now: at(30), prices: { ETH: 2000 } }), ['oracle-unverified'], 'AVAX has neither a feed time nor an exchange price; ETH is vouched for by the exchange price');
  assert.deepEqual(codes(mute, { now: at(30) }), [], 'an exchange price within tolerance is enough when the feed gives no time');
});
