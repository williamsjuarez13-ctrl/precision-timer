// How many candles a decision was computed from must not change the decision (audit of 19 Dec 2026, stage 5: parity
// fixtures). The cases the brief names, on 1,000 real daily candles of BTC and ETH through the 18 Dec 2026 close:
//   • the direct fetch (1,000 candles) against the proxy's old cap (500);
//   • a truncated history of the length altcoins are fetched with (420);
//   • closes that sat next to a 200-day-EMA threshold, where the two depths gave different answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSeries, featuresAt, e200Known } from '../engine/series.js';
import { marketState } from '../engine/regime.js';
import { stepCoin, exposurePath } from '../engine/signal.js';
import { issueClose } from '../engine/issued.js';
import config from '../pt.config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bars = sym => JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures', `${sym.toLowerCase()}-daily-1000-2026-12-18.json`), 'utf8'));
const S = (sym, n) => buildSeries(sym, bars(sym).slice(-n)), C = config.signal.capitulation, R = config.regime;
const at = (X, day) => X.t.indexOf(Date.parse(day + 'T00:00:00Z')), last = X => X.n - 1, gap = (a, b) => Math.abs(a / b - 1) * 100;

test('a 200-day EMA depends on how much history it was given — measurably at 500 candles, not at 1,000', () => {
  for (const [sym, min500] of [['BTC', 0.10], ['ETH', 0.25]]) {
    const A = S(sym, 1000), B = S(sym, 500), D = S(sym, 900);
    assert.ok(gap(B.e200[last(B)], A.e200[last(A)]) > min500, `${sym}: 500 vs 1,000 candles at the 18 Dec close: ${gap(B.e200[last(B)], A.e200[last(A)]).toFixed(3)}%`);
    assert.ok(gap(D.e200[last(D)], A.e200[last(A)]) < 0.03, `${sym}: 900 vs 1,000 candles: ${gap(D.e200[last(D)], A.e200[last(A)]).toFixed(4)}%`);
    // the 50-day EMA, RSI, volatility, the 250-day high and the stop's 20-day low do not have the problem (the "truncated altcoin history" case)
    const a = featuresAt(A, last(A)), d = featuresAt(S(sym, 420), 419);
    assert.ok(gap(d.e50, a.e50) < 1e-4); assert.ok(Math.abs(d.rsi - a.rsi) < 1e-3); assert.ok(Math.abs(d.sigma - a.sigma) < 1e-12); assert.ok(Math.abs(d.near250 - a.near250) < 1e-9); assert.equal(d.above50, a.above50);
  }
});

test('closes where the depth changed a yes/no answer: with 500 candles the answer is now "unknown", never the other answer', () => {
  // ETH, 25–26 Oct 2026: above its 200-day EMA on 1,000 candles, below it on 500
  const E1 = S('ETH', 1000), E5 = S('ETH', 500);
  for (const day of ['2026-10-25', '2026-10-26']) { const a = featuresAt(E1, at(E1, day)), b = featuresAt(E5, at(E5, day));
    assert.equal(a.above200, true); assert.equal(b.above200, false, 'the raw comparison really does come out the other way on 500 candles');
    assert.deepEqual([e200Known(E1, at(E1, day), R.minBars200), e200Known(E5, at(E5, day), R.minBars200)], [true, false]); }
  // BTC, 10–12 Jul 2026: "at least 15% under the 200-day EMA" was false on 1,000 candles and true on 500
  const B1 = S('BTC', 1000), B5 = S('BTC', 500), i1 = at(B1, '2026-07-11'), i5 = at(B5, '2026-07-11');
  assert.equal(B1.c[i1] / B1.e200[i1] - 1 <= -C.below200, false); assert.equal(B5.c[i5] / B5.e200[i5] - 1 <= -C.below200, true);
  // the market fact: BTC's side of the gate is unknown on the shallow series, and the reading is decisive only when the other two facts settle it
  const feats = n => Array.from({ length: 56 }, (_, j) => ({ above50: j < n, above200: false, rsi: 40 }));
  const deep = { ...featuresAt(B1, last(B1)), chg30: -20 }, shallow = { ...featuresAt(B5, last(B5)), chg30: -20 };
  assert.deepEqual([marketState(deep, feats(9), R).known.btcAbove200, marketState(shallow, feats(9), R).known.btcAbove200], [true, false]);
  assert.equal(marketState(shallow, feats(9), R).decisive, true, 'down over 30 days and breadth at 16%: OFF whatever the 200-day fact is');
  assert.equal(marketState({ ...shallow, chg30: 5 }, feats(40), R).decisive, true, 'both other facts true: ON whatever it is');
  assert.equal(marketState({ ...shallow, chg30: 5 }, feats(9), R).decisive, false, 'one true, one false: the 200-day fact decides, and it is unknown');
});

test('the tranche on a shallow history: no purchase and no target exit — and the record says why; the stop still works', () => {
  const E1 = S('ETH', 1000), E5 = S('ETH', 500), i1 = at(E1, '2026-12-09'), i5 = at(E5, '2026-12-09'), cap = { t: E1.t[i1], entry: 1510.15, stop: 1243.2, why: 'rsi' };
  // 9 Dec 2026, the RSI turn: bought on 1,000 candles; on 500 the same close is not acted on
  assert.deepEqual([stepCoin(E1, i1, false, null, C).x, stepCoin(E1, i1, false, null, C).shallow], [0.5, undefined]);
  assert.deepEqual([stepCoin(E5, i5, false, null, C).x, stepCoin(E5, i5, false, null, C).shallow], [0, true]);
  // an open tranche on 500 candles: held and flagged; a close under the stop still sells it; the gate ON still makes it 100%
  assert.deepEqual([stepCoin(E5, i5 + 3, false, cap, C).x, stepCoin(E5, i5 + 3, false, cap, C).shallow], [0.5, true]);
  assert.deepEqual([stepCoin(E5, i5 + 3, false, { ...cap, stop: 99999 }, C).x, stepCoin(E5, i5 + 3, false, { ...cap, stop: 99999 }, C).exit], [0, 'stop']);
  assert.equal(stepCoin(E5, i5 + 3, true, cap, C).x, 1);
  // the issued record carries the reason
  const book = { schema: 1, day: '2026-12-08', gate: { on: false, streak: 0, known: true }, reading: null, coins: { ETH: { exposure: 0, action: 'STAY OUT', mode: 'cash', cap: null, since: null, sincePrice: null } }, meta: {} };
  const r = issueClose(book, { day: '2026-12-09', reading: { trend: 0, full: 3, above200: false }, coins: { ETH: E5 }, C, R });
  assert.deepEqual([r.book.coins.ETH.exposure, r.book.coins.ETH.action, r.book.coins.ETH.shallow], [0, 'STAY OUT', true]);
  assert.match(r.events[0].text, /ETH: only 491 candles were available — too few for its 200-day EMA \(needs 800\)/);
  assert.equal(issueClose(book, { day: '2026-12-09', reading: { trend: 0, full: 3, above200: false }, coins: { ETH: E1 }, C, R }).book.coins.ETH.action, 'BUY');
});

test('1,000 candles against 900: the same decisions on every one of the last 180 closes', () => {
  for (const sym of ['BTC', 'ETH']) { const A = S(sym, 1000), D = S(sym, 900), off = () => false;
    const pa = exposurePath(A, off, A.n - 180, C), pd = exposurePath(D, off, D.n - 180, C);
    for (let k = 1; k <= 180; k++) { const a = pa[A.n - k], d = pd[D.n - k]; assert.deepEqual([d.x, d.mode, d.exit || null, d.cap ? d.cap.stop : null], [a.x, a.mode, a.exit || null, a.cap ? a.cap.stop : null], `${sym} ${new Date(A.t[A.n - k]).toISOString().slice(0, 10)}`); }
    assert.equal(pa[A.n - 1].x, 0.5); }
});
