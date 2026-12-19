#!/usr/bin/env node
// PrecisionTimer — calibrate.  Measures everything the board is allowed to say, and writes it to
// model/model.js.  This is also the backtest: it replays the engine's own snapshot() for every day
// since config.calibration.start, with a point-in-time universe (delisted coins included while they
// traded), and reports every rule separately for the period from config.calibration.split onward.
// The forecast tables go through three stretches of history (config.calibration): fitted on TRAIN, the kind of table
// chosen on VALIDATION, and that choice scored once on TEST — which chooses nothing. A sample whose forward window
// crosses a boundary is purged from the earlier side, and every threshold that is "fitted" (winsorisation limits,
// volatility cut-points) comes from the fitting side only. For rules you design, the later period is only a fair
// test if you had the idea before looking at it.
//
//   npm run calibrate                 download/refresh history into .cache/1d, then measure
//   npm run calibrate -- --offline    measure from the cache only
//   PT_DATA_DIR=/some/dir             use another cache directory
//   PT_UNTIL=2026-07-31 PT_MODEL_OUT=/tmp/m   measure as of a past date, write elsewhere
//   PT_CAL_START / PT_CAL_VALID / PT_CAL_SPLIT   other calibration dates than pt.config.js (what-if runs and the test suite)
//
// To test an idea: change pt.config.js (or add a factor / detector in engine/), run this, and read
// model/REPORT.md. If the out-of-sample columns don't improve, the idea didn't work.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import config from '../pt.config.js';
import { DAY, buildSeries, splitSegments } from '../engine/series.js';
import { isExcludedName } from '../engine/universe.js';
import { snapshot, indexAt } from '../engine/board.js';
import { HORIZONS, PROBS, TOUCH_STEP, TOUCH_MAX, STOPS, TARGETS, bands, touchProb, planOdds } from '../engine/forecast.js';
import { DETECTORS, planFor } from '../engine/detectors.js';
import { makeClient, pooled } from '../engine/data.js';
import { gatePath, exposurePath } from '../engine/signal.js';
import { sha, rulesOf, configHashOf, modelHashOf, engineCommit } from './provenance.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const CACHE = process.env.PT_DATA_DIR || path.join(ROOT, '.cache', '1d');
// PT_UNTIL=YYYY-MM-DD measures as if that were the last closed day (used by `npm run paper` for honest forward tests)
const NOW = process.env.PT_UNTIL ? Date.parse(process.env.PT_UNTIL + 'T00:00:00Z') + DAY : Date.now();
const OUT = process.env.PT_MODEL_OUT || path.join(ROOT, 'model');
const CAL = { start: process.env.PT_CAL_START || config.calibration.start, split: process.env.PT_CAL_SPLIT || config.calibration.split,
  validationFrom: process.env.PT_CAL_VALID || (process.env.PT_CAL_SPLIT ? process.env.PT_CAL_SPLIT : config.calibration.validationFrom || config.calibration.split) };
const START = Date.parse(CAL.start), SPLIT = Date.parse(CAL.split), VALID = Date.parse(CAL.validationFrom);
if (!(VALID <= SPLIT)) throw new Error('calibration.validationFrom must not be later than calibration.split');
const BUILT_AT = new Date().toISOString();   // when this build actually ran (generatedAt is the as-of time, which PT_UNTIL can set in the past)
if (!HORIZONS.includes(config.plan.maxDays)) throw new Error(`config.plan.maxDays must be one of ${HORIZONS} (the horizons the model measures)`);
const KMAX = Math.max(...HORIZONS);
const log = (...a) => console.error(...a);
const rd = (x, d = 4) => (x === null || x === undefined || Number.isNaN(x) ? null : +x.toFixed(d));
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const quant = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);
const isoDay = t => new Date(t).toISOString().slice(0, 10);

/* ───────────────────────── 1. data ───────────────────────── */
async function refreshCache() {
  fs.mkdirSync(CACHE, { recursive: true });
  const client = makeClient(config.data);
  const syms = (await client.usdtSymbols()).map(s => s.sym).filter(s => !isExcludedName(s));
  log(`refreshing ${syms.length} USDT pairs into ${CACHE} (source ${client.source})`);
  let done = 0, failed = 0;
  await pooled(syms, 8, async sym => {
    const file = path.join(CACHE, sym + 'USDT.json');
    let have = []; try { have = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* new symbol */ }
    // re-fetch the last two cached bars too: the newest one may have been stored while still forming
    have = have.slice(0, Math.max(0, have.length - 2));
    const from = have.length ? have[have.length - 1][0] + DAY : START;
    try { const { bars } = await client.dailySince(sym, from, NOW); fs.writeFileSync(file, JSON.stringify(have.concat(bars))); }
    catch (e) { failed++; if (failed <= 5) log(`  ${sym}: ${e.message}`); }
    if (++done % 100 === 0) log(`  ${done}/${syms.length}`);
  });
  if (failed > syms.length * 0.1) throw new Error(`${failed} of ${syms.length} symbols failed to download — refusing to calibrate on partial data`);
  log(`refresh done (${failed} failed)`);
}

const INPUTS = {};   // sym → hash of the closed candles it was built from (the model's input hash is over these)
function loadSeries() {
  const out = [];
  for (const f of fs.readdirSync(CACHE)) {
    if (!f.endsWith('USDT.json')) continue;
    const sym = f.slice(0, -9); if (isExcludedName(sym)) continue;
    let bars = JSON.parse(fs.readFileSync(path.join(CACHE, f), 'utf8')).filter(b => b[0] + DAY <= NOW && b[4] > 0 && b[1] > 0);
    INPUTS[sym] = sha(bars.map(b => b.slice(0, 7))).slice(0, 16);
    const segs = splitSegments(bars);
    segs.forEach((seg, q) => { if (seg.length >= 60) out.push(buildSeries(q === segs.length - 1 ? sym : `${sym}~${q}`, seg)); });
  }
  return out;
}

/* ───────────────────────── helpers ───────────────────────── */
function seeded(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
// 95% CI of a mean of per-observation values, resampling whole calendar blocks (observations on
// nearby days are not independent; this is what keeps the intervals honest).
function blockCI(byDaySum, byDayCnt, block, reps = 600, seed = 7) {
  const T = byDaySum.length; if (T < block * 3) return [null, null];
  const rnd = seeded(seed), nb = Math.ceil(T / block), ps = new Float64Array(T + 1), pc = new Float64Array(T + 1), ms = [];
  for (let i = 0; i < T; i++) { ps[i + 1] = ps[i] + byDaySum[i]; pc[i + 1] = pc[i] + byDayCnt[i]; }
  for (let r = 0; r < reps; r++) { let S = 0, C = 0; for (let b = 0; b < nb; b++) { const a = Math.floor(rnd() * (T - block + 1)); S += ps[a + block] - ps[a]; C += pc[a + block] - pc[a]; } if (C > 0) ms.push(S / C); }
  ms.sort((a, b) => a - b);
  return ms.length ? [ms[Math.floor(ms.length * 0.025)], ms[Math.floor(ms.length * 0.975)]] : [null, null];
}
function dist(values) {            // summary of a list of returns (fractions) → percentages
  const v = values.filter(x => x !== null && !Number.isNaN(x)); if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  return { n: v.length, mean: rd(mean(v) * 100, 2), median: rd(quant(s, 0.5) * 100, 2), pUp: rd(v.filter(x => x > 0).length / v.length, 3),
    pDown10: rd(v.filter(x => x < -0.10).length / v.length, 3), p10: rd(quant(s, 0.1) * 100, 1), p90: rd(quant(s, 0.9) * 100, 1) };
}

/* ───────────────────────── 2. replay ───────────────────────── */
async function main() {
  if (!args.has('--offline')) await refreshCache();
  const t00 = Date.now();
  const seriesList = loadSeries();
  const btc = seriesList.find(S => S.sym === 'BTC'), eth = seriesList.find(S => S.sym === 'ETH');
  if (!btc || !eth) throw new Error('BTC/ETH history missing from the cache');
  const lastT = btc.t[btc.n - 1];
  const days = []; for (let t = Math.max(START, btc.t[0]); t <= lastT; t += DAY) days.push(t);
  const T = days.length, dayIdx = t => Math.round((t - days[0]) / DAY);
  log(`${seriesList.length} series · ${T} days ${isoDay(days[0])} → ${isoDay(lastT)} · replaying snapshot() for each day…`);

  // one record per (member, day)
  const R = { D: [], S: [], i: [], q: [], tier: [], rp: [], sg: [], ev: [] };
  const mkt = new Array(T).fill(null);
  for (let D = 0; D < T; D++) {
    const snap = snapshot(seriesList, days[D], config);
    if (!snap.btc || snap.members.length < 30) continue;
    mkt[D] = { ...snap.market, n: snap.members.length };
    for (const m of snap.members) { if (m.rankPct === null) continue; R.D.push(D); R.S.push(m.S); R.i.push(m.i); R.q.push(m.quintile); R.tier.push(m.tier); R.rp.push(m.rankPct); R.sg.push(m.f.sigma); R.ev.push(m.events); }
  }
  // the gate depends on the path (hysteresis, confirmation under the 200-day EMA): replay it day by day over the whole history
  const readings = mkt.map(m => (m ? { trend: m.trend, full: 3, above200: m.components.btcAbove200 } : null));
  { const gp = gatePath(readings, config.regime);
    for (let D = 0; D < T; D++) if (mkt[D]) mkt[D].gate = gp[D] === true ? 'ON' : 'OFF'; }
  const N = R.D.length;
  log(`replay done in ${((Date.now() - t00) / 1000).toFixed(1)}s — ${N} member-days, ${mkt.filter(Boolean).length} days with a universe`);

  // forward close-to-close returns (reference = the signal bar's close), winsorised, minus the same-day universe mean.
  // The winsorisation limits are "fitted" numbers, so they come from the fitting side only: samples whose whole
  // forward window ends before the split. They are then applied unchanged to every period.
  const splitD = dayIdx(SPLIT), valD = dayIdx(VALID);
  const fwd = {}, exc = {}, uniMean = {}, winsor = {};
  for (const k of HORIZONS) {
    const raw = new Float64Array(N).fill(NaN);
    for (let r = 0; r < N; r++) { const S = R.S[r], i = R.i[r]; if (i + k < S.n) raw[r] = S.c[i + k] / S.c[i] - 1; }
    const srt = []; for (let r = 0; r < N; r++) if (!Number.isNaN(raw[r]) && R.D[r] + k < splitD) srt.push(raw[r]); srt.sort((a, b) => a - b);
    const lo = quant(srt, 0.005), hi = quant(srt, 0.995); winsor[k] = { lo: rd(lo, 4), hi: rd(hi, 4), n: srt.length };
    const w = raw.map(x => (Number.isNaN(x) ? NaN : Math.min(hi, Math.max(lo, x))));
    const sum = new Float64Array(T), cnt = new Float64Array(T);
    for (let r = 0; r < N; r++) if (!Number.isNaN(w[r])) { sum[R.D[r]] += w[r]; cnt[R.D[r]]++; }
    fwd[k] = w; uniMean[k] = Array.from(sum, (s, D) => (cnt[D] ? s / cnt[D] : null));
    exc[k] = w.map((x, r) => (Number.isNaN(x) ? NaN : x - uniMean[k][R.D[r]]));
  }
  const ERAS = { all: [0, T], train: [0, splitD], test: [splitD, T] };
  const inEra = (r, e) => R.D[r] >= ERAS[e][0] && R.D[r] < ERAS[e][1];
  // "before the split" for a k-day outcome means the outcome is known before the split, not just the start of it
  const inEraK = (r, e, k) => (e === 'train' ? R.D[r] + k < splitD : inEra(r, e));

  /* ───────── 3. RANK ───────── */
  const rank = { factors: config.rank.factors, horizons: {} };
  for (const k of HORIZONS) {
    const o = {};
    for (const e of Object.keys(ERAS)) {
      const q = Array.from({ length: 5 }, () => ({ x: 0, raw: 0, n: 0, beat: 0 }));
      const topS = new Float64Array(T), topC = new Float64Array(T), botS = new Float64Array(T), botC = new Float64Array(T);
      for (let r = 0; r < N; r++) { if (!inEraK(r, e, k) || Number.isNaN(exc[k][r])) continue; const a = q[R.q[r] - 1]; a.x += exc[k][r]; a.raw += fwd[k][r]; a.n++; if (exc[k][r] > 0) a.beat++;
        if (R.q[r] === 5) { topS[R.D[r]] += exc[k][r]; topC[R.D[r]]++; } if (R.q[r] === 1) { botS[R.D[r]] += exc[k][r]; botC[R.D[r]]++; } }
      // spread series by day (top − bottom), bootstrapped
      const [lo, hi] = ERAS[e]; const spS = [], spC = [];
      for (let D = lo; D < hi; D++) { if (topC[D] && botC[D]) { spS.push(topS[D] / topC[D] - botS[D] / botC[D]); spC.push(1); } else { spS.push(0); spC.push(0); } }
      const ciS = blockCI(Float64Array.from(spS), Float64Array.from(spC), Math.max(k, 5));
      const ciT = blockCI(topS.subarray(lo, hi), topC.subarray(lo, hi), Math.max(k, 5)), ciB = blockCI(botS.subarray(lo, hi), botC.subarray(lo, hi), Math.max(k, 5));
      const nDays = spC.reduce((a, b) => a + b, 0);
      o[e] = {
        quintileExcess: q.map(a => rd(a.n ? a.x / a.n * 100 : null, 2)), quintileRaw: q.map(a => rd(a.n ? a.raw / a.n * 100 : null, 2)), quintileBeat: q.map(a => rd(a.n ? a.beat / a.n : null, 3)),
        topCI: ciT.map(x => rd(x === null ? null : x * 100, 2)), bottomCI: ciB.map(x => rd(x === null ? null : x * 100, 2)),
        spread: rd(nDays ? spS.reduce((a, b) => a + b, 0) / nDays * 100 : null, 2), spreadCI: ciS.map(x => rd(x === null ? null : x * 100, 2)), days: nDays, n: q.reduce((a, b) => a + b.n, 0),
      };
    }
    rank.horizons[k] = o;
  }

  /* ───────── 4. MARKET ───────── */
  const assetFwd = (S, k) => days.map(t => { const i = indexAt(S, t); return i >= 0 && i + k < S.n ? S.c[i + k] / S.c[i] - 1 : null; });
  const F = { universe: uniMean, BTC: {}, ETH: {} };
  for (const k of HORIZONS) { F.BTC[k] = assetFwd(btc, k); F.ETH[k] = assetFwd(eth, k); }
  const stateStats = (pred, era = 'all') => {
    const out = { days: 0 };
    for (const a of ['universe', 'BTC', 'ETH']) { out[a] = {}; for (const k of HORIZONS) { const v = []; for (let D = ERAS[era][0]; D < ERAS[era][1]; D++) if (mkt[D] && pred(mkt[D]) && F[a][k][D] !== null) v.push(F[a][k][D]); out[a][k] = dist(v); } }
    for (let D = ERAS[era][0]; D < ERAS[era][1]; D++) if (mkt[D] && pred(mkt[D])) out.days++;
    return out;
  };
  const market = { byTrend: {}, gate: {}, washout: stateStats(m => m.washout), allDays: stateStats(() => true) };
  for (const s of [0, 1, 2, 3]) market.byTrend[s] = stateStats(m => m.trend === s);
  for (const g of ['ON', 'OFF']) market.gate[g] = { all: stateStats(m => m.gate === g), test: stateStats(m => m.gate === g, 'test') };
  // gate as an exposure rule: hold when ON at the close, cash when OFF; 0.10% per switch
  const dailyRet = S => days.map(t => { const i = indexAt(S, t); return i >= 0 && i + 1 < S.n ? S.c[i + 1] / S.c[i] - 1 : null; });
  const ewRet = (() => { const s = new Float64Array(T), c = new Float64Array(T); for (let r = 0; r < N; r++) { const S = R.S[r], i = R.i[r]; if (i + 1 >= S.n) continue; const x = S.c[i + 1] / S.c[i] - 1; if (x > 1.5 || x < -0.6) continue; s[R.D[r]] += x; c[R.D[r]]++; } return Array.from(s, (v, D) => (c[D] >= 30 ? v / c[D] : null)); })();
  function curve(ret, gated, [lo, hi], cost = 0.001) {
    let eq = 1, peak = 1, dd = 0, n = 0, on = 0, sw = 0, prev = null;
    for (let D = lo; D < hi; D++) { if (ret[D] === null || !mkt[D]) continue; const p = gated ? (mkt[D].gate === 'ON' ? 1 : 0) : 1;
      if (prev !== null && p !== prev) { eq *= 1 - cost; sw++; } prev = p; eq *= 1 + (p ? ret[D] : 0); if (eq > peak) peak = eq; dd = Math.min(dd, eq / peak - 1); n++; on += p; }
    const yrs = n / 365;
    return { totalPct: rd((eq - 1) * 100, 1), cagrPct: rd((Math.pow(eq, 1 / yrs) - 1) * 100, 1), maxDrawdownPct: rd(dd * 100, 1), inMarket: rd(on / n, 3), switchesPerYear: rd(sw / yrs, 1), years: rd(yrs, 2) };
  }
  market.gateCurves = {};
  for (const [name, ret] of [['BTC', dailyRet(btc)], ['ETH', dailyRet(eth)], ['universe', ewRet]]) {
    market.gateCurves[name] = {};
    // a day's return runs to the NEXT close: the last day counted as "before the split" is the one whose next close is still before it
    for (const e of ['train', 'test']) { const span = e === 'train' ? [ERAS.train[0], Math.max(ERAS.train[0], ERAS.train[1] - 1)] : ERAS[e]; market.gateCurves[name][e] = { hold: curve(ret, false, span), gated: curve(ret, true, span) }; }
  }

  /* ───────── 4b. DAILY SIGNAL (engine/signal.js) — the record printed next to every briefing ───────── */
  const signal = { coins: {}, note: 'decision at the daily close, held to the next close; 0.10% cost per unit of exposure changed' };
  { const gp = gatePath(readings, config.regime);
    const gateOf = tt => { const D = dayIdx(tt); return D >= 0 && D < T && mkt[D] ? gp[D] : null; };
    // the same rule without the confirmation under the 200-day EMA — printed next to the shipped rule so its effect stays visible
    const confirmDays = Math.max(1, config.regime.bearConfirmDays || 1);
    const gp1 = confirmDays > 1 ? gatePath(readings, { ...config.regime, bearConfirmDays: 1 }) : null;
    const gate1Of = tt => { const D = dayIdx(tt); return D >= 0 && D < T && mkt[D] ? gp1[D] : null; };
    { let n = 0, n1 = 0, p = null, p1 = null, c = 0; for (let D = 0; D < T; D++) { if (!mkt[D]) continue; c++; if (p !== null && gp[D] !== p) n++; p = gp[D]; if (gp1) { if (p1 !== null && gp1[D] !== p1) n1++; p1 = gp1[D]; } }
      signal.gate = { confirmDays, flipsPerYear: rd(n / (c / 365), 1), flipsPerYearNoConfirm: gp1 ? rd(n1 / (c / 365), 1) : null }; }
    // share of each big rally caught / each big fall taken (swings of 25%+ for BTC, 30%+ for the rest, on closes)
    const zigzag = (S, lo, th) => { const piv = []; let dir = 0, ext = S.c[lo], ei = lo;
      for (let i = lo + 1; i < S.n; i++) { const q = S.c[i];
        if (dir >= 0) { if (q > ext) { ext = q; ei = i; } else if (q <= ext * (1 - th)) { piv.push({ i: ei, type: 'H', p: ext }); dir = -1; ext = q; ei = i; } }
        if (dir === -1) { if (q < ext) { ext = q; ei = i; } else if (q >= ext * (1 + th)) { piv.push({ i: ei, type: 'L', p: ext }); dir = 1; ext = q; ei = i; } } }
      return piv; };
    const v11Of = tt => { const D = dayIdx(tt); return D >= 0 && D < T && mkt[D] ? mkt[D].trend >= 2 : null; };
    const firstD = mkt.findIndex(Boolean);
    const sim = (S, xs, lo, hi) => {            // xs[i] = exposure decided at close i
      let eq = 1, hold = 1, pk = 1, hpk = 1, dd = 0, hdd = 0, n = 0, ex = 0, sw = 0, prev = 0;
      const trades = []; let open = null;
      for (let i = lo; i < hi; i++) { const x = xs[i] ?? 0, rt = S.c[i + 1] / S.c[i] - 1;
        if (Math.abs(x - prev) > 1e-9) { eq *= 1 - 0.001 * Math.abs(x - prev); sw++;
          if (prev === 0) open = { i, eq }; else if (x === 0 && open) { trades.push(eq / open.eq - 1); open = null; } }
        prev = x; eq *= 1 + x * rt; hold *= 1 + rt; n++; ex += x;
        pk = Math.max(pk, eq); dd = Math.min(dd, eq / pk - 1); hpk = Math.max(hpk, hold); hdd = Math.min(hdd, hold / hpk - 1); }
      const yrs = n / 365, w = trades.filter(x => x > 0);
      return { from: isoDay(S.t[lo]), to: isoDay(S.t[hi]), years: rd(yrs, 2), totalPct: rd((eq - 1) * 100, 1), cagrPct: rd((Math.pow(eq, 1 / yrs) - 1) * 100, 1), maxDrawdownPct: rd(dd * 100, 1),
        holdTotalPct: rd((hold - 1) * 100, 1), holdCagrPct: rd((Math.pow(hold, 1 / yrs) - 1) * 100, 1), holdMaxDrawdownPct: rd(hdd * 100, 1),
        exposure: rd(ex / n, 3), changesPerYear: rd(sw / yrs, 1), trades: trades.length, hit: trades.length ? rd(w.length / trades.length, 3) : null,
        avgWinPct: w.length ? rd(mean(w) * 100, 1) : null, avgLossPct: trades.length > w.length ? rd(mean(trades.filter(x => x <= 0)) * 100, 1) : null };
    };
    const coins = [...new Set([...(config.signal.coins || []), ...(config.holdings || []), ...(config.track || [])])];
    for (const sym of coins) {
      const S = seriesList.find(x => x.sym === sym); if (!S) continue;
      const lo0 = Math.max(201, S.t.findIndex(tt => tt >= days[firstD])); if (lo0 < 0 || lo0 >= S.n - 30) continue;
      const path = exposurePath(S, gateOf, lo0, config.signal.capitulation), xs = path.map(p => (p ? p.x : 0));
      const old = S.t.map(tt => (v11Of(tt) ? 1 : 0));
      const splitI = S.t.findIndex(tt => tt >= SPLIT), hi = S.n - 1;
      // capitulation trades on their own, and what the coin did after every BUY / SELL
      const capTrades = []; let ci = null;
      for (let i = lo0; i < S.n; i++) { const p = path[i]; if (!p) continue;
        if (p.mode === 'capitulation' && ci === null) ci = i;
        if (ci !== null && p.mode !== 'capitulation') { let dip = S.c[ci]; for (let j = ci + 1; j <= i; j++) dip = Math.min(dip, S.l[j]);   // deepest low before the exit
          capTrades.push({ day: isoDay(S.t[ci]), why: path[ci].cap.why || 'rsi', entry: S.c[ci], exit: S.c[i], exitDay: isoDay(S.t[i]), how: p.mode === 'trend' ? 'gate ON (kept, now 100%)' : p.exit, retPct: rd((S.c[i] / S.c[ci] - 1) * 100, 1), dipPct: rd((dip / S.c[ci] - 1) * 100, 1) }); ci = null; } }
      const after = { buy: [], sell: [] };
      for (let i = lo0 + 1; i + 30 < S.n; i++) { const a = xs[i - 1], b = xs[i]; if (a === 0 && b > 0) after.buy.push(S.c[i + 30] / S.c[i] - 1); if (a > 0 && b === 0) after.sell.push(S.c[i + 30] / S.c[i] - 1); }
      let noConfirm = null;
      if (gp1) { const x1 = exposurePath(S, gate1Of, lo0, config.signal.capitulation).map(p => (p ? p.x : 0)), slim = o => ({ cagrPct: o.cagrPct, maxDrawdownPct: o.maxDrawdownPct, changesPerYear: o.changesPerYear });
        noConfirm = { all: slim(sim(S, x1, lo0, hi)), test: splitI > lo0 ? slim(sim(S, x1, splitI, hi)) : null }; }
      // the same rule without the flush entry of the tranche, for the coins that have a tranche
      let noFlush = null; const CC = config.signal.capitulation;
      if (CC.flush && CC.size > 0 && (!CC.coins || CC.coins.includes(sym))) { const x2 = exposurePath(S, gateOf, lo0, { ...CC, flush: null }).map(p => (p ? p.x : 0)), slim = o => ({ cagrPct: o.cagrPct, maxDrawdownPct: o.maxDrawdownPct, changesPerYear: o.changesPerYear });
        noFlush = { all: slim(sim(S, x2, lo0, hi)), test: splitI > lo0 ? slim(sim(S, x2, splitI, hi)) : null }; }
      // a handful of trades: a true median (the mean of the two middle values when the count is even), not quant()'s upper one
      const mid = a => { const s = [...a].sort((p, q) => p - q), n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
      const capBy = why => { const a = capTrades.filter(x => x.why === why);
        return { n: a.length, hit: a.length ? rd(a.filter(x => x.retPct > 0).length / a.length, 3) : null, medianPct: a.length ? rd(mid(a.map(x => x.retPct)), 1) : null, medianDipPct: a.length ? rd(mid(a.map(x => x.dipPct)), 1) : null }; };
      const piv = zigzag(S, lo0, sym === 'BTC' ? 0.25 : 0.30), up = [], dn = [];
      for (let k = 0; k + 1 < piv.length; k++) { const a = piv[k], b = piv[k + 1]; let g = 1; for (let i = a.i + 1; i <= b.i; i++) g *= 1 + xs[i - 1] * (S.c[i] / S.c[i - 1] - 1); (a.type === 'L' ? up : dn).push(Math.log(g) / Math.log(b.p / a.p)); }
      const med = a => (a.length ? quant([...a].sort((x, y) => x - y), 0.5) : null);
      signal.coins[sym] = {
        all: sim(S, xs, lo0, hi), test: splitI > lo0 ? sim(S, xs, splitI, hi) : null,
        v11: { all: sim(S, old, lo0, hi), test: splitI > lo0 ? sim(S, old, splitI, hi) : null },
        noConfirm, ...(noFlush ? { noFlush } : {}),
        capture: { rallies: up.length, rallyShare: rd(med(up), 3), falls: dn.length, fallShare: rd(med(dn), 3) },
        capitulation: { n: capTrades.length, hit: capTrades.length ? rd(capTrades.filter(x => x.retPct > 0).length / capTrades.length, 3) : null, medianPct: capTrades.length ? rd(mid(capTrades.map(x => x.retPct)), 1) : null,
          ...(capTrades.length ? { byEntry: { rsi: capBy('rsi'), flush: capBy('flush') } } : {}), recent: capTrades.slice(-6) },
        after30: { buy: dist(after.buy), sell: dist(after.sell) },
      };
    }
  }

  /* ───────── 5. EVENTS ───────── */
  const P = config.plan, planK = P.maxDays;
  function planR(S, i) {         // frozen plan from the signal close; stop first if both trade on the same day
    const pl = planFor(S.c[i], S.atr[i], P); if (!pl || i + planK >= S.n) return null;
    for (let j = i + 1; j <= i + planK; j++) { if (S.l[j] <= pl.stop) return -1; if (S.h[j] >= pl.target) return P.targetAtr / P.stopAtr; }
    return (S.c[i + planK] - pl.entry) / (pl.entry - pl.stop);
  }
  const planAll = new Float64Array(N).fill(NaN); for (let r = 0; r < N; r++) { const x = planR(R.S[r], R.i[r]); if (x !== null) planAll[r] = x; }
  const planBase = e => { const v = []; for (let r = 0; r < N; r++) if (inEra(r, e) && !Number.isNaN(planAll[r])) v.push(planAll[r]); return { n: v.length, meanR: rd(mean(v), 3), win: rd(v.filter(x => x > 0).length / v.length, 3) }; };
  function eventStats(idx) {
    const o = { n: idx.length };
    for (const k of [7, 30]) {
      const xs = idx.map(r => exc[k][r]).filter(x => !Number.isNaN(x)).sort((a, b) => a - b), rw = idx.map(r => fwd[k][r]).filter(x => !Number.isNaN(x));
      const sum = new Float64Array(T), cnt = new Float64Array(T); for (const r of idx) if (!Number.isNaN(exc[k][r])) { sum[R.D[r]] += exc[k][r]; cnt[R.D[r]]++; }
      const ci = xs.length >= 30 ? blockCI(sum, cnt, Math.max(k, 5)) : [null, null];
      o[k] = xs.length ? { n: xs.length, excessMean: rd(mean(xs) * 100, 2), excessCI: ci.map(x => rd(x === null ? null : x * 100, 2)), excessMedian: rd(quant(xs, 0.5) * 100, 2), beat: rd(xs.filter(x => x > 0).length / xs.length, 3),
        p10: rd(quant(xs, 0.1) * 100, 1), p90: rd(quant(xs, 0.9) * 100, 1), rawMean: rd(mean(rw) * 100, 2), rawUp: rd(rw.filter(x => x > 0).length / rw.length, 3) } : null;
    }
    const pr = idx.map(r => planAll[r]).filter(x => !Number.isNaN(x));
    o.plan = pr.length ? { n: pr.length, meanR: rd(mean(pr), 3), win: rd(pr.filter(x => x > 0).length / pr.length, 3), targetHit: rd(pr.filter(x => x >= P.targetAtr / P.stopAtr - 1e-9).length / pr.length, 3), stopHit: rd(pr.filter(x => x <= -1 + 1e-9).length / pr.length, 3) } : null;
    return o;
  }
  const events = { plan: { ...P, baseline: { all: planBase('all'), test: planBase('test') } }, byEvent: {} };
  for (const id of Object.keys(DETECTORS)) {
    events.byEvent[id] = { label: DETECTORS[id].label, describe: DETECTORS[id].describe, tiers: {} };
    for (const tier of ['all', 'leader', 'middle', 'laggard']) {
      const pick = e => { const a = []; for (let r = 0; r < N; r++) if (inEra(r, e) && R.ev[r].includes(id) && (tier === 'all' || R.tier[r] === tier)) a.push(r); return a; };
      events.byEvent[id].tiers[tier] = { all: eventStats(pick('all')), test: eventStats(pick('test')) };
    }
  }
  // rank-tier baselines, so an event can be read against "just being a leader"
  events.tierBaseline = {};
  for (const tier of ['leader', 'middle', 'laggard']) { const pick = e => { const a = []; for (let r = 0; r < N; r++) if (inEra(r, e) && R.tier[r] === tier) a.push(r); return a; }; events.tierBaseline[tier] = { all: eventStats(pick('all')), test: eventStats(pick('test')) }; }

  /* ───────── 6. FORECAST TABLES ───────── */
  log('building forecast tables…');
  const NS = STOPS.length, NT = TARGETS.length, NG = Math.round(TOUCH_MAX / TOUCH_STEP) + 1, NH = HORIZONS.length;
  // per-sample path summaries
  const ok = new Uint8Array(N), Z = HORIZONS.map(() => new Float32Array(N)), MN = HORIZONS.map(() => new Float32Array(N)), MX = HORIZONS.map(() => new Float32Array(N));
  const dnDay = new Uint8Array(N * NS).fill(255), upDay = new Uint8Array(N * NT).fill(255);
  for (let r = 0; r < N; r++) {
    const S = R.S[r], i = R.i[r], sg = R.sg[r]; if (!(sg > 0) || i + KMAX >= S.n) continue;
    ok[r] = 1; const p = S.c[i]; let mn = 0, mx = 0, a = 0, b = 0;
    for (let j = 1; j <= KMAX; j++) {
      const lo = Math.log(S.l[i + j] / p) / sg, hi = Math.log(S.h[i + j] / p) / sg;
      if (lo < mn) mn = lo; if (hi > mx) mx = hi;
      while (a < NS && -mn >= STOPS[a]) dnDay[r * NS + a++] = j;
      while (b < NT && mx >= TARGETS[b]) upDay[r * NT + b++] = j;
      const h = HORIZONS.indexOf(j); if (h >= 0) { Z[h][r] = Math.log(S.c[i + j] / p) / sg; MN[h][r] = mn; MX[h][r] = mx; }
    }
  }
  function fit(idx) {
    const out = { n: idx.length, q: {}, dn: {}, up: {}, plan: {} };
    HORIZONS.forEach((k, h) => {
      const zs = Float32Array.from(idx, r => Z[h][r]).sort();
      out.q[k] = PROBS.map(p => rd(quant(zs, p), 3));
      const hd = new Float64Array(NG), hu = new Float64Array(NG);
      for (const r of idx) { hd[Math.min(NG - 1, Math.floor(-MN[h][r] / TOUCH_STEP))]++; hu[Math.min(NG - 1, Math.floor(MX[h][r] / TOUCH_STEP))]++; }
      const surv = hist => { const o = new Array(NG); let c = 0; for (let g = NG - 1; g >= 0; g--) { c += hist[g]; o[g] = rd(c / idx.length, 4); } return o; };
      out.dn[k] = surv(hd); out.up[k] = surv(hu);
      const pT = new Float64Array(NS * NT), pS = new Float64Array(NS * NT), mz = new Float64Array(NS * NT), zz = new Float64Array(NS * NT), op = new Float64Array(NS * NT);
      for (const r of idx) { const z = Z[h][r];
        for (let s = 0; s < NS; s++) { const ds = dnDay[r * NS + s];
          for (let t = 0; t < NT; t++) { const du = upDay[r * NT + t], c = s * NT + t;
            if (ds <= k && ds <= du) pS[c]++; else if (du <= k) pT[c]++; else { op[c]++; mz[c] += z; zz[c] += z * z; } } } }
      const grid = (arr, f) => Array.from({ length: NS }, (_, s) => Array.from({ length: NT }, (_, t) => f(arr, s * NT + t)));
      // mz, vz: mean and variance of z among the plans still open at the time limit (for the arithmetic payoff of that outcome)
      out.plan[k] = { pT: grid(pT, (a, c) => rd(a[c] / idx.length, 4)), pS: grid(pS, (a, c) => rd(a[c] / idx.length, 4)), mz: grid(mz, (a, c) => rd(op[c] ? a[c] / op[c] : 0, 3)),
        vz: grid(zz, (a, c) => rd(op[c] ? Math.max(0, a[c] / op[c] - (mz[c] / op[c]) ** 2) : 0, 3)) };
    });
    return out;
  }
  function fitModel(idx) {      // pooled + three volatility buckets (cuts = terciles of σ in the fitting set)
    const sg = idx.map(r => R.sg[r]).sort((a, b) => a - b), cuts = [rd(quant(sg, 1 / 3), 5), rd(quant(sg, 2 / 3), 5)];
    const b = [[], [], []]; for (const r of idx) b[R.sg[r] < cuts[0] ? 0 : R.sg[r] < cuts[1] ? 1 : 2].push(r);
    return { sigmaCuts: cuts, pooled: fit(idx), buckets: b.map(fit) };
  }
  // TRAIN | VALIDATION | TEST, purged. A sample counts on a side only if its whole forward window (the longest
  // horizon, KMAX days) is known there: one that starts before a boundary and ends after it is dropped from the
  // earlier side, so nothing is fitted on prices from the stretch it is then scored on.
  const allIdx = [], trainIdx = [], valIdx = [], preIdx = [], testIdx = []; let purgedTrain = 0, purgedPre = 0;
  for (let r = 0; r < N; r++) { if (!ok[r]) continue; const D = R.D[r]; allIdx.push(r);
    if (D >= splitD) { testIdx.push(r); continue; }
    if (D + KMAX >= splitD) { purgedPre++; continue; }
    preIdx.push(r);
    if (D >= valD) valIdx.push(r); else if (D + KMAX < valD) trainIdx.push(r); else purgedTrain++; }
  // Score tables on a set of samples through the engine's own lookup functions. detail = false: the pinball loss only
  // (all that the choice of table needs).
  function validate(F, mode, idx, detail = true) {
    const M = { forecast: { ...F, mode } }, v = { bands: {}, touch: {}, byCoin: {} };
    let d0 = Infinity, d1 = -1; for (const r of idx) { if (R.D[r] < d0) d0 = R.D[r]; if (R.D[r] > d1) d1 = R.D[r]; }
    const span = d1 >= d0 ? d1 - d0 + 1 : 0;
    for (const k of [7, 30]) {
      const h = HORIZONS.indexOf(k); let loss = 0, n = 0, wLog = 0, wPct = 0, missSum = 0, missSig = 0;
      const below = PROBS.map(() => 0), dayOf = new Set(), coins = new Set(), missDays = new Set();
      const S80 = new Float64Array(span), S50 = new Float64Array(span), S05 = new Float64Array(span), S95 = new Float64Array(span), CN = new Float64Array(span), missPct = [];
      for (const r of idx) { const b = bands(M, 1, R.sg[r], k), y = Math.exp(Z[h][r] * R.sg[r]), qs = [b.p05, b.p10, b.p25, b.p50, b.p75, b.p90, b.p95], d = R.D[r] - d0;
        PROBS.forEach((p, j) => { const e = Math.log(y) - Math.log(qs[j]); loss += e * (p - (e < 0 ? 1 : 0)); if (y < qs[j]) below[j]++; }); n++;
        if (!detail) continue;
        CN[d]++; if (y >= b.p10 && y <= b.p90) S80[d]++; if (y >= b.p25 && y <= b.p75) S50[d]++; if (y < b.p05) S05[d]++; if (y > b.p95) S95[d]++;
        wLog += Math.log(b.p90 / b.p10); wPct += (b.p90 - b.p10) / b.p50; dayOf.add(R.D[r]); coins.add(R.S[r].sym);
        if (y < b.p10) { missPct.push(y / b.p10 - 1); missSum += y / b.p10 - 1; missSig += Math.log(b.p10 / y) / (R.sg[r] * Math.sqrt(k)); missDays.add(R.D[r]); } }
      v.bands[k] = { n, pinball: rd(loss / n / PROBS.length * 100, 4) };
      if (!detail) continue;
      const tot = a => a.reduce((x, y) => x + y, 0), ci = a => blockCI(a, CN, Math.max(k, 5)).map(x => rd(x, 3));
      missPct.sort((a, b) => a - b);
      Object.assign(v.bands[k], { in80: rd(tot(S80) / n, 3), in50: rd(tot(S50) / n, 3), below05: rd(tot(S05) / n, 3), above95: rd(tot(S95) / n, 3),
        // nominal vs observed: for each quantile line, the share of outcomes that closed below it (should equal the line's own number)
        coverage: PROBS.map((p, j) => ({ nominal: p, observed: rd(below[j] / n, 3) })),
        // uncertainty that respects dependence: neighbouring days and coins on the same day are not separate observations.
        // Whole blocks of calendar days are resampled (block = the horizon); `periods` is how many non-overlapping
        // windows the stretch really holds.
        ci95: { in80: ci(S80), in50: ci(S50), below05: ci(S05), above95: ci(S95), method: `block bootstrap over calendar days, block ${Math.max(k, 5)} days, 600 resamples` },
        samples: { forecasts: n, days: dayOf.size, coins: coins.size, periods: Math.floor(dayOf.size / k) },
        width: { meanLog80: rd(wLog / n, 4), meanPct80: rd(wPct / n * 100, 1) },      // width of the 80% band: ln(p90/p10), and (p90 − p10) / median in %
        // outcomes that closed under the 10% line: how many (nominal 10%), on how many separate days, and how far under
        downside: { below10: rd(missPct.length / n, 3), days: missDays.size, meanMissPct: rd(missPct.length ? missSum / missPct.length * 100 : null, 1), medianMissPct: rd(missPct.length ? quant(missPct, 0.5) * 100 : null, 1),
          worstMissPct: rd(missPct.length ? missPct[0] * 100 : null, 1), meanMissSigma: rd(missPct.length ? missSig / missPct.length : null, 2) } });
      const edges = [0, 0.02, 0.05, 0.10, 0.20, 0.35, 0.50, 0.70, 0.90, 1.0001];
      for (const [side, dists] of [['down', [-0.05, -0.10, -0.15, -0.20, -0.30, -0.40]], ['up', [0.05, 0.10, 0.20, 0.30, 0.50]]]) {
        const acc = edges.slice(1).map(() => ({ p: 0, y: 0, n: 0 }));
        for (const r of idx) for (const d of dists) { const pr = touchProb(M, 1, 1 + d, R.sg[r], k), x = Math.abs(Math.log(1 + d)) / R.sg[r], hit = side === 'down' ? (-MN[h][r] >= x ? 1 : 0) : (MX[h][r] >= x ? 1 : 0);
          const bi = edges.findIndex((e, j) => j > 0 && pr < e) - 1; acc[bi].p += pr; acc[bi].y += hit; acc[bi].n++; }
        v.touch[`${side}${k}`] = acc.map((a, j) => ({ bin: `${Math.round(edges[j] * 100)}–${Math.round(Math.min(1, edges[j + 1]) * 100)}%`, predicted: rd(a.n ? a.p / a.n : null, 3), realised: rd(a.n ? a.y / a.n : null, 3), n: a.n }));
      }
    }
    if (!detail) return v;
    for (const sym of ['BTC', 'ETH', ...config.holdings.filter(s => s !== 'ETH' && s !== 'BTC')]) {
      const sub = idx.filter(r => R.S[r].sym === sym); if (sub.length < 100) continue; v.byCoin[sym] = {};
      for (const k of [7, 30]) { const h = HORIZONS.indexOf(k); let in80 = 0, lo5 = 0; const tp = {};
        for (const r of sub) { const b = bands(M, 1, R.sg[r], k), y = Math.exp(Z[h][r] * R.sg[r]); if (y >= b.p10 && y <= b.p90) in80++; if (y < b.p05) lo5++; }
        for (const d of [-0.10, -0.20, -0.30, 0.10, 0.20]) { let ps = 0, ys = 0; for (const r of sub) { const x = Math.abs(Math.log(1 + d)) / R.sg[r]; ps += touchProb(M, 1, 1 + d, R.sg[r], k); ys += d < 0 ? (-MN[h][r] >= x ? 1 : 0) : (MX[h][r] >= x ? 1 : 0); } tp[`${d > 0 ? '+' : ''}${d * 100}%`] = { predicted: rd(ps / sub.length, 3), realised: rd(ys / sub.length, 3) }; }
        v.byCoin[sym][k] = { n: sub.length, periods: Math.floor(sub.length / k), in80: rd(in80 / sub.length, 3), below05: rd(lo5 / sub.length, 3), touch: tp }; }
    }
    // plan reliability: predicted P(target first) for the config plan vs what happened
    { let pp = 0, ps = 0, yt = 0, ys = 0, n = 0, ev = 0, rr = 0;
      for (const r of idx) { const S = R.S[r], i = R.i[r], pl = planFor(S.c[i], S.atr[i], P); if (!pl || Number.isNaN(planAll[r])) continue; const o = planOdds(M, { entry: pl.entry, stop: pl.stop, target: pl.target, sigma: R.sg[r], k: planK }); if (!o) continue;
        pp += o.pTarget; ps += o.pStop; ev += o.expR; rr += planAll[r]; if (planAll[r] >= P.targetAtr / P.stopAtr - 1e-9) yt++; if (planAll[r] <= -1 + 1e-9) ys++; n++; }
      v.plan = { n, predictedTarget: rd(pp / n, 3), realisedTarget: rd(yt / n, 3), predictedStop: rd(ps / n, 3), realisedStop: rd(ys / n, 3), predictedR: rd(ev / n, 3), realisedR: rd(rr / n, 3) }; }
    return v;
  }
  // 1. fit both kinds of table on TRAIN; 2. choose on VALIDATION; 3. refit the chosen kind on everything before the
  // split and score it ONCE on TEST; 4. the tables that ship are fitted on all complete samples (most data) — their
  // only out-of-sample test is the live ledger, and the report says so.
  const fTrain = fitModel(trainIdx);
  const sel = { pooled: validate(fTrain, 'pooled', valIdx, false), bucketed: validate(fTrain, 'bucketed', valIdx, false) };
  const score = v => v.bands[7].pinball + v.bands[30].pinball;
  const mode = valIdx.length && score(sel.bucketed) < score(sel.pooled) ? 'bucketed' : 'pooled';
  log(`forecast tables: TRAIN ${trainIdx.length} samples (${purgedTrain} purged) → VALIDATION ${valIdx.length} (${purgedPre} purged before the split): pooled pinball ${score(sel.pooled).toFixed(4)} vs volatility-bucketed ${score(sel.bucketed).toFixed(4)} → ${mode}`);
  const fPre = fitModel(preIdx), vTest = validate(fPre, mode, testIdx, true);
  log(`…refitted on everything before the split (${preIdx.length} samples) and scored once on TEST (${testIdx.length}): pinball ${score(vTest).toFixed(4)}, 80% band held ${vTest.bands[7].in80} (7d) / ${vTest.bands[30].in80} (30d)`);
  const fAll = fitModel(allIdx);
  const dOf = D => isoDay(days[Math.max(0, Math.min(T - 1, D))]);
  const maxD = idx => { let m = -1; for (const r of idx) if (R.D[r] > m) m = R.D[r]; return m; }, minD = idx => { let m = T; for (const r of idx) if (R.D[r] < m) m = R.D[r]; return m; };
  const forecast = { mode, probs: PROBS, horizons: HORIZONS, sigmaCuts: fAll.sigmaCuts, pooled: fAll.pooled, buckets: fAll.buckets,
    fittedOn: { samples: allIdx.length, through: dOf(maxD(allIdx)), note: 'the shipped tables use every sample with a complete forward window; they are not the tables scored below — those were fitted on data before the split only' },
    validation: { note: 'kind of table chosen on VALIDATION (tables fitted on TRAIN); the choice was then refitted on all data before the split and scored once on TEST',
      split: CAL.split, chosen: mode,
      procedure: { purgeDays: KMAX, train: { from: dOf(minD(trainIdx)), through: dOf(valD - KMAX - 1), samples: trainIdx.length, purged: purgedTrain },
        validation: { from: CAL.validationFrom, through: dOf(splitD - KMAX - 1), samples: valIdx.length, purged: purgedPre },
        test: { from: CAL.split, through: dOf(maxD(testIdx)), samples: testIdx.length, fittedOnSamples: preIdx.length },
        winsorisation: winsor, sigmaCuts: { train: fTrain.sigmaCuts, beforeSplit: fPre.sigmaCuts, shipped: fAll.sigmaCuts } },
      selection: { on: 'validation', metric: 'pinball loss, 7d + 30d', pooled: rd(score(sel.pooled), 4), bucketed: rd(score(sel.bucketed), 4), chosen: mode },
      [mode]: vTest } };

  /* ───────── 7. write ───────── */
  const sizeByYear = {}; for (let D = 0; D < T; D++) if (mkt[D]) sizeByYear[new Date(days[D]).getUTCFullYear()] = mkt[D].n;
  // which coins were "the market" on each day: one hash over the whole point-in-time universe
  const uni = new Map(); for (let r = 0; r < N; r++) { if (!uni.has(R.D[r])) uni.set(R.D[r], []); uni.get(R.D[r]).push(R.S[r].sym); }
  const universeHash = sha([...uni].sort((a, b) => a[0] - b[0]).map(([D, a]) => `${isoDay(days[D])}:${a.sort().join(',')}`).join('\n'));
  const model = {
    generatedAt: new Date(NOW).toISOString(), engineVersion: config.version, fittedFrom: isoDay(days.find((_, D) => mkt[D])), fittedThrough: isoDay(lastT), split: CAL.split,
    sample: { memberDays: N, days: mkt.filter(Boolean).length, series: seriesList.length, universeSizeAtYearEnd: sizeByYear, forecastSamples: allIdx.length },
    config: rulesOf(config),
    // What this model is and what it was built from. builtAt = when the build ran; dataThrough = the last closed daily
    // candle it saw (they differ whenever a model is built as of a past date, or days after its data ends).
    provenance: { builtAt: BUILT_AT, dataThrough: isoDay(lastT), engineVersion: config.version, engineCommit: engineCommit(ROOT), configHash: configHashOf(config),
      inputHash: sha(Object.keys(INPUTS).sort().map(k => `${k}:${INPUTS[k]}`).join('\n')), inputSeries: Object.keys(INPUTS).length, universeHash,
      calibration: { start: CAL.start, validationFrom: CAL.validationFrom, split: CAL.split, purgeDays: KMAX }, modelHash: null },
    rank, market, events, forecast, signal,
  };
  model.provenance.modelHash = modelHashOf(model);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'model.js'), '// GENERATED by scripts/calibrate.js — measurements, not settings. Do not edit by hand; re-run `npm run calibrate`.\nexport default ' + JSON.stringify(model) + ';\n');
  fs.writeFileSync(path.join(OUT, 'REPORT.md'), report(model));
  log(`wrote ${path.join(OUT, 'model.js')} (${(fs.statSync(path.join(OUT, 'model.js')).size / 1024).toFixed(0)} KB) and REPORT.md in ${((Date.now() - t00) / 1000).toFixed(1)}s`);
  console.log(report(model));
}

/* ───────────────────────── report ───────────────────────── */
function report(m) {
  const f = (x, d = 2) => (x === null || x === undefined ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d)), pc = x => (x === null || x === undefined ? '—' : (x * 100).toFixed(0) + '%');
  const L = [];
  const PV = m.provenance || {};
  L.push(`# PrecisionTimer model — measured ${m.generatedAt.slice(0, 10)}`, '',
    `Built ${String(PV.builtAt || m.generatedAt).slice(0, 16).replace('T', ' ')} UTC from daily candles through ${PV.dataThrough || m.fittedThrough} · engine ${m.engineVersion}${PV.engineCommit ? ' (' + PV.engineCommit.slice(0, 12) + (PV.engineCommit.endsWith('+uncommitted') ? ', with uncommitted changes' : '') + ')' : ''}`,
    `model ${String(PV.modelHash || '').slice(0, 16)} · rules ${String(PV.configHash || '').slice(0, 16)} · inputs ${String(PV.inputHash || '').slice(0, 16)} (${PV.inputSeries ?? '?'} series) · universe ${String(PV.universeHash || '').slice(0, 16)}`, '',
    `History ${m.fittedFrom} → ${m.fittedThrough} · ${m.sample.memberDays.toLocaleString('en-US')} coin-days · ${m.sample.days} days · universe = top ${m.config.universe.size} by 30-day median $ volume, re-selected every day.`,
    `"Since ${m.split.slice(0, 4)}" = from ${m.split} on. For the range, touch and plan tables (section 4) that is an out-of-sample test: they were fitted on earlier data only, the kind of table was chosen on a separate stretch, and samples whose outcome window crossed a boundary were dropped.`,
    `For the rules themselves (which rank factors, the trend facts, the event definitions) it is weaker — they were picked with the whole history in view, so read those columns as "it also held in the later period". The only fully independent test is the live scorecard.`, '',
    `## 1. Rank (${m.rank.factors.join(' + ')}) — average return over the same-day universe, %`, '',
    '| horizon | period | worst fifth | 2nd | 3rd | 4th | best fifth | best − worst [95% CI] |', '|---|---|---|---|---|---|---|---|');
  for (const k of m.forecast.horizons) for (const e of ['train', 'test']) { const o = m.rank.horizons[k][e]; L.push(`| ${k}d | ${e === 'test' ? 'since ' + m.split.slice(0, 4) : 'before ' + m.split.slice(0, 4)} | ${o.quintileExcess.map(x => f(x)).join(' | ')} | ${f(o.spread)} [${f(o.spreadCI[0], 1)}, ${f(o.spreadCI[1], 1)}] |`); }
  L.push('', '## 2. Market trend state — what followed, all history (median %, share of periods that were up, chance of a 10%+ drop)', '',
    '| state | days | BTC 30d | ETH 30d | top-100 avg 30d |', '|---|---|---|---|---|');
  const cell = d => (d ? `${f(d.median, 1)}% · up ${pc(d.pUp)} · −10% ${pc(d.pDown10)}` : '—');
  for (const s of [3, 2, 1, 0]) { const o = m.market.byTrend[s]; L.push(`| ${s}/3 | ${o.days} | ${cell(o.BTC[30])} | ${cell(o.ETH[30])} | ${cell(o.universe[30])} |`); }
  { const o = m.market.washout; L.push(`| washout (median RSI < ${m.config.regime.washoutMedianRsi}) | ${o.days} | ${cell(o.BTC[30])} | ${cell(o.ETH[30])} | ${cell(o.universe[30])} |`); }
  L.push('', '### Exposure gate (turns ON at ' + m.config.regime.gateOnAt + '/3, OFF at ' + m.config.regime.gateOffAt + '/3; 0.10% per switch)', '', '| asset | period | buy & hold | gated | max drawdown hold → gated | switches / yr |', '|---|---|---|---|---|---|');
  for (const a of ['BTC', 'ETH', 'universe']) for (const e of ['train', 'test']) { const c = m.market.gateCurves[a][e]; L.push(`| ${a} | ${e === 'test' ? 'since ' + m.split.slice(0, 4) : 'before ' + m.split.slice(0, 4)} | ${f(c.hold.totalPct, 0)}% | ${f(c.gated.totalPct, 0)}% | ${f(c.hold.maxDrawdownPct, 0)}% → ${f(c.gated.maxDrawdownPct, 0)}% | ${c.gated.switchesPerYear} |`); }
  L.push('', `## 3. Events — return over the same-day universe, and the frozen plan (stop ${m.events.plan.stopAtr} ATR, target ${m.events.plan.targetAtr} ATR, ${m.events.plan.maxDays} days)`, '',
    `Any coin on any day, same plan: ${f(m.events.plan.baseline.all.meanR, 3)}R (since ${m.split.slice(0, 4)}: ${f(m.events.plan.baseline.test.meanR, 3)}R).`, '',
    '| event | rank tier | period | n | 7d excess [CI] | beat market | 30d excess | plan mean R | plan win |', '|---|---|---|---|---|---|---|---|---|');
  for (const [id, E] of Object.entries(m.events.byEvent)) for (const tier of ['leader', 'middle', 'laggard', 'all']) for (const e of ['all', 'test']) { const o = E.tiers[tier][e]; if (!o.n) continue;
    L.push(`| ${E.label} | ${tier} | ${e === 'test' ? 'since ' + m.split.slice(0, 4) : 'all'} | ${o.n} | ${o[7] ? `${f(o[7].excessMean)}% [${f(o[7].excessCI[0], 1)}, ${f(o[7].excessCI[1], 1)}]` : '—'} | ${o[7] ? pc(o[7].beat) : '—'} | ${o[30] ? f(o[30].excessMean) + '%' : '—'} | ${o.plan ? f(o.plan.meanR, 3) : '—'} | ${o.plan ? pc(o.plan.win) : '—'} |`); }
  L.push('', '| just being in the tier (no event) | period | n | 7d excess | 30d excess | plan mean R |', '|---|---|---|---|---|---|');
  for (const tier of ['leader', 'middle', 'laggard']) for (const e of ['all', 'test']) { const o = m.events.tierBaseline[tier][e]; L.push(`| ${tier} | ${e === 'test' ? 'since ' + m.split.slice(0, 4) : 'all'} | ${o.n} | ${o[7] ? f(o[7].excessMean) + '%' : '—'} | ${o[30] ? f(o[30].excessMean) + '%' : '—'} | ${o.plan ? f(o.plan.meanR, 3) : '—'} |`); }
  const V = m.forecast.validation[m.forecast.validation.chosen];
  const G = m.signal.gate, cd = G && G.confirmDays > 1;
  L.push('', `## 3b. Daily signal — market gate (ON at ${m.config.regime.gateOnAt}/3, OFF at ${m.config.regime.gateOffAt}/3${cd ? `; under BTC's 200-day EMA the ON reading must repeat for ${G.confirmDays} closes` : ''}) + half-size capitulation tranche`, '',
    cd ? `Gate flips per year: ${G.flipsPerYear} with the ${G.confirmDays}-close rule, ${G.flipsPerYearNoConfirm} without it.` : `Gate flips per year: ${G ? G.flipsPerYear : '—'}.`, '',
    `| coin | period | signal CAGR / max DD | buy & hold CAGR / max DD | ${cd ? 'without the ' + G.confirmDays + '-close rule | ' : ''}plain gate, no tranche | in market | changes / yr | capitulation trades (hit) | rallies caught / falls taken (median share) |`, `|---|---|---|---|${cd ? '---|' : ''}---|---|---|---|---|`);
  for (const [sym, c] of Object.entries(m.signal.coins)) for (const e of ['all', 'test']) { const s = c[e], v = c.v11[e], nc = c.noConfirm && c.noConfirm[e]; if (!s) continue;
    L.push(`| ${sym} | ${e === 'test' ? 'since ' + m.split.slice(0, 4) : s.from.slice(0, 4) + '→'} | ${f(s.cagrPct, 0)}% / ${f(s.maxDrawdownPct, 0)}% | ${f(s.holdCagrPct, 0)}% / ${f(s.holdMaxDrawdownPct, 0)}% | ${cd ? (nc ? `${f(nc.cagrPct, 0)}% / ${f(nc.maxDrawdownPct, 0)}%` : '—') + ' | ' : ''}${f(v.cagrPct, 0)}% / ${f(v.maxDrawdownPct, 0)}% | ${pc(s.exposure)} | ${s.changesPerYear} | ${e === 'all' ? `${c.capitulation.n} (${pc(c.capitulation.hit)})` : ''} | ${e === 'all' && c.capture ? `${pc(c.capture.rallyShare)} of ${c.capture.rallies} / ${pc(c.capture.fallShare)} of ${c.capture.falls}` : ''} |`); }
  { const CC = m.config.signal.capitulation, FL = CC.flush, rows = Object.entries(m.signal.coins).filter(([, c]) => c.capitulation && c.capitulation.byEntry);
    if (rows.length) {
      L.push('', `Half-size buy by entry — the turn (RSI back over ${CC.rsi} with a close above the prior day's high)${FL ? ` and the flush (a low ${Math.round(FL.drop * 100)}% or more under the prior close, closing in the ${FL.close === 0.5 ? 'upper half' : `top ${Math.round((1 - FL.close) * 100)}%`} of the day's range)` : ''}:`, '',
        '| coin | entry | trades | winners | median result | median deepest dip before the exit | signal without the flush entry: CAGR / max DD, and since the split |', '|---|---|---|---|---|---|---|');
      for (const [sym, c] of rows) for (const k of ['rsi', 'flush']) { const b = c.capitulation.byEntry[k]; if (k === 'flush' && !FL) continue;
        L.push(`| ${sym} | ${k === 'rsi' ? 'turn' : 'flush'} | ${b.n} | ${b.n ? pc(b.hit) : '—'} | ${b.n ? f(b.medianPct, 1) + '%' : '—'} | ${b.n ? f(b.medianDipPct, 1) + '%' : '—'} | ${k === 'flush' && c.noFlush ? `${f(c.noFlush.all.cagrPct, 0)}% / ${f(c.noFlush.all.maxDrawdownPct, 0)}%, ${c.noFlush.test ? `${f(c.noFlush.test.cagrPct, 0)}% / ${f(c.noFlush.test.maxDrawdownPct, 0)}%` : '—'}` : ''} |`); } } }
  const VV = m.forecast.validation, PR = VV.procedure, SEL = VV.selection, ci = a => (a && a[0] !== null ? `[${pc(a[0])}–${pc(a[1])}]` : '');
  L.push('', `## 4. Ranges and touch probabilities — purged out-of-sample check (tables: ${m.forecast.mode})`, '');
  if (PR) L.push(`How it was done. Fitted on ${PR.train.from} → ${PR.train.through} (${PR.train.samples.toLocaleString('en-US')} coin-days). The kind of table — one pooled table, or one per volatility bucket — was chosen on ${PR.validation.from} → ${PR.validation.through} (${PR.validation.samples.toLocaleString('en-US')}): pooled ${SEL.pooled} vs bucketed ${SEL.bucketed} (pinball loss, lower is better) → **${SEL.chosen}**. That choice was refitted on everything before ${m.split} (${PR.test.fittedOnSamples.toLocaleString('en-US')}) and scored once on ${PR.test.from} → ${PR.test.through} (${PR.test.samples.toLocaleString('en-US')}), below. Samples whose ${PR.purgeDays}-day outcome window crossed a boundary were dropped from the earlier side (${PR.train.purged.toLocaleString('en-US')} and ${PR.validation.purged.toLocaleString('en-US')}).`, '',
    `The tables that ship are fitted on every complete sample through ${m.forecast.fittedOn ? m.forecast.fittedOn.through : m.fittedThrough} — more data, but not the tables scored here. Their only out-of-sample test is the live ledger.`, '');
  L.push('| horizon | 80% band held [95% CI] | 50% band held | closed below the 5% line [95% CI] | closed above the 95% line | average width of the 80% band | forecasts · days · separate periods |', '|---|---|---|---|---|---|---|');
  for (const k of [7, 30]) { const b = V.bands[k]; L.push(`| ${k}d | ${pc(b.in80)} ${b.ci95 ? ci(b.ci95.in80) : ''} | ${pc(b.in50)} ${b.ci95 ? ci(b.ci95.in50) : ''} | ${(b.below05 * 100).toFixed(1)}% ${b.ci95 ? ci(b.ci95.below05) : ''} | ${(b.above95 * 100).toFixed(1)}% | ${b.width ? b.width.meanPct80 + '% of the median' : '—'} | ${b.samples ? `${b.samples.forecasts.toLocaleString('en-US')} · ${b.samples.days} · ${b.samples.periods}` : b.n} |`); }
  if (V.bands[7].coverage) { L.push('', 'Nominal vs observed — share of outcomes that closed below each line (it should equal the line\'s own number):', '', '| horizon | ' + m.forecast.probs.map(p => Math.round(p * 100) + '% line').join(' | ') + ' |', '|---|' + m.forecast.probs.map(() => '---').join('|') + '|');
    for (const k of [7, 30]) L.push(`| ${k}d | ` + V.bands[k].coverage.map(c => (c.observed * 100).toFixed(1) + '%').join(' | ') + ' |');
    L.push('', 'The intervals resample whole blocks of calendar days: forecasts made on neighbouring days, and for different coins on the same day, are not separate observations. "Separate periods" is how many non-overlapping windows the test stretch holds — the honest sample size for a statement about the horizon.');
    L.push('', 'Downside misses (outcomes under the 10% line, which should happen 10% of the time):', '');
    for (const k of [7, 30]) { const d = V.bands[k].downside; L.push(`- ${k}d: ${(d.below10 * 100).toFixed(1)}% of forecasts, on ${d.days} separate days; when it missed, the close was a median ${d.medianMissPct}% under the line (mean ${d.meanMissPct}%, worst ${d.worstMissPct}%)`); } }
  L.push('', 'Touch probability — predicted vs realised (levels 5–50% away from spot):', '');
  for (const key of ['down7', 'down30', 'up7', 'up30']) L.push(`- ${key}: ` + V.touch[key].filter(b => b.n > 200).map(b => `${Math.round(b.predicted * 100)}→${Math.round(b.realised * 100)}`).join(' · '));
  L.push('', 'By coin (80% band held · closed below the 5% line; touch predicted → realised). One coin gives about ' + (V.byCoin.BTC ? V.byCoin.BTC[30].periods : '35') + ' separate 30-day periods, so these are indications, not measurements:', '');
  for (const [sym, o] of Object.entries(V.byCoin)) L.push(`- ${sym}: 7d ${pc(o[7].in80)} · ${o[7].below05 === undefined ? '—' : (o[7].below05 * 100).toFixed(1) + '%'}, 30d ${pc(o[30].in80)} · ${o[30].below05 === undefined ? '—' : (o[30].below05 * 100).toFixed(1) + '%'}; 30d touch ` + Object.entries(o[30].touch).map(([d, t]) => `${d} ${Math.round(t.predicted * 100)}→${Math.round(t.realised * 100)}`).join(', '));
  L.push('', `Plan odds (config plan, ${m.events.plan.maxDays}d): target first predicted ${pc(V.plan.predictedTarget)} vs realised ${pc(V.plan.realisedTarget)}; stop first ${pc(V.plan.predictedStop)} vs ${pc(V.plan.realisedStop)}${V.plan.predictedR !== undefined ? `; expectancy predicted ${f(V.plan.predictedR, 3)}R vs realised ${f(V.plan.realisedR, 3)}R (before costs)` : ''}. The plan tables were too optimistic out of sample; the calculator says so next to every answer.`, '');
  return L.join('\n');
}

main().catch(e => { console.error('CALIBRATION FAILED:', e.stack || e.message); process.exit(1); });
