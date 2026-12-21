// Validation hygiene (audit of 19 Dec 2026, stage 3): nothing that is measured or fitted "before the split" may depend
// on prices from the split on. The test does not inspect the code — it changes the future and checks the past did not move.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DAY } from '../engine/series.js';
import { modelHashOf, configHashOf, versionsOf, versionTag } from '../scripts/provenance.js';
import config from '../pt.config.js';
import shipped from '../model/model.js';
import { makeMarket, rng } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPLIT = '2026-04-01', VALID = '2025-11-01', UNTIL = '2026-11-09';
function writeCache(market, perturbFrom = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-cal-')), cut = perturbFrom ? Date.parse(perturbFrom + 'T00:00:00Z') : Infinity; let k = 0;
  for (const [sym, bars] of market) { const r = rng(1000 + k++); let f = 1;
    const out = bars.map(b => { if (b[0] < cut) return b; f *= Math.exp((r() - 0.5) * 0.12); return [b[0], b[1] * f, b[2] * f * 1.01, b[3] * f * 0.99, b[4] * f, b[5], b[6] * f]; });
    fs.writeFileSync(path.join(dir, sym + 'USDT.json'), JSON.stringify(out)); }
  return dir;
}
async function calibrate(cache) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-model-'));
  const r = spawnSync(process.execPath, ['scripts/calibrate.js', '--offline'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PT_DATA_DIR: cache, PT_UNTIL: UNTIL, PT_MODEL_OUT: out, PT_CAL_START: '2024-01-01', PT_CAL_VALID: VALID, PT_CAL_SPLIT: SPLIT } });
  assert.equal(r.status, 0, r.stderr.slice(-800));
  return (await import(pathToFileURL(path.join(out, 'model.js')).href + '?t=' + Math.random())).default;
}

test('calibration: changing every price from the split on changes nothing measured or fitted before it', async () => {
  const market = makeMarket({ coins: 45, days: 900 });
  const A = await calibrate(writeCache(market)), B = await calibrate(writeCache(market, SPLIT));
  const PA = A.forecast.validation.procedure, PB = B.forecast.validation.procedure;
  // the split itself: three stretches, with the samples whose 30-day outcome crosses a boundary removed from the earlier side
  assert.equal(PA.purgeDays, 30); assert.ok(PA.train.samples > 3000 && PA.validation.samples > 2000 && PA.test.samples > 3000, JSON.stringify([PA.train.samples, PA.validation.samples, PA.test.samples]));
  assert.ok(PA.train.purged > 0 && PA.validation.purged > 0);
  const gap = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
  assert.equal(gap(PA.train.through, VALID), 31, 'the last training sample starts 31 days before validation: its 30-day outcome ends the day before');
  assert.equal(gap(PA.validation.through, SPLIT), 31);
  // unchanged by the future: sample counts, winsorisation limits, volatility cut-points, the scores the choice was made on, the choice
  assert.deepEqual(PB.train, PA.train); assert.deepEqual(PB.validation, PA.validation); assert.deepEqual(PB.winsorisation, PA.winsorisation);
  assert.deepEqual(PB.sigmaCuts.train, PA.sigmaCuts.train); assert.deepEqual(PB.sigmaCuts.beforeSplit, PA.sigmaCuts.beforeSplit);
  assert.deepEqual(B.forecast.validation.selection, A.forecast.validation.selection);
  // …and every statistic reported for "before the split"
  for (const k of A.forecast.horizons) assert.deepEqual(B.rank.horizons[k].train, A.rank.horizons[k].train, `rank ${k}d, before the split`);
  for (const a of ['BTC', 'ETH', 'universe']) assert.deepEqual(B.market.gateCurves[a].train, A.market.gateCurves[a].train, `gate curve ${a}, before the split`);
  // the test side does move (the perturbation is real), and so do the hashes
  const tA = A.forecast.validation[A.forecast.validation.chosen], tB = B.forecast.validation[B.forecast.validation.chosen];
  assert.notEqual(tB.bands[7].pinball, tA.bands[7].pinball); assert.notDeepEqual(B.rank.horizons[30].test, A.rank.horizons[30].test);
  assert.notEqual(B.provenance.inputHash, A.provenance.inputHash); assert.notEqual(B.provenance.modelHash, A.provenance.modelHash);
  assert.equal(B.provenance.configHash, A.provenance.configHash);
  // the test-period report carries what the brief asks for: nominal vs observed, width, downside misses, counts, dependence-aware intervals
  const b = tA.bands[30]; assert.deepEqual(b.coverage.map(c => c.nominal), [0.05, 0.10, 0.25, 0.50, 0.75, 0.90, 0.95]);
  assert.ok(b.ci95.in80[0] <= b.in80 && b.in80 <= b.ci95.in80[1]); assert.ok(b.width.meanPct80 > 0); assert.ok(b.samples.periods < b.samples.days && b.samples.days < b.samples.forecasts);
  assert.equal(typeof b.downside.below10, 'number'); assert.equal(typeof tA.plan.predictedR, 'number'); assert.equal(typeof tA.plan.realisedR, 'number');
});

test('the shipped model says what it is: hashes that verify, build time apart from data time, and the procedure it went through', () => {
  const P = shipped.provenance; assert.ok(P, 'model.provenance');
  assert.equal(P.modelHash, modelHashOf(shipped), 'the stored hash is the hash of the model'); assert.equal(P.configHash, configHashOf(config), 'measured with the rules in pt.config.js');
  assert.match(P.inputHash, /^[0-9a-f]{64}$/); assert.match(P.universeHash, /^[0-9a-f]{64}$/); assert.equal(P.dataThrough, shipped.fittedThrough); assert.ok(Date.parse(P.builtAt) > Date.parse(P.dataThrough));
  assert.equal(P.engineVersion, config.version); assert.deepEqual(P.calibration, { start: config.calibration.start, validationFrom: config.calibration.validationFrom, split: config.calibration.split, purgeDays: 30 });
  const V = shipped.forecast.validation; assert.equal(V.selection.on, 'validation'); assert.equal(V.chosen, V.selection.chosen); assert.equal(shipped.forecast.mode, V.chosen);
  assert.equal(V.selection.chosen, V.selection.bucketed < V.selection.pooled ? 'bucketed' : 'pooled'); assert.ok(V[V.chosen].bands[7].ci95, 'the test-period report is the chosen kind\'s');
  assert.ok(!V[V.chosen === 'pooled' ? 'bucketed' : 'pooled'], 'the kind that was not chosen is not scored on the test period: the test chooses nothing');
  // a ledger line's version tag is engine | rules | model, from these same hashes
  assert.equal(versionTag(versionsOf(config, shipped)), `${config.version}|${P.configHash.slice(0, 8)}|${P.modelHash.slice(0, 8)}`);
});
