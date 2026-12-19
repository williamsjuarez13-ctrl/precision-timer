// PrecisionTimer engine — the three things a comparison is allowed to conclude.
//
// A candidate (a rule change, a new signal, the signal itself against buy-and-hold) is compared with its baseline on
// per-period differences, candidate − baseline, measured the way its registration said (docs/research/PROTOCOL.md):
//
//   'insufficient evidence'   fewer separate periods than the registration required. Nothing else is said — not even
//                             which way the average points.
//   'no supported edge'       enough periods, and the 95% interval for the average difference includes zero or lies
//                             below it. The default outcome: an edge has to be shown, not assumed.
//   'supported'               enough periods and the whole interval above zero — in the registered evaluation
//                             period, on the registered measure, after the registered costs.
//
// The interval resamples whole blocks of consecutive periods (block), because neighbouring periods are not
// independent. Deterministic: the same differences always give the same verdict.
export const VERDICTS = ['insufficient evidence', 'no supported edge', 'supported'];
export function verdict(diffs, { minPeriods, block = 1, reps = 1000, seed = 20261219 } = {}) {
  if (!(minPeriods > 0)) throw new Error('verdict: minPeriods must be registered before the comparison is run');
  const d = diffs.filter(x => x !== null && x !== undefined && !Number.isNaN(x)), n = d.length, mean = n ? d.reduce((a, b) => a + b, 0) / n : null;
  if (n < minPeriods) return { verdict: 'insufficient evidence', periods: n, minPeriods, mean: null, ci95: [null, null] };
  let s = seed >>> 0; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }, b = Math.max(1, Math.min(block, n)), nb = Math.ceil(n / b), means = [];
  for (let r = 0; r < reps; r++) { let sum = 0, c = 0; for (let k = 0; k < nb; k++) { const a = Math.floor(rnd() * (n - b + 1)); for (let j = a; j < a + b; j++) { sum += d[j]; c++; } } means.push(sum / c); }
  means.sort((x, y) => x - y); const ci95 = [means[Math.floor(reps * 0.025)], means[Math.floor(reps * 0.975)]];
  return { verdict: ci95[0] > 0 ? 'supported' : 'no supported edge', periods: n, minPeriods, mean, ci95 };
}
// The paper account's own question — is following the issued signal better than holding the coin? — asked in the same
// terms: differences of 30-day returns between two accounts marked on the same closes. Registered here, once:
// at least 12 separate 30-day periods (a year of closes) before anything but "insufficient evidence" is said.
export const PAPER_REGISTRATION = { periodDays: 30, minPeriods: 12, block: 2 };
export function paperVerdict(marksA, marksB, R = PAPER_REGISTRATION) {
  const eq = new Map(marksB.map(m => [m.day, m.equity])), rows = marksA.filter(m => eq.has(m.day)).map(m => [m.equity, eq.get(m.day)]), diffs = [];
  for (let i = R.periodDays; i < rows.length; i += R.periodDays) diffs.push((rows[i][0] / rows[i - R.periodDays][0] - 1) - (rows[i][1] / rows[i - R.periodDays][1] - 1));
  return { ...verdict(diffs, { minPeriods: R.minPeriods, block: R.block }), periodDays: R.periodDays };
}
