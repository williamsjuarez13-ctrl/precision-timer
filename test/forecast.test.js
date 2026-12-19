import test from 'node:test';
import assert from 'node:assert/strict';
import { HORIZONS, PROBS, STOPS, TARGETS, TOUCH_STEP, TOUCH_MAX, bands, touchProb, planOdds, tablesFor } from '../engine/forecast.js';
import { FACTORS } from '../engine/rank.js';
import { DETECTORS } from '../engine/detectors.js';
import config from '../pt.config.js';
import model from '../model/model.js';

test('model: has every table the engine reads, for every horizon', () => {
  for (const key of ['rank', 'market', 'events', 'forecast', 'fittedThrough', 'split', 'config']) assert.ok(model[key] !== undefined, key);
  for (const T of [model.forecast.pooled, ...model.forecast.buckets]) for (const k of HORIZONS) {
    assert.equal(T.q[k].length, PROBS.length); assert.equal(T.dn[k].length, TOUCH_MAX / TOUCH_STEP + 1); assert.equal(T.up[k].length, TOUCH_MAX / TOUCH_STEP + 1);
    assert.equal(T.plan[k].pT.length, STOPS.length); assert.equal(T.plan[k].pT[0].length, TARGETS.length);
  }
  for (const id of Object.keys(DETECTORS)) assert.ok(model.events.byEvent[id], id);
  for (const s of [0, 1, 2, 3]) assert.ok(model.market.byTrend[s]);
});

test('model matches the config it was measured with (otherwise: run `npm run calibrate`)', () => {
  assert.deepEqual(model.config, { universe: config.universe, rank: config.rank, regime: config.regime, plan: config.plan, signal: config.signal });
  for (const k of ['BTC', 'ETH']) assert.ok(model.signal.coins[k] && model.signal.coins[k].all.cagrPct !== undefined, k);
  for (const f of config.rank.factors) assert.ok(FACTORS[f], f);
  assert.ok(HORIZONS.includes(config.plan.maxDays));
});

test('bands: ordered, centred near spot, wider with volatility and with time', () => {
  for (const sigma of [0.015, 0.03, 0.07]) for (const k of HORIZONS) {
    const b = bands(model, 100, sigma, k), v = Object.values(b);
    for (let i = 1; i < v.length; i++) assert.ok(v[i] > v[i - 1]);
    assert.ok(b.p10 < 100 && b.p90 > 100);
  }
  const w = (s, k) => { const b = bands(model, 100, s, k); return b.p90 - b.p10; };
  assert.ok(w(0.03, 30) > w(0.03, 7)); assert.ok(w(0.06, 7) > w(0.03, 7));
  assert.equal(bands(model, 100, 0, 7), null);
});

test('touch probability: 1 at spot, falls with distance, rises with time and volatility', () => {
  for (const k of HORIZONS) {
    assert.ok(touchProb(model, 100, 99.99, 0.03, k) > 0.95);
    let prev = 1; for (const lvl of [95, 90, 80, 70, 50]) { const p = touchProb(model, 100, lvl, 0.03, k); assert.ok(p >= 0 && p <= prev + 1e-9, `${k}d ${lvl}`); prev = p; }
    prev = 1; for (const lvl of [105, 110, 125, 150, 200]) { const p = touchProb(model, 100, lvl, 0.03, k); assert.ok(p >= 0 && p <= prev + 1e-9); prev = p; }
  }
  assert.ok(touchProb(model, 100, 80, 0.03, 30) > touchProb(model, 100, 80, 0.03, 7));
  // (compared within one volatility bucket: tables can differ between buckets)
  const [lo, hi] = model.forecast.sigmaCuts; const s1 = hi * 1.1, s2 = hi * 1.6;
  assert.ok(touchProb(model, 100, 80, s2, 7) > touchProb(model, 100, 80, s1, 7));
  assert.ok(lo < hi);
  // far beyond anything that has happened in 30 days → effectively zero, not a clamped tail value
  assert.ok(touchProb(model, 100, 5, 0.03, 30) < 0.005);
});

test('plan odds: probabilities are coherent and the break-even maths is right', () => {
  const o = planOdds(model, { entry: 100, stop: 94, target: 112, sigma: 0.035, k: 14 });
  assert.ok(o.pTarget > 0 && o.pStop > 0 && o.pTarget + o.pStop <= 1 + 1e-9);
  assert.ok(Math.abs(o.rr - 2) < 1e-9); assert.ok(Math.abs(o.breakeven - 1 / 3) < 1e-9);
  const far = planOdds(model, { entry: 100, stop: 94, target: 130, sigma: 0.035, k: 14 });
  assert.ok(far.pTarget < o.pTarget);
  const tight = planOdds(model, { entry: 100, stop: 98, target: 112, sigma: 0.035, k: 14 });
  assert.ok(tight.pStop > o.pStop);
  assert.equal(planOdds(model, { entry: 100, stop: 101, target: 112, sigma: 0.035, k: 14 }), null);
  assert.equal(planOdds(model, { entry: 100, stop: -5, target: 112, sigma: 0.035, k: 14 }), null);
  assert.ok(planOdds(model, { entry: 100, stop: 99.9, target: 100.1, sigma: 0.035, k: 14 }).clamped);
  assert.ok(tablesFor(model, 0.03).q[7]);
});

/* ───────── probability reporting (audit of 19 Dec 2026, stage 5) ───────── */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scorecard, MIN_PERIODS } from '../engine/ledger.js';

// a model whose plan tables say the same thing everywhere, so the arithmetic can be checked by hand
const flat = (pT, pS, mz, vz) => { const g = v => STOPS.map(() => TARGETS.map(() => v)), plan = Object.fromEntries(HORIZONS.map(k => [k, { pT: g(pT), pS: g(pS), mz: g(mz), ...(vz === null ? {} : { vz: g(vz) }) }]));
  return { forecast: { mode: 'pooled', pooled: { ...model.forecast.pooled, plan }, validation: { chosen: 'pooled', split: '2024-01-01', pooled: { plan: { n: 1000, predictedTarget: 0.2, realisedTarget: 0.16, predictedStop: 0.43, realisedStop: 0.5, predictedR: 0.03, realisedR: -0.12 } } } } }; };
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`);

test('plan: the expectancy adds up from arithmetic payoffs — target, stop, time limit and costs', () => {
  const M = flat(0.25, 0.5, 1.0, 4.0), sigma = 0.05, o = planOdds(M, { entry: 100, stop: 90, target: 120, sigma, k: 14, feeRate: 0.001, slippage: 0.0005 });
  near(o.rr, 2); near(o.pOpen, 0.25);
  // plans still open at the time limit: ln(price / entry) has mean 1σ and variance 4σ² → E[price / entry] = exp(0.05 + ½·0.0025·4)
  const ratio = Math.exp(0.05 * 1 + 0.5 * 0.05 * 0.05 * 4); near(o.openR, (ratio - 1) / 0.1);
  assert.ok(Math.abs(o.openR - 1 / (Math.log(100 / 90) / sigma)) > 0.05, 'not the old figure: mean log return ÷ stop distance in σ (0.47R here, against 0.57R)');
  near(o.terms.target, 0.25 * 2); near(o.terms.stop, -0.5); near(o.terms.open, 0.25 * (ratio - 1) / 0.1);
  const exit = 0.25 * 120 + 0.5 * 90 + 0.25 * 100 * ratio; near(o.terms.costs, -0.0015 * (100 + exit) / 10);
  near(o.expRGross, o.terms.target + o.terms.stop + o.terms.open); near(o.expR, o.expRGross + o.terms.costs); assert.ok(o.expR < o.expRGross);
  // without a cost given, nothing is charged; without a spread on file (a model from before the audit), the mean alone is used
  near(planOdds(M, { entry: 100, stop: 90, target: 120, sigma, k: 14 }).terms.costs, 0);
  near(planOdds(flat(0.25, 0.5, 1.0, null), { entry: 100, stop: 90, target: 120, sigma, k: 14 }).openR, (Math.exp(0.05) - 1) / 0.1);
});

test('plan: whether the entry trades at all is a separate number from what happens once it has', () => {
  const M = flat(0.25, 0.5, 1.0, 4.0), plan = { entry: 100, stop: 90, target: 120, sigma: 0.05, k: 14 };
  const now = planOdds(M, { ...plan, price: 100 }); assert.equal(now.pending, null); near(now.expRPlaced, now.expR);
  // the same plan as a resting order 10% under the market
  const wait = planOdds(M, { ...plan, price: 111.1111 }), pFill = touchProb(M, 111.1111, 100, 0.05, 14);
  assert.ok(pFill > 0.05 && pFill < 0.95); near(wait.pending.pFill, pFill); near(wait.pending.distancePct, -10, 1e-3);
  assert.deepEqual([wait.pTarget, wait.pStop, wait.expR], [now.pTarget, now.pStop, now.expR], 'the odds once filled do not change with where the price is now');
  near(wait.expRPlaced, pFill * now.expR);
  // and the answer always carries how such odds did on plans the tables had not seen
  assert.deepEqual(wait.calibration, { from: '2024-01-01', n: 1000, predictedTarget: 0.2, realisedTarget: 0.16, predictedStop: 0.43, realisedStop: 0.5, predictedR: 0.03, realisedR: -0.12 });
});

test('plan: the shipped model has the spread of the open outcome, and reports its own optimism', () => {
  for (const T of [model.forecast.pooled, ...model.forecast.buckets]) for (const k of HORIZONS) { assert.equal(T.plan[k].vz.length, STOPS.length); assert.ok(T.plan[k].vz.flat().every(v => v >= 0)); }
  const o = planOdds(model, { entry: 1500, stop: 1400, target: 1700, sigma: 0.036, k: 14, price: 1549, feeRate: config.paper.feeRate, slippage: config.paper.slippage });
  assert.ok(o.pTarget > 0 && o.pStop > 0 && Number.isFinite(o.expR) && o.pending && o.pending.pFill > 0);
  const c = o.calibration; assert.ok(c.n > 50000); assert.ok(c.realisedTarget < c.predictedTarget && c.realisedStop > c.predictedStop && c.realisedR < c.predictedR, 'out of sample the plan odds were optimistic — and the model says so');
});

test('live ranges: nominal vs observed, width, downside misses, counts, and an interval that respects dependence', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../docs/audit/2026-12-19/frozen');
  const card = scorecard(fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))), b7 = card.bands[7], b30 = card.bands[30];
  // the published record as it stands: 495 seven-day forecasts are 4 separate periods; 150 thirty-day ones are not yet one
  assert.deepEqual(b7.samples, { forecasts: 495, days: 33, coins: 15, periods: 4 }); assert.deepEqual(b30.samples, { forecasts: 150, days: 10, coins: 15, periods: 0 });
  assert.equal(b7.insufficient, true); assert.equal(b30.insufficient, true); assert.equal(MIN_PERIODS, 10);
  assert.deepEqual(b7.coverage.map(c => [c.nominal, c.observed]), [[0.05, 0.158], [0.1, 0.273], [0.25, 0.457], [0.5, 0.729], [0.75, 0.949], [0.9, 0.994], [0.95, 1]]);
  assert.equal(b7.coverage[0].observed, b7.below05); assert.equal(+(b7.coverage[5].observed - b7.coverage[1].observed).toFixed(3), b7.in80);
  assert.ok(b7.ci95.in80[0] < b7.in80 && b7.in80 < b7.ci95.in80[1]); assert.ok(b7.ci95.in80[1] - b7.ci95.in80[0] > 0.25, 'four periods: a wide interval, as it should be');
  assert.deepEqual(b30.ci95.in80, [null, null], 'no interval is offered on ten days of thirty-day forecasts');
  assert.deepEqual([b7.downside.below10, b7.downside.days], [0.273, 17]); assert.ok(b7.downside.medianMissPct < 0 && b7.downside.worstMissPct < b7.downside.medianMissPct); assert.ok(b7.width80Pct > 10 && b30.width80Pct > b7.width80Pct);
  // a record that is exactly calibrated reports exactly that
  const lines = []; let n = 0;
  for (let d = 1; d <= 100; d++) for (let j = 0; j < 20; j++) { const day = new Date(Date.UTC(2026, 0, d)).toISOString().slice(0, 10), u = (n++ * 37 % 2000 + 0.5) / 2000, id = `bands|${day}|C${j}|7`;
    const q = { p05: 0.05, p10: 0.1, p25: 0.25, p50: 0.5, p75: 0.75, p90: 0.9, p95: 0.95 };
    lines.push({ type: 'bands', id, day, due: day, sym: 'C' + j, k: 7, ref: 0.5, sigma: 0.03, q }, { type: 'score', ref: id, kind: 'bands', day, sym: 'C' + j, horizon: 7, close: u, in80: u >= 0.1 && u <= 0.9, in50: u >= 0.25 && u <= 0.75, below05: u < 0.05, above95: u > 0.95, ret: 0 }); }
  const c = scorecard(lines).bands[7]; assert.deepEqual(c.coverage.map(x => x.observed), [0.05, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95]); assert.equal(c.in80, 0.8); assert.equal(c.insufficient, false); assert.equal(c.samples.periods, 14);
  assert.ok(c.ci95.in80[0] <= 0.8 && c.ci95.in80[1] >= 0.8 && c.ci95.in80[1] - c.ci95.in80[0] < 0.1);
});
