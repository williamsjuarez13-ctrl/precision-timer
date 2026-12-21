// PrecisionTimer engine — the daily signal: what to hold, coin by coin, as a target exposure.
//
// Two layers, both read at the daily close (closed bars only):
//
//   1. MARKET GATE. ON when at least regime.gateOnAt of the three trend facts are true, OFF when at most
//      regime.gateOffAt are; anything in between keeps the previous state (hysteresis). The default 2/1
//      has no in-between: ON at 2+, OFF at 0-1. Hysteresis variants (3/1, 3/0, 2/0) flipped less but
//      returned less since 2020 with this universe (docs/EVIDENCE.md, section 7), so they are not used.
//      While BTC is under its own 200-day EMA the ON reading must repeat for regime.bearConfirmDays daily
//      closes in a row before the gate turns ON (a bear-market rally has to prove itself); above the
//      200-day EMA one close is enough, and the gate always turns OFF at the first OFF reading. Measured
//      2018-2026: every ON spell that began under the 200-day EMA and lasted one or two days lost money
//      (docs/EVIDENCE.md, section 8).
//      Gate ON → 100% of the coin's allocation. Gate OFF → 0%, except:
//
//   2. CAPITULATION TRANCHE (only while the gate is OFF, only for capitulation.coins). While the coin is at
//      least `below200` under its 200-day EMA, buy `size` (half) on either of two closes:
//        a. the turn: daily RSI has been at or below signal.capitulation.rsi and crosses back above it,
//           with a close above the prior day's high;
//        b. the flush: a day whose low is at least flush.drop under the prior close and that closes in the
//           upper flush.close of its range (docs/EVIDENCE.md, section 10).
//      Sell it all when the rally reaches the 200-day zone (RSI ≥ exitRsi and within exitWithin200 of the
//      EMA), on a close below the 20-day low at entry (on a flush day that is nearly always the day's own low), or after
//      maxDays. If the gate turns ON meanwhile, it becomes 100%.
//
// The same functions drive the backtest (scripts/calibrate.js) and the live board, so the record shown
// next to a signal is the record of exactly this rule.
import { rsi } from './indicators.js';
import { e200Known } from './series.js';

// One reading, one close. prev = { on, streak } after the previous close; x = { trend, full, above200 } for this one
// (full = number of trend facts available that day: 3, or 2 before breadth existed; above200 = BTC closed above its
// 200-day EMA — false switches the confirmation on; leave it out and one close is always enough), or null when the
// market state for this close is UNKNOWN. An unknown close never turns the gate OFF (or ON): the gate holds — and the
// run of ON closes is broken, because the confirmation asks for CONSECUTIVE closes, not three readings with a hole
// between them. The backtest (gatePath) and the live issued book (engine/issued.js) both advance through this.
export function stepGate(prev, x, R) {
  let on = prev && prev.on !== undefined ? prev.on : null, streak = (prev && prev.streak) || 0;
  if (!x || x.trend === null || x.trend === undefined) return { on, streak: 0, known: false };
  const need = Math.max(1, R.bearConfirmDays || 1), shift = 3 - (x.full ?? 3);
  const wantOn = x.trend >= R.gateOnAt - shift, wantOff = x.trend <= R.gateOffAt - shift;
  streak = wantOn ? streak + 1 : 0;
  if (wantOff) on = false;
  else if (wantOn && on !== true) on = !(x.above200 === false && streak < need);
  return { on, streak, known: true };
}
// readings oldest → newest, one per calendar day (null = unknown). One walk gives the gate per day (true / false, or
// null until the first decisive reading) and the current run of "would be ON" closes.
function walk(readings, R) {
  const path = []; let st = { on: null, streak: 0 };
  for (const x of readings) { st = stepGate(st, x, R); path.push(st.on); }
  return { path, streak: st.streak, need: Math.max(1, R.bearConfirmDays || 1) };
}
export function gatePath(readings, R) { return walk(readings, R).path; }

// Where the confirmation stands at the latest reading: need = closes required today (1 above the 200-day EMA),
// have = ON readings in a row so far, waiting = the reading says ON but the gate is still OFF.
export function gateConfirm(readings, R) {
  const w = walk(readings, R); let last = null;
  for (let j = readings.length - 1; j >= 0 && !last; j--) if (readings[j] && readings[j].trend !== null && readings[j].trend !== undefined) last = readings[j];
  const need = last && last.above200 === false ? w.need : 1;
  return { need, have: Math.min(w.streak, need), waiting: w.path.length > 0 && w.path[w.path.length - 1] !== true && w.streak > 0 };
}

// The next daily close that would put RSI(n) exactly at `target`, given the closes so far (RSI rises with the
// close, so bisect on the engine's own rsi()). null if it is outside half … one and a half times the last close.
export function closeForRsi(closes, target, n = 14) {
  const last = closes[closes.length - 1], at = x => { const v = rsi(closes.concat([x]), n); return v[v.length - 1] - target; };
  let lo = last * 0.5, hi = last * 1.5; if (!(at(lo) < 0) || !(at(hi) > 0)) return null;
  for (let k = 0; k < 48; k++) { const m = (lo + hi) / 2; if (at(m) > 0) hi = m; else lo = m; }
  return hi;
}

// A flush-reversal day: the low is at least F.drop under the prior close and the close is in the upper part of
// the day's range (F.close = 0.5 → the upper half). Known only at the close, like everything else here.
export function isFlush(S, i, F) {
  if (!F || i < 1 || !(S.c[i - 1] > 0)) return false;
  const range = S.h[i] - S.l[i];
  return range > 0 && S.l[i] <= S.c[i - 1] * (1 - F.drop) && S.c[i] - S.l[i] >= F.close * range;
}

// One coin, one close. g = the gate at this close (true / false / null); cap = the tranche open after the PREVIOUS
// close ({ t, entry, stop, why }) or null. Returns { x, mode: 'trend' | 'capitulation' | 'cash', cap?, exit? }.
// Pure and index-free in its memory (the tranche is carried by its entry time, not by a position in an array), so
// the backtest's exposurePath() and the live issued book (engine/issued.js) both advance through this one function:
// a rule change can alter what a REPLAY says about the past, but never what was carried forward.
export function stepCoin(S, i, g, cap, C) {
  if (g === true) return { x: 1, mode: 'trend' };
  const capOn = C.size > 0 && (!C.coins || C.coins.includes(S.sym));
  // The two conditions that measure the coin against its 200-day EMA (deep enough under it to buy; back near it to
  // sell) are only evaluated when the series has at least C.minBars200 candles (series.js): on a shallower history they are
  // NOT MET — no purchase, no target exit — and the step says so (shallow). The stop and the time limit do not
  // depend on the EMA and always apply.
  const deep = e200Known(S, i, C.minBars200 ?? 0), shallow = capOn && !deep;
  const r = S.rsi[i], rp = S.rsi[i - 1], e = S.e200[i], d = deep && e > 0 ? S.c[i] / e - 1 : null;
  if (!cap) {
    const turn = r !== null && rp !== null && rp <= C.rsi && r > C.rsi && S.c[i] > S.h[i - 1];
    if (capOn && d !== null && d <= -C.below200 && (turn || isFlush(S, i, C.flush))) {
      let lo = Infinity; for (let j = Math.max(0, i - C.stopLookback + 1); j <= i; j++) lo = Math.min(lo, S.l[j]);
      return { x: C.size, mode: 'capitulation', cap: { t: S.t[i], entry: S.c[i], stop: lo, why: turn ? 'rsi' : 'flush' } };
    }
    return shallow ? { x: 0, mode: 'cash', shallow: true } : { x: 0, mode: 'cash' };
  }
  // the time limit: the tranche is sold at the close C.maxDays days after its entry close (docs/EVIDENCE.md, section 12)
  const held = Math.round((S.t[i] - cap.t) / 864e5);
  let exit = null;
  if (S.c[i] < cap.stop) exit = 'stop';
  else if (r !== null && d !== null && r >= C.exitRsi && d >= -C.exitWithin200) exit = 'target';
  else if (held >= C.maxDays) exit = 'time';
  if (exit) return { x: 0, mode: 'cash', exit };
  return shallow ? { x: C.size, mode: 'capitulation', cap, shallow: true } : { x: C.size, mode: 'capitulation', cap };
}

// Exposure path for one coin: stepCoin() applied to every close from `from`. S = buildSeries() result; gateOf(t) →
// true / false / null for the daily bar opening at t. Returns an array aligned to S: null before `from`, else
// { x, mode, exit?, cap? } — cap.why says which entry bought it ('rsi' | 'flush'). This is a REPLAY under the rules
// passed in; what was actually published at each close lives in the issued book.
export function exposurePath(S, gateOf, from, C) {
  const path = new Array(S.n).fill(null); let cap = null;
  for (let i = Math.max(1, from); i < S.n; i++) {
    const s = stepCoin(S, i, gateOf(S.t[i]), cap, C);
    cap = s.cap ? (s.cap === cap ? cap : { i, ...s.cap }) : null;
    path[i] = s.mode === 'capitulation' ? { x: s.x, mode: s.mode, cap: { ...cap } } : s.exit ? { x: s.x, mode: s.mode, exit: s.exit } : { x: s.x, mode: s.mode };
  }
  return path;
}

// The word for moving from exposure a to exposure b.
export function actionOf(a, b) {
  if (b > a + 1e-9) return a <= 1e-9 ? 'BUY' : 'ADD';
  if (b < a - 1e-9) return b <= 1e-9 ? 'SELL' : 'TRIM';
  return b <= 1e-9 ? 'STAY OUT' : b >= 1 - 1e-9 ? 'HOLD' : 'HOLD HALF';
}

// Today's briefing for one coin, from its exposure path. Plain facts the page and alerts print as is.
// M (optional) = { above200, confirm } for the market: whether BTC is above its 200-day EMA and where the
// confirmation stands (gateConfirm) — only used to word what would turn the gate ON.
export function briefingFor(S, path, i, gate, trend, C, R, M = {}) {
  const p = path[i]; if (!p) return null;
  const prev = path[i - 1] || { x: 0 };
  let k = i; while (k > 0 && path[k - 1] && Math.abs(path[k - 1].x - p.x) < 1e-9) k--;
  const e = S.e200[i], d = e > 0 ? S.c[i] / e - 1 : null, r = S.rsi[i];
  const confirmDays = Math.max(1, R.bearConfirmDays || 1), cf = M.confirm;
  const gateOn = M.above200 === false && confirmDays > 1
    ? `the market trend holds ${R.gateOnAt}/3 or better for ${confirmDays} daily closes in a row (now ${trend}/3${cf && cf.have ? `, close ${cf.have} of ${cf.need}` : ''})`
    : `the market trend reaches ${R.gateOnAt}/3 (now ${trend}/3)`;
  const next = [];
  if (p.mode === 'trend') {
    next.push({ to: 0, when: `the market trend falls to ${R.gateOffAt}/3 or lower (now ${trend}/3)` });
  } else if (p.mode === 'capitulation') {
    next.push({ to: 0, when: `RSI reaches ${C.exitRsi} within ${Math.round(C.exitWithin200 * 100)}% of the 200-day EMA (≈ ${round(e * (1 - C.exitWithin200))} or higher)`, level: e * (1 - C.exitWithin200) });
    next.push({ to: 0, when: `the daily close is below ${round(p.cap.stop)} (stop: the 20-day low at entry)`, level: p.cap.stop });
    const held = Math.round((S.t[i] - p.cap.t) / 864e5);
    next.push({ to: 0, when: `${Math.max(0, C.maxDays - held)} more daily close${C.maxDays - held === 1 ? '' : 's'} pass without either (time limit: day ${C.maxDays} after the entry)` });
    next.push({ to: 1, when: gateOn });
  } else {
    next.push({ to: 1, when: gateOn });
    const capOn = C.size > 0 && (!C.coins || C.coins.includes(S.sym));
    if (!capOn) { /* no capitulation tranche for this coin */ }
    else if (d !== null && d <= -C.below200 && r !== null && r <= C.rsi) {
      // the tranche can trigger at the very next close: say which close does it
      const need = closeForRsi(S.c.slice(0, i + 1), C.rsi), level = need === null ? null : Math.max(need, S.h[i]);
      if (level !== null && level <= e * (1 - C.below200)) next.push({ to: C.size, when: `the next daily close is above ${roundUp(level)} (that puts RSI back over ${C.rsi} and the close over the prior day's high; RSI now ${r.toFixed(1)})`, level });
      else next.push({ to: C.size, when: `RSI crosses back above ${C.rsi} with a close above the prior day's high (RSI now ${r.toFixed(1)}; ${Math.round(-d * 100)}% under the 200-day EMA)` });
    }
    else if (d !== null && d <= -C.below200) next.push({ to: C.size, when: `RSI first falls to ${C.rsi} or lower, then crosses back above it with a close above the prior day's high (RSI now ${r === null ? '—' : r.toFixed(1)}; ${Math.round(-d * 100)}% under the 200-day EMA)` });
    else if (d !== null) next.push({ to: C.size, when: `the coin falls at least ${Math.round(C.below200 * 100)}% under its 200-day EMA (≈ ${round(e * (1 - C.below200))}; now ${d >= 0 ? '+' : ''}${Math.round(d * 100)}%), then RSI crosses back above ${C.rsi}` });
    // the second way in: a flush-reversal day (isFlush) — tomorrow's low needed for it is known today
    if (capOn && C.flush && d !== null && d <= -C.below200) {
      const level = S.c[i] * (1 - C.flush.drop);
      next.push({ to: C.size, when: `the next day trades down to ${round(level)} or lower (${Math.round(C.flush.drop * 100)}% under this close) and still closes in the ${C.flush.close === 0.5 ? 'upper half' : `top ${Math.round((1 - C.flush.close) * 100)}%`} of its range`, level });
    }
  }
  return {
    exposure: p.x, mode: p.mode, action: actionOf(prev.x, p.x), changedToday: Math.abs(prev.x - p.x) > 1e-9, exit: p.exit || null,
    since: k, sinceDays: i - k, sincePrice: S.c[k], cap: p.cap || null, gate, trend,
    rsi: r, vs200: d, next,
  };
}
const round = x => (x >= 1000 ? Math.round(x).toLocaleString('en-US') : x >= 1 ? +x.toFixed(2) : +x.toPrecision(3));
// for "close above X": never print a number a hair below the real level
const roundUp = x => (x >= 1000 ? Math.ceil(x).toLocaleString('en-US') : x >= 1 ? Math.ceil(x * 100) / 100 : +x.toPrecision(4));
