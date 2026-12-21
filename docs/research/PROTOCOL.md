# Research protocol — how a change to the rules earns its place

Adopted with the audit of 19 December 2026. Until that audit's repairs are live (issued state, delivery, purged
validation, the paper account), **no new indicator or rule is tested or added**. After that, every candidate goes through
the same five steps, and the fifth is allowed to say no.

## 1. Register before testing

A candidate is written down — in the table at the bottom of this file, in its own commit — **before** any result for it is
computed. A registration states:

| Field | What must be written |
|---|---|
| Change | The rule, exactly: the code path and the configuration that switch it on. One change per registration. |
| Baseline | What it is compared with — normally the shipped rules at a named engine version, on the same closes. |
| Measure | One number decides (e.g. 30-day return of the paper account, candidate minus baseline). Others may be reported; they do not decide. |
| Costs | Fee, slippage, fill rule and latency. Default: the paper account's (`pt.config.js → paper`): fills at the first price observed after notice, 0.10% + 0.05% per trade, HALF = fixed units. |
| Evaluation period | The stretch of history that decides, and how it is kept apart from the stretch the idea came from. If the idea came from looking at a period, that period cannot be its test. |
| Sample | The minimum number of **separate** periods (non-overlapping, at the measure's horizon) and of trades. |
| Rejection criterion | Stated in advance: what result means the change is not made. Default: `engine/verdict.js` returns anything but `supported`. |
| Forward check | How the live record will confirm or contradict it after adoption, and what triggers its removal. |

## 2. Fit nothing on the test

The calibration's rules apply to research too (`scripts/calibrate.js`, section 6): thresholds and choices are fitted on the
training stretch, compared on the validation stretch, and scored once on the test stretch, with samples whose outcome
window crosses a boundary dropped from the earlier side. A second look at the test stretch with a modified candidate is a
new registration, and the first result stays on record.

## 3. Three possible answers

`engine/verdict.js` turns per-period differences (candidate − baseline) into one of:

- **insufficient evidence** — fewer separate periods than registered. Nothing else is reported as a finding, not even the
  sign of the average.
- **no supported edge** — enough periods, and the 95% interval (block bootstrap over consecutive periods) includes zero or
  lies below it. This is the default outcome. A big average carried by one period lands here.
- **supported** — the whole interval above zero, on the registered measure, after the registered costs, in the registered
  period.

## 4. Adopt as a version

A supported change ships as a new engine version with its own rules hash. The issued book carries every open position
across the change (`engine/issued.js`); the ledger records the migration; forward results are kept apart by version
(`scorecard.byVersion`). Nothing published before the change is re-worded by it.

## 5. Watch it, and remove it by rule

The registration's forward check runs on the paper account. A change that meets its own removal trigger is removed as a
version change, the same way it came in.

---

## Register

| # | Registered | Candidate | Baseline | Measure | Evaluation period | Minimum sample | Rejection | Status |
|---|---|---|---|---|---|---|---|---|
| R-001 | 2026-12-19 | **Retire the flush-day entry** of the capitulation tranche (`signal.capitulation.flush` removed; the RSI-turn entry stays). | Engine 16.0.0 rules, same closes, BTC and ETH. | Paper-account 30-day return, candidate − baseline, per coin; decision on ETH (BTC has had no flush day). | 2020-05-31 → 2023-12-31 to state the expectation; 2024-01-01 → the registration date as the test. The idea came from the 3–4 Dec 2026 loss, so the days from 2026-12-01 on are excluded from the test and reported separately. | 12 separate 30-day periods containing at least 6 flush entries in the test stretch. | Keep the flush entry unless `verdict` is `supported` for removing it. If the test stretch holds fewer than 6 flush entries: `insufficient evidence`, and the flush entry is then judged on the forward check alone. | Registered. **Not tested.** |
| R-002 | 2026-12-19 | **Complete the half tranche to full size** when the coin closes above its own 20-day EMA while the tranche is open and the gate is still OFF. | Engine 16.0.0 rules, same closes. | Paper-account 30-day return, candidate − baseline, pooled over the twelve largest coins by 2023 volume (fixed list, written into the test before it runs). | 2020-05-31 → 2023-12-31 to state the expectation; 2024-01-01 → 2026-11-30 as the test. | 12 separate 30-day periods and 20 completed adds in the test stretch. | Not adopted unless `supported` on the pooled measure **and** not `supported`-negative on BTC or ETH alone. | Registered. **Not tested.** |

### Exploratory work that does not count

On the morning of 19 December 2026, before this protocol existed, several variants were run against the whole history
2018 → 18 Dec 2026 with the test period in view and no registration: averaging down, retest-only entries, split entries, a
day-low stop, regime-conditional forecast tables, the flush entry on and off, and the add above the 20-day EMA. None of it
is evidence under this protocol. For the record, what it showed: every entry variant except the last was worse than the
shipped rule; regime-conditional tables scored worse out of sample (pinball 3.2439 vs 3.2128 at 7 days, 6.8695 vs 6.7407
at 30); the flush entry's average result on ETH came from one trade (14 trades, mean +4.9%, −0.1% without the best one);
the add above the 20-day EMA helped ETH and was a coin flip across twelve coins (better in 14 of 36 coin-periods, worse
in 15). Verdict as it would be stated here: **no supported edge** for any of them. R-001 and R-002 are registered above so
that the two questions worth asking are asked properly, once.
