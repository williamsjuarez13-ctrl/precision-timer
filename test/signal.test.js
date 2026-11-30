import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, buildSeries } from '../engine/series.js';
import { gatePath, gateConfirm, closeForRsi, exposurePath, actionOf, briefingFor } from '../engine/signal.js';
import { rsi } from '../engine/indicators.js';
import config from '../pt.config.js';
import { makeMarket } from './helpers.js';

const C = { ...config.signal.capitulation, coins: null };

test('gate: 2/1 switches at 2 and 1; hysteresis keeps state in between; null until decisive', () => {
  const rd = a => a.map(t => ({ trend: t, full: 3 }));
  assert.deepEqual(gatePath(rd([0, 2, 1, 3, 2, 0]), { gateOnAt: 2, gateOffAt: 1 }), [false, true, false, true, true, false]);
  assert.deepEqual(gatePath(rd([2, 3, 2, 1, 2, 3]), { gateOnAt: 3, gateOffAt: 1 }), [null, true, true, false, false, true]);
  // before breadth existed only two facts: thresholds shift down by one
  assert.deepEqual(gatePath([{ trend: 1, full: 2 }, { trend: 0, full: 2 }], { gateOnAt: 2, gateOffAt: 1 }), [true, false]);
  assert.deepEqual(gatePath([null, { trend: 2, full: 3 }, null], { gateOnAt: 2, gateOffAt: 1 }), [null, true, true]);
});

test('gate: under the 200-day EMA an ON reading must repeat before the gate turns ON; exits are never delayed', () => {
  const R = { gateOnAt: 2, gateOffAt: 1, bearConfirmDays: 3 };
  const rd = a => a.map(([trend, above200]) => ({ trend, full: 3, above200 }));
  // a two-day ON flicker under the 200d is skipped; the third close in a row turns it ON; the first OFF reading turns it OFF
  assert.deepEqual(gatePath(rd([[0, false], [2, false], [2, false], [1, false], [2, false], [2, false], [2, false], [2, false], [1, false]]), R),
    [false, false, false, false, false, false, true, true, false]);
  // above the 200d one close is enough — and crossing above it mid-wait ends the wait at once
  assert.deepEqual(gatePath(rd([[1, true], [2, true], [1, true], [2, true]]), R), [false, true, false, true]);
  assert.deepEqual(gatePath(rd([[1, false], [2, false], [2, true]]), R), [false, false, true]);
  // once ON it stays ON through a dip back under the 200d as long as the reading says ON
  assert.deepEqual(gatePath(rd([[2, true], [2, false], [2, false], [1, false]]), R), [true, true, true, false]);
  // bearConfirmDays 1 (or readings without above200) = the old behaviour
  assert.deepEqual(gatePath(rd([[0, false], [2, false], [1, false]]), { ...R, bearConfirmDays: 1 }), [false, true, false]);
  assert.deepEqual(gatePath([{ trend: 2, full: 3 }, { trend: 1, full: 3 }], R), [true, false]);
  // progress report for the page
  assert.deepEqual(gateConfirm(rd([[0, false], [2, false], [2, false]]), R), { need: 3, have: 2, waiting: true });
  assert.deepEqual(gateConfirm(rd([[0, false], [2, false], [2, false], [2, false]]), R), { need: 3, have: 3, waiting: false });
  assert.deepEqual(gateConfirm(rd([[0, true], [1, true]]), R), { need: 1, have: 0, waiting: false });
  // no look-ahead: the path up to day k is the same whatever comes after
  const full = rd([[0, false], [2, false], [2, false], [2, false], [1, false], [2, true], [0, true]]), g = gatePath(full, R);
  for (let k = 1; k <= full.length; k++) assert.deepEqual(gatePath(full.slice(0, k), R), g.slice(0, k));
});

test('closeForRsi: the close it names really is where RSI crosses the target', () => {
  const c = []; let p = 100; for (let i = 0; i < 300; i++) { p *= 1 + 0.012 * Math.sin(i / 7) - 0.003; c.push(p); }
  for (const target of [30, 50, 70]) {
    const x = closeForRsi(c, target);
    assert.ok(x > 0);
    const at = v => rsi(c.concat([v])).at(-1);
    assert.ok(at(x * 1.0005) > target && at(x * 0.9995) < target, `target ${target}`);
  }
});

test('actions: the word for every exposure move', () => {
  assert.equal(actionOf(0, 1), 'BUY'); assert.equal(actionOf(0.5, 1), 'ADD'); assert.equal(actionOf(1, 0), 'SELL');
  assert.equal(actionOf(1, 0.5), 'TRIM'); assert.equal(actionOf(1, 1), 'HOLD'); assert.equal(actionOf(0, 0), 'STAY OUT'); assert.equal(actionOf(0.5, 0.5), 'HOLD HALF');
});

// a coin that falls hard (RSI pinned low, far under the 200d EMA), then bounces
function crashThenBounce() {
  const bars = [], t0 = Date.UTC(2024, 0, 1); let p = 100;
  for (let d = 0; d < 400; d++) {
    const drift = d < 300 ? 0.001 : d < 340 ? -0.02 : d === 340 ? 0.06 : 0.01;
    const o = p; p = p * (1 + drift); bars.push([t0 + d * DAY, o, Math.max(o, p) * 1.003, Math.min(o, p) * 0.997, p, 1000, 1000 * p]);
  }
  return buildSeries('X', bars);
}

test('capitulation: buys half after RSI crosses back up while far under the 200d, only when the gate is OFF', () => {
  const S = crashThenBounce();
  const off = exposurePath(S, () => false, 210, C), on = exposurePath(S, () => true, 210, C);
  const firstBuy = off.findIndex(p => p && p.x > 0);
  assert.ok(firstBuy > 300, 'bought during the crash, not before it');
  assert.equal(off[firstBuy].x, C.size); assert.equal(off[firstBuy].mode, 'capitulation');
  assert.ok(S.rsi[firstBuy - 1] <= C.rsi && S.rsi[firstBuy] > C.rsi && S.c[firstBuy] > S.h[firstBuy - 1]);
  assert.ok(S.c[firstBuy] / S.e200[firstBuy] - 1 <= -C.below200);
  assert.ok(on.slice(210).every(p => p.x === 1 && p.mode === 'trend'));
  // a coin not in capitulation.coins never gets the tranche
  const only = exposurePath(S, () => false, 210, { ...C, coins: ['BTC'] });
  assert.ok(only.slice(210).every(p => p.x === 0));
});

test('capitulation: stop at the 20-day low, and never looks ahead', () => {
  const S = crashThenBounce();
  const full = exposurePath(S, () => false, 210, C), i = full.findIndex(p => p && p.x > 0);
  // re-run on history truncated at every day after entry: decisions up to that day must be identical
  for (const cut of [i, i + 3, i + 20]) {
    const bars = S.t.slice(0, cut + 1).map((t, j) => [t, S.o[j], S.h[j], S.l[j], S.c[j], S.v[j], S.qv[j]]);
    const short = exposurePath(buildSeries('X', bars), () => false, 210, C);
    for (let j = 210; j <= cut; j++) assert.equal(short[j].x, full[j].x, `day ${j}`);
  }
  // force a stop: a close under the stop after entry
  const bars = S.t.map((t, j) => [t, S.o[j], S.h[j], S.l[j], S.c[j], S.v[j], S.qv[j]]);
  const stop = full[i].cap.stop; bars[i + 2][4] = stop * 0.95; bars[i + 2][3] = stop * 0.94;
  const p2 = exposurePath(buildSeries('X', bars), () => false, 210, C);
  assert.equal(p2[i + 2].x, 0); assert.equal(p2[i + 2].exit, 'stop');
});

test('briefing: names the action, since when, and what would change it', () => {
  const S = crashThenBounce(), path = exposurePath(S, () => false, 210, C), i = path.findIndex(p => p && p.x > 0);
  const b = briefingFor(S, path, i, 'OFF', 0, C, config.regime);
  assert.equal(b.action, 'BUY'); assert.equal(b.changedToday, true); assert.equal(b.since, i);
  assert.ok(b.next.some(n => n.to === 0 && /stop/.test(n.when)) && b.next.some(n => n.to === 1));
  const b2 = briefingFor(S, path, 250, 'OFF', 0, C, config.regime);
  assert.equal(b2.action, 'STAY OUT'); assert.ok(b2.next[0].to === 1);
  // the day before the tranche is bought it names the exact close that buys it — and that close is the one that did
  const pre = briefingFor(S, path, i - 1, 'OFF', 0, C, config.regime), trig = pre.next.find(n => n.to === C.size);
  assert.ok(trig && trig.level > 0 && /next daily close is above/.test(trig.when));
  assert.ok(S.c[i] > trig.level, 'the entry close was above the level named the day before');
  assert.ok(trig.level >= S.h[i - 1], 'never below the prior day\'s high');
  // wording of the gate trigger: plain above the 200-day EMA, "in a row" under it
  const R3 = { ...config.regime, bearConfirmDays: 3 };
  assert.match(briefingFor(S, path, 250, 'OFF', 1, C, R3, { above200: true }).next[0].when, /reaches 2\/3/);
  assert.match(briefingFor(S, path, 250, 'OFF', 2, C, R3, { above200: false, confirm: { need: 3, have: 1, waiting: true } }).next[0].when, /3 daily closes in a row.*close 1 of 3/);
});

test('board: every briefed coin gets a signal, consistent with the gate', async () => {
  const { buildBoard } = await import('../engine/board.js');
  const model = (await import('../model/model.js')).default;
  const market = makeMarket(), END = Date.UTC(2026, 10, 9);
  const sl = [...market].map(([sym, bars]) => buildSeries(sym, bars));
  const cfg = { ...config, universe: { ...config.universe, size: 30 }, signal: { ...config.signal, coins: ['BTC', 'ETH', 'C03'] } };
  const b = buildBoard({ seriesList: sl, live: {}, now: END + DAY + 3600e3, model, config: cfg });
  assert.deepEqual(Object.keys(b.signals).sort(), ['BTC', 'C03', 'ETH']);
  for (const s of Object.values(b.signals)) {
    assert.ok(['BUY', 'ADD', 'HOLD', 'HOLD HALF', 'TRIM', 'SELL', 'STAY OUT'].includes(s.action));
    if (b.market.gate === 'ON') assert.equal(s.exposure, 1);
    assert.equal(s.history.close.length, s.history.x.length);
  }
  assert.equal(b.market.history.at(-1).gate, b.market.gate);
  // the market block says what BTC must do at the next close, and where the confirmation stands
  assert.ok(b.market.flip.btc200 > 0 && b.market.flip.btc30 > 0);
  assert.ok(b.market.confirm.need >= 1 && b.market.confirm.have >= 0 && typeof b.market.confirm.waiting === 'boolean');
  assert.ok(!('above200' in b.market.history[0]));
});
