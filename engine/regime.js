// PrecisionTimer engine — the market layer (the piece v9/v10 never had).
//
// Three yes/no facts read at the daily close:
//   1. BTC closed above its 200-day EMA
//   2. BTC is higher than 30 days ago
//   3. at least half of the universe closed above its own 50-day EMA  (breadth)
// trend = how many are true (0..3). The gate itself is path-dependent (hysteresis: ON at gateOnAt,
// OFF at gateOffAt, unchanged in between), so it is computed over a run of days by engine/signal.js
// gatePath(); a single snapshot only knows the trend. The gate is an EXPOSURE rule (when adding risk has paid historically), not a price forecast —
// model/model.js carries what actually followed each state, and the board prints that next to it.

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// btc: featuresAt(BTC series, i) plus chg30; feats: universe features on the same day.
// missing (live only): how many candidate coins could not be loaded for this close. A fact that could not be measured
// is UNKNOWN, not false:
//   • BTC's two facts are unknown when BTC's own indicators are not there — and the 200-day one also when BTC's
//     history is shorter than regime.minBars200 — too short for a 200-day EMA that no longer depends on where it started (series.js);
//   • the breadth fact is unknown when fewer than regime.minBreadthMembers coins were measured, or when the coins that
//     could not be loaded could have put the share on the other side of the threshold (every one of them counted as
//     above, then every one as below).
// `decisive` says whether the unknown facts could change what the gate does with this reading (ON at gateOnAt or more,
// OFF at gateOffAt or fewer). A reading that is not decisive is handed to the gate as unknown: the gate holds and the
// run of ON closes is broken (engine/signal.js stepGate) — silence is never read as OFF.
export function marketState(btc, feats, R, { missing = 0 } = {}) {
  const n = feats.length, above = feats.filter(f => f.above50).length;
  const breadth50 = n ? above / n : null;
  const breadth200 = n ? feats.filter(f => f.above200).length / n : null;
  const rsis = feats.map(f => f.rsi).filter(x => x !== null);
  const medianRsi = median(rsis);
  const c = {
    btcAbove200: !!btc && btc.above200 === true,
    btc30dUp: !!btc && btc.chg30 !== null && btc.chg30 > 0,
    breadthOk: breadth50 !== null && breadth50 >= R.breadthThreshold,
  };
  const all = n + Math.max(0, missing), lo = all ? above / all : null, hi = all ? (above + Math.max(0, missing)) / all : null;
  const known = {
    btcAbove200: !!btc && btc.above200 !== null && btc.above200 !== undefined && (btc.bars ?? Infinity) >= (R.minBars200 ?? 0),   // too short a history for a 200-day EMA = unknown (series.js)
    btc30dUp: !!btc && btc.chg30 !== null && btc.chg30 !== undefined,
    breadthOk: n >= (R.minBreadthMembers ?? 20) && (lo >= R.breadthThreshold) === (hi >= R.breadthThreshold),
  };
  const trend = (c.btcAbove200 ? 1 : 0) + (c.btc30dUp ? 1 : 0) + (c.breadthOk ? 1 : 0);
  const sure = Object.keys(c).filter(k => known[k] && c[k]).length, open = Object.keys(c).filter(k => !known[k]).length;
  const decisive = open === 0 || sure >= R.gateOnAt || sure + open <= R.gateOffAt || (sure > R.gateOffAt && sure + open < R.gateOnAt);
  return {
    trend, gate: null,             // filled in by the caller from gatePath()
    components: c, known, decisive, missing: Math.max(0, missing), breadth50, breadth200, medianRsi,
    washout: medianRsi !== null && medianRsi < R.washoutMedianRsi,   // whole market oversold at once
    btcVs200: btc ? btc.v200 : null, btc30d: btc ? btc.chg30 : null, members: n,
  };
}
