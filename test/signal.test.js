import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, buildSeries } from '../engine/series.js';
import { gatePath, gateConfirm, closeForRsi, exposurePath, isFlush, actionOf, briefingFor } from '../engine/signal.js';
import { rsi } from '../engine/indicators.js';
import config from '../pt.config.js';
import { makeMarket } from './helpers.js';

const C = { ...config.signal.capitulation, coins: null, minBars200: 0 };   // hand-built series of a few hundred bars: the minimum depth is tested in test/depth.test.js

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

// a coin that slides 1% a day (far under the 200d EMA, RSI pinned low), then has one day shaped by `day`:
// low = prior close × (1 - drop), close = prior close × (1 + ret). The close is below the prior close, so RSI
// does not cross back up that day — whatever buys here is the flush entry, not the turn.
function slideThenDay({ at = 340, drop = 0.12, ret = -0.03 } = {}) {
  const bars = [], t0 = Date.UTC(2024, 0, 1); let p = 100;
  for (let d = 0; d < 400; d++) {
    const o = p;
    if (d === at) { p = o * (1 + ret); bars.push([t0 + d * DAY, o, o * 1.003, o * (1 - drop), p, 1000, 1000 * p]); continue; }
    p = p * (1 + (d < 300 ? 0.001 : d < at ? -0.01 : 0.004));
    bars.push([t0 + d * DAY, o, Math.max(o, p) * 1.003, Math.min(o, p) * 0.997, p, 1000, 1000 * p]);
  }
  return buildSeries('X', bars);
}

test('flush: a 10% intraday drop that closes in the upper half of its range buys the half tranche', () => {
  const S = slideThenDay(), i = 340, F = C.flush;
  assert.ok(F && F.drop === 0.10 && F.close === 0.5, 'the shipped rule is on');
  assert.ok(isFlush(S, i, F) && !isFlush(S, i - 1, F) && !isFlush(S, i + 1, F));
  assert.ok(!(S.rsi[i] > C.rsi && S.rsi[i - 1] <= C.rsi), 'RSI did not cross up that day: the turn entry is not what fires');
  const path = exposurePath(S, () => false, 210, C);
  assert.ok(path.slice(210, i).every(p => p.x === 0), 'nothing bought during the slide');
  assert.equal(path[i].x, C.size); assert.equal(path[i].mode, 'capitulation'); assert.equal(path[i].cap.why, 'flush');
  assert.equal(path[i].cap.entry, S.c[i]);
  assert.equal(path[i].cap.stop, S.l[i], 'the stop is the flush day\'s own low');
  // only far under the 200-day EMA, only while the gate is OFF, only for tranche coins, and only if switched on
  assert.equal(exposurePath(slideThenDay({ at: 150 }), () => false, 100, C)[150].x, 0, 'not in an uptrend');
  assert.equal(exposurePath(S, () => true, 210, C)[i].mode, 'trend');
  assert.equal(exposurePath(S, () => false, 210, { ...C, coins: ['BTC'] })[i].x, 0);
  assert.equal(exposurePath(S, () => false, 210, { ...C, flush: null })[i].x, 0, 'without the flush entry this day buys nothing');
  const { flush, ...noKey } = C; assert.equal(exposurePath(S, () => false, 210, noKey)[i].x, 0, 'config without the key = the v13 rule');
  // the turn entry still says so
  const T = crashThenBounce(), tp = exposurePath(T, () => false, 210, C), ti = tp.findIndex(p => p && p.x > 0);
  assert.equal(tp[ti].cap.why, 'rsi');
});

test('flush: not on a close in the lower half, not on a smaller drop, and never looks ahead', () => {
  const low = slideThenDay({ drop: 0.12, ret: -0.09 });           // closes 0.24 of the way up its range
  assert.ok(!isFlush(low, 340, C.flush)); assert.equal(exposurePath(low, () => false, 210, C)[340].x, 0);
  const small = slideThenDay({ drop: 0.09, ret: -0.02 });         // the low is only 9% under the prior close
  assert.ok(!isFlush(small, 340, C.flush)); assert.equal(exposurePath(small, () => false, 210, C)[340].x, 0);
  // the two thresholds are the config's, not constants in the code
  assert.ok(isFlush(small, 340, { drop: 0.08, close: 0.5 }) && isFlush(low, 340, { drop: 0.10, close: 0.2 }));
  assert.ok(!isFlush(slideThenDay(), 340, null) && !isFlush(slideThenDay(), 0, C.flush));
  // decisions up to any day are the same on history cut at that day
  const S = slideThenDay(), full = exposurePath(S, () => false, 210, C);
  for (const cut of [339, 340, 345, 370]) {
    const bars = S.t.slice(0, cut + 1).map((t, j) => [t, S.o[j], S.h[j], S.l[j], S.c[j], S.v[j], S.qv[j]]);
    const short = exposurePath(buildSeries('X', bars), () => false, 210, C);
    for (let j = 210; j <= cut; j++) assert.equal(short[j].x, full[j].x, `day ${j}`);
  }
  // a close under the flush day's low afterwards is the stop
  const bars = S.t.map((t, j) => [t, S.o[j], S.h[j], S.l[j], S.c[j], S.v[j], S.qv[j]]);
  bars[343][4] = S.l[340] * 0.99; bars[343][3] = S.l[340] * 0.98;
  const p2 = exposurePath(buildSeries('X', bars), () => false, 210, C);
  assert.equal(p2[342].x, C.size); assert.equal(p2[343].x, 0); assert.equal(p2[343].exit, 'stop');
});

test('flush: the day before, the briefing names the low that would do it — and that is the low that did', () => {
  const S = slideThenDay(), path = exposurePath(S, () => false, 210, C), i = 340;
  const pre = briefingFor(S, path, i - 1, 'OFF', 0, C, config.regime);
  const trig = pre.next.find(n => n.to === C.size && /trades down to/.test(n.when));
  assert.ok(trig, 'the flush trigger is listed'); assert.match(trig.when, /10% under this close.*upper half/);
  assert.ok(Math.abs(trig.level - S.c[i - 1] * 0.9) < 1e-9); assert.ok(S.l[i] <= trig.level);
  const b = briefingFor(S, path, i, 'OFF', 0, C, config.regime);
  assert.equal(b.action, 'BUY'); assert.equal(b.cap.why, 'flush');
  assert.ok(b.next.some(n => n.to === 0 && Math.abs(n.level - S.l[i]) < 1e-9), 'the stop it names is that day\'s low');
  // no flush line for a coin without the tranche, in an uptrend, or with the entry switched off
  const none = (cfg, k = i - 1, s = S) => !briefingFor(s, exposurePath(s, () => false, 100, cfg), k, 'OFF', 0, cfg, config.regime).next.some(n => /trades down to/.test(n.when));
  assert.ok(none({ ...C, coins: ['BTC'] })); assert.ok(none({ ...C, flush: null })); assert.ok(none(C, 250));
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
