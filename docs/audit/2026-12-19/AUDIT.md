# PrecisionTimer — audit and repair, 19 December 2026

**Status: built and tested on a branch. Nothing is deployed. No trade was placed, nothing was signed, no private
monitoring was switched on, and no message was sent to anyone.**

| | |
|---|---|
| Reviewed source | `75d77f9a415da57370901094a57ecfe315bbc462` (main, merged 4 Dec 2026). No later commit existed on main. |
| Frozen public record | `pt-data` at `375ce069ca7e52affab2486736197613ab336e6c` (scan of 2026-12-19 19:39:23 UTC, through the 18 Dec close) — copied to `frozen/` with sizes and SHA-256 in `MANIFEST.json`; all seven hashes re-verified at the end of the audit. |
| Result | Branch `audit-2026-12-19`, 12 commits on top of the reviewed source. Engine version **16.0.0** (14.1 and 15 were never published; their numbers are not reused). |
| Tests | `npm test` → **90 tests, 90 pass, 0 fail** (the reviewed source: 35 of 35). |
| Rules that decide what to hold | **Unchanged.** Same gate, same rank, same half-size tranche with both entries, same stop and exits. One boundary was corrected (time limit: sold at the 90th close after entry, not the 91st); no published signal was affected. |

Every finding in the brief was reverified against the code and the public record. **All of them were confirmed; none had
already been fixed.** The work also turned up four things the brief did not have (section 3).

---

## 1. How to review

```
git clone https://github.com/williamsjuarez13-ctrl/precision-timer && cd precision-timer
git fetch /path/to/precision-timer-audit-2026-12-19.bundle audit-2026-12-19:audit-2026-12-19
git log --oneline 75d77f9..audit-2026-12-19        # 12 commits
git diff 75d77f9 audit-2026-12-19 --stat
git checkout audit-2026-12-19 && npm test           # Node 22; about 30 seconds; expect 90 pass
```

The numbered `.patch` files are the same commits for reading; `model/model.js` (one generated 165 KB line) is left out
of the patch text and shipped as a file — regenerate it with `PT_UNTIL=2026-12-18 npm run calibrate -- --offline` and
compare `model.provenance.modelHash`. The bundle is the exact branch.

| Commit | Stage | What it is |
|---|---|---|
| `4e5bae6`, `4b0c00d` | Guard | Position guard: engine and tests; page and two-market config |
| `b7bd42c` | 0 | Frozen public records, hashes, candle fixtures |
| `56a24fb` | 1 | Issued book: published state is authoritative |
| `8f35fbe` | 2 | Delivery outbox |
| `5051757`, `5f6d36a` | 3 | Purged validation and provenance; model re-measured from that commit |
| `09bcf81` | 4 | Paper account |
| `88f7214`, `f5409c2` | 5 | Probability reporting, depth rule; model re-measured from that commit |
| `5ffbb04` | — | Verdicts and the research protocol |
| last | — | This report, README, evidence, both rank extremes on the page |

---

## 2. Findings in the brief, reverified

"Confirmed" means reproduced from the code at `75d77f9` and, where it concerns the record, from the frozen files.

| # | Finding | Verdict | How it was checked | Repaired in |
|---|---|---|---|---|
| 0a | Scorecard values (gate 39 days / 0 ON; signal BTC −4.66% vs hold −22.96%, ETH +0.33% vs −7.99% over 20 days; rank top +1.239, bottom +1.146, spread +0.093 on 33 days; ranges 72.1% of 495 at 7 days, 53.3% of 150 at 30) | Confirmed | Recomputed from the frozen ledger; pinned in `test/ledger-scan.test.js` | — |
| 0b | The page omits `card.signal`; the rank tile shows the top only | Confirmed | `index.html` | 4, last |
| 1 | 3 Dec: ETH 0% STAY OUT → 4 Dec: ETH 0% **SELL** | Confirmed, and a SELL alert was issued (2026-12-05 04:10:56 UTC) | Ledger and alerts; mechanism reproduced on real candles: v13 buys nothing on 3 Dec, v14's replay dates a flush-day buy onto 3 Dec ($1,614.46, stop $1,480) and stops it out on 4 Dec | 1 |
| 2a | The candidate set is today's 24-hour volume ranking; the same close can be rebuilt differently | Confirmed on the data branch itself: the 18 Dec close had 55 members / breadth 0.145 in commit `5b0f30f` (15:44:59 UTC) and 56 / 0.161 in `375ce06` (19:39:23 UTC); PORTAL added | `evidence/scan-cadence.json` | 1 |
| 2b | Unknown market state treated as OFF; "three closes in a row" satisfied across gaps | Confirmed | `walk()` kept the ON count across null readings; `marketState` returned `false` for facts it could not measure; the board skipped sparse days | 1 |
| 3 | Alert ids filed as sent before delivery; failures swallowed; no delivery record | Confirmed. 0 of 39 published alerts carry a delivery field. The 9 Dec BUY was recorded 6 h 42 min after its close; the 4 Dec SELL 4 h 11 min | `scan.js`; frozen `alerts.json`; `test/outbox.test.js` first test | 2 |
| 4 | No version on ledger lines; `generatedAt` is the simulation cut-off, not the build time | Confirmed | `ledger.js`, `calibrate.js` | 3 |
| 5a | Training outcomes run into the test period | Confirmed **and measured**: on two candle sets identical before the split and different after it, the original code's "before the split" statistics changed (30-day rank fifths vs the market `[−1.18, 1.42, 0.33, −0.93, 0.36]` → `[−1.18, 1.58, 0.45, −1.21, 0.35]`; BTC's "before the split" return −6.2% → −4.8%, ETH's 127.0% → 130.4%). Synthetic candles: the size of the effect on the real model was not measured, only that the leak exists | Section 5, run B | 3 |
| 5b | Pooled-vs-bucketed chosen on the test | Confirmed, and it mattered: the test preferred bucketed (9.9534 vs 10.0943); a separate validation year prefers pooled (8.2703 vs 8.4170) | Both procedures run on the same data | 3 |
| 5c | Winsorisation limits from the whole history | Confirmed | `calibrate.js` | 3 |
| 6a | Signal "results" are close-to-close arithmetic without costs or latency | Confirmed | `ledger.js`, `calibrate.js` | 4 |
| 6b | Time limit: exit at the 91st close while the briefing shows zero at the 90th | Confirmed | Old and new engine compared on 223,776 real bars: the only differences are the eight time-limit exits, each one close earlier | 1 |
| 7a | Plan odds are conditional on starting at the entry; any entry is accepted as filled | Confirmed | `forecast.js`, page | 5 |
| 7b | `openR = meanZ / stopZ` | Confirmed | Hand-calculated case in `test/forecast.test.js`: 0.47R by the old formula against 0.57R arithmetic | 5 |
| 7c | Plan tables optimistic out of sample | Confirmed: target-first predicted 20.3%, realised 16.3%; stop-first 43.1% vs 50.2%; expectancy predicted +0.04R, realised −0.12R (97,815 plans, 2024 on, before costs) | Re-measured | 5 |
| 7d | Parity is only tested on one synthetic date | Confirmed, and real data fails it — see 3.3 | `test/depth.test.js` | 5 |
| G1 | Unmapped tokens treated as flat; no-crossing shown as safe | Confirmed | `aave4.js`, page | Guard |
| G2 | No block time, chain id or hash check; endpoints mixed across batches; the no-debt branch returns before the staleness warning | Confirmed | `aave4.js`, page | Guard |
| G3 | Debt held fixed in USD under stress | Confirmed (10 ETH against 5 ETH borrowed at 80%: 1.6 must stay 1.6; the old sum gave 1.28) | `test/position.test.js` | Guard |
| G4 | The page shows the repayment line for both operations | Confirmed (the engine computed both) | Fixture: repay $2,066.67 → ETH $1,220.29; sell $4,428.57 → $1,199.71 | Guard |
| G5 | Only the wallet's stored collateral settings are read | Confirmed | `aave4.js` | Guard |
| G6 | Refreshes only while the page is visible; not said | Confirmed | page | Guard |

---

## 3. Found during the work, not in the brief

**3.1 The "hourly" scan runs about 2.5 times a day.** From the commit times of the data branch (one commit per scan),
28 Nov – 19 Dec 2026: 55 scans in 21.8 days against a schedule of 24 a day. Gap between scans: median 8.1 hours, 90th
percentile 17.0, longest 25.1. The first scan after a daily close came a **median 4.71 hours** later; within the hour on
1 of 22 closes; more than 6 hours later on 8; 16.6 hours at worst (the 14 Dec close). This is GitHub's scheduler, not the
code, and it is why the 9 Dec BUY arrived 6 h 42 min late. **Not fixed** — see section 8, item 1. (`evidence/scan-cadence.json`)

**3.2 Adopting an open position could have sold it.** Rehearsing the migration on the frozen record with the ledger cut
at 16 Dec and no board file, my first version adopted BTC and ETH at 50% with no tranche details and, one close later,
worded BTC **SELL** and bought ETH a second time. Two repairs, both now tested: the book is adopted *at* the newest
published close and dates the tranche from the ledger's own BUY day (entry = the published close, stop recomputed from
that day's candles); and a part-size position with no entry or stop on record is carried, loudly, never stepped as if
flat. This is the same class of error as 3–4 Dec, caught before it could be published.

**3.3 The 200-day EMA depends on how many candles were fetched.** Its first value never fully decays. On the 18 Dec
close, from 500 candles (the proxy's cap) it was 0.137% (BTC) and 0.31% (ETH) away from the 1,000-candle value, and
yes/no facts about it — above it? at least 15% under it? — came out differently on 6 (BTC) and 11 (ETH) of the last 219
closes; e.g. ETH on 25–26 Oct 2026 was above its 200-day EMA on 1,000 candles and below it on 500. A provable error band
was tried and rejected: on 264 long histories (2,120 checks per depth) a band built from the first 200 closes missed
the true value 7.5% of the time at 420 candles and 4.3% at 500; widened until it almost never missed (0.05–0.09%) it was
±8.1% and ±4.3% wide — useless next to a 15% threshold. What was built instead: below a configured depth (`minBars200: 800`) such facts are **unknown** — BTC's
gate fact, the tranche's entry and its target exit — and the proxy now serves 1,000 candles.

**3.4 Honest selection changes the shipped tables.** With the kind of table chosen on a validation year instead of the
test, pooled wins and ships; bucketed had shipped. The two periods disagree by under 2% in opposite directions: neither
kind has a supported edge, and the simpler one is kept.

---

## 4. Change map

| Area | Files | What changed |
|---|---|---|
| **Guard** | `engine/aave4.js`, `engine/position.js`, `index.html`, `pt.config.js` | One read = one endpoint, one chain id, one block whose hash is re-checked. Tokens are market / stable / **unsupported**. Collateral and debt are repriced together: the boundary is the multiplier k where HF(k) = 1, for any mix (it can be upward, or already crossed). `assess()` fails closed — stale read, stale block, no block time, wrong chain, HF mismatch, oracle deviation, stale or unverifiable oracle — before any conclusion, including "no debt". The page shows "Deterministic boundary" apart from "Historical touch", each operation's own boundary, stored vs latest collateral settings, and that it is not an alarm. A second market (Ethereum) was added to the config. |
| **1 Issued state** | `engine/issued.js` (new), `engine/signal.js`, `engine/regime.js`, `engine/board.js`, `engine/live.js`, `scripts/scan.js`, `api/board.js`, `index.html` | `stepGate` / `stepCoin`: one transition per close, shared by replay and live. `issued.json`: last close decided, gate and run of ON closes, each coin's target and tranche, the candidate set, universe hash and input hash of the decision. Missed closes are issued late, in order, flagged. Later candle changes are `correction` events; the decision stands. Deploying new rules is a `migration` event that adopts the published record. A replay is kept beside the record, labelled, with any divergence printed. Unknown is unknown. |
| **2 Delivery** | `engine/outbox.js` (new), `scripts/deliver.js` (new), `scripts/scan.js`, `.github/workflows/pt-scan.yml`, `index.html` | Outbox with stable ids; states queued → sending → delivered / uncertain / failed / page-only; bounded retries with back-off; expiry; multi-part resume; health figure. Files replaced atomically, outbox first. Workflow: scan → publish → deliver → publish. Four times per alert: close, decided, published, delivered. |
| **3 Validation** | `scripts/calibrate.js`, `scripts/provenance.js` (new), `engine/ledger.js`, `pt.config.js`, `model/` | Purged train / validation / test; train-side thresholds; selection on validation; one test. Report: nominal vs observed, block-bootstrap intervals, width, downside misses, counts. `model.provenance`: build time apart from data time; engine commit; rules, input, universe and model hashes. Ledger lines tagged `engine|rules|model`; `scorecard.byVersion`; untagged history is "unknown". |
| **4 Policy** | `engine/paper.js` (new), `scripts/scan.js`, `pt.config.js`, `index.html` | Four accounts per coin over one window — issued signal, gate alone, buy-and-hold, cash. Orders fill at the first price a scan observes at least 300 s after the alert was delivered; 0.10% fee and 0.05% slippage per trade; **HALF = fixed units**; marks at daily closes; drawdown on marks. The old figure stays, labelled "replay arithmetic". |
| **5 Probabilities** | `engine/forecast.js`, `engine/ledger.js`, `engine/series.js`, `engine/data.js`, `api/klines.js`, `scripts/calibrate.js`, `index.html`, `model/` | Plan odds: entry-fill probability apart from post-entry odds; expectancy as four arithmetic terms (target, stop, time limit, costs) that add up; the out-of-sample record printed with every answer. Live ranges: coverage at every quantile line, width, downside misses, forecasts / days / coins / separate periods, interval, "insufficient evidence" under 10 separate periods. Depth rule (3.3). |
| **Verdicts** | `engine/verdict.js` (new), `docs/research/PROTOCOL.md` (new) | A comparison ends as *insufficient evidence*, *no supported edge* or *supported*, from a registered minimum sample. Registration template; two candidates registered, untested. |

Preserved as they were: closed-candle indicators, frozen forecast levels, stop-first handling of ambiguous daily bars,
block-height pinning, the 0.2% health-factor reconciliation, block-bootstrap intervals for rank statistics, and the
disclosures about hindsight and thin evidence (several were sharpened; none was removed).

---

## 5. Tests — implemented, executed, blocked

### A. In the suite — implemented and executed: 90 of 90 pass

`npm test` (`node --test "test/*.test.js"`, Node 22.23, 26 s):

| File | Tests | Covers |
|---|---|---|
| `position.test.js` | 13 / 13 | Guard: one endpoint / chain / unchanged block; unknown token and stablecoin-only collateral are gaps; volatile debt (1.6 stays 1.6; mixed debt; a short position's boundary is upward); repay vs sell on the mixed fixture ($1,220.29 vs $1,199.71); latest collateral settings; stale block, stale read, wrong chain, changed hash, oracle deviation and age — including the debt-free snapshot |
| `issued.test.js` | 15 / 15 | 3–4 Dec reproduced on real candles and the frozen ledger (the book says STAY OUT; the divergence is reported); deployment during an open tranche (from the board, from the ledger alone, with a disagreeing replay, with nothing published); tranche dated from the ledger; an unrecoverable tranche is carried, never sold; adoption at the newest published close; closes in order, once; missed closes issued late; a missing candle carries the target; consecutive-close confirmation; unknown facts; frozen universe under a reversed volume ranking (board, book and ledger byte-identical); corrected candle → one correction event, decision stands; restart; provisional closes on the on-demand board; the time-limit boundary |
| `outbox.test.js` | 13 / 13 | The published record's lack of delivery state; failure then success on a rescan of the same close; back-off; interruption before sending; interruption after provider acceptance but before it was recorded; timeout with unknown acceptance; dedupe after acknowledgement and of pre-outbox ids; bounded retries, expiry, health; no channel; multi-part resume; the four times; Telegram response classification; pre-outbox alerts left untouched |
| `calibrate.test.js` | 2 / 2 | Every price from the split on is changed; nothing measured or fitted before the split may move (counts, winsorisation limits, volatility cut-points, validation scores, the choice, rank and gate-curve "before" columns); the shipped model's hashes verify |
| `paper.test.js` | 6 / 6 | HALF = fixed units to the cent; no fill before notice, never twice; a superseded order was never held; to 100% and partial cuts; the rebalancing definition costs 21 trades against 1; four strategies on the published ETH record; the scan's fills come after delivery and a restart repeats nothing |
| `forecast.test.js` | 9 / 9 | Plan expectancy adds up from arithmetic terms and costs; pending entry apart from post-entry odds; the model reports its own optimism; live coverage on the published record (495 forecasts = 4 periods; interval 51–94%; "insufficient"); a perfectly calibrated record reports exactly that |
| `depth.test.js` | 4 / 4 | On 1,000 real candles of BTC and ETH: the EMA gap at 500 vs 1,000; closes where depth flipped a fact now give "unknown"; the tranche on a shallow history; 1,000 vs 900 candles give identical decisions on each of the last 180 closes |
| `ledger-scan.test.js` | 6 / 6 | Existing scan tests, plus the per-version split and the published ledger reproducing the pooled scorecard |
| `verdict.test.js` | 4 / 4 | Too few periods says nothing; noise, a loss and a one-period windfall are "no supported edge"; a real edge is "supported"; deterministic |
| `engine.test.js`, `signal.test.js` | 7 / 7, 11 / 11 | Existing: no look-ahead, synthetic parity, signal rules |

### B. Executed outside the suite (results recorded here; inputs are not all in the repository)

| Run | Input | Outcome |
|---|---|---|
| **Old vs new engine** | `exposurePath` at `75d77f9` against the audited one, real daily history of 10 coins, four gate patterns, with and without the flush entry — 223,776 bar comparisons | With the depth rule off: 16 differences = the 8 time-limit exits, each one close earlier (two bars each). With it on (shipped), BTC and ETH from 2018, 12,840 closes: 509 differences in the stretch before each series is 800 candles deep; after it, 5 — two time-limit exits (two bars each) and one exit label on a bar where both engines are flat. |
| **Leak demonstration** | The original calibration on two synthetic candle sets identical before the split | "Before the split" figures changed (finding 5a). The audited calibration passes the same test in the suite. |
| **Calibration, before and after** | 691 series, daily candles through the 18 Dec 2026 close (`PT_UNTIL=2026-12-18`), 11.7 s | Section 6. |
| **Migration rehearsal 1** | Frozen public record + real candles; first run of engine 16, and a second run an hour later | One `migration` line appended; published ledger bytes intact; book adopted at 18 Dec: BTC and ETH HOLD HALF since 9 Dec, stops $40,832.9 / $1,243.2; no divergence; no alert; second run adds nothing and uses the frozen candidate set. |
| **Migration rehearsal 2** | Same, ledger cut at 16 Dec, no board file, scan at 19 Dec 00:10 UTC | Book adopted at 16 Dec with tranches dated from the ledger; 17 Dec issued late (flagged), 18 Dec on time; both HOLD HALF; no alert. (The run that exposed 3.2.) |
| **Live dry run** | Engine 16 once against a private copy of the *current* public record (`pt-data` `4564f8f`, through the 19 Dec close) with live market data, 2026-12-20 05:29 UTC, 5.4 s | Adopted at 19 Dec; one `migration` line; ledger intact; BTC and ETH HOLD HALF; 58 members, breadth 17.2%, trend 0/3, gate OFF, every fact known, 999 candles of BTC and ETH; no alert; nothing published. (`evidence/live-dry-run-2026-12-20.json`) |
| **End to end** | Empty data folder, 58 scans (00:10 and 01:10 UTC daily) over real candles, 20 Nov → 18 Dec, simulated provider | 1,313 ledger lines, all tagged, no duplicate ids; 4 alerts decided, 4 delivered; fills at the scan after delivery (70 minutes after the close). This is a **replay under engine 16's rules**, not the published record: it issues the 3 Dec flush buy (paper fill $1,615.27, sold at $1,413.72 after the 4 Dec stop). |
| **Published record as a paper account** | Frozen ledger and alerts, hourly candles for fills | Section 6. (`evidence/policy-paper-2026-11-28_2026-12-18.json`) |
| **Guard, live** | Both markets, public RPC, read-only, twice (19 Dec 20:5x UTC and 20 Dec 05:30 UTC) | `assess` ok on both; rebuilt health factor within 0.00000001% of the market's; block ages 4 s and 10 s on the second read; oracle within 0.25% of the exchange; stored and latest collateral settings identical. |
| **Page, headless browser** | Local data folders | Issued state; replay-only state ("Replay, not an issued signal", "delivery not recorded"); failing delivery; guard fresh → stale after failed reads ("stale — nothing is concluded"); scorecard and plan calculator. 0 console errors with data present. |

### C. Blocked or not executed

| What | Why | Risk it leaves |
|---|---|---|
| Real Telegram delivery, including its real time-outs and 5xx | No credentials here, and sending was out of scope | The classification of provider answers is tested against simulated responses only |
| The GitHub Actions workflow on GitHub | Not deployed. The YAML parses; the four steps were not run there | Step ordering, `$GITHUB_ENV` hand-off, exit code 3 from `deliver.js` |
| Vercel functions (`api/board.js` reading `issued.json` from raw.githubusercontent; `api/klines.js` at 1,000) | Not deployed | The overlay logic is unit-tested; the handler's network read is not |
| The first live close on engine 16 | Not deployed | Rehearsed three ways (B), not observed |
| A protocol-previewed withdrawal or repayment | Read-only by design | Collateral-sale figures are end-state arithmetic under the latest settings, not a simulated transaction |
| The guard on a real wallet holding an unsupported token | Fixtures only | — |
| The `pt-calibrate` workflow | Referred to by the README; not in the repository tree | Not reviewed |

---

## 6. Before and after

| | Before (`75d77f9` and the published record) | After (audit branch) |
|---|---|---|
| Tests | 35 | 90 |
| What "yesterday" is | A replay under today's rules. 3 Dec STAY OUT → 4 Dec SELL was published. | The issued book. The same two closes give STAY OUT; the replay's disagreement is printed. |
| The universe of a close | Rebuilt from the current volume ranking on every scan (55 → 56 members within one close) | Recorded once per close with hashes; rescans identical under a reversed ranking |
| Unknown market facts | Counted as false; gaps counted toward "three in a row" | Unknown; gate holds; run restarts |
| Alerts | Filed as sent before sending; 0 of 39 with a delivery state | On record first; every attempt recorded; five failure modes tested |
| Time from close to decision | Median 4.71 h, worst 16.6 h (22 closes) | **Unchanged** — the scheduler's; now measured, and stamped on every alert |
| Train / test | Outcomes crossed the split; table type picked on the test; thresholds from all history | Purged; picked on validation; test scored once |
| Forecast tables | Bucketed | Pooled (model `2e52e3e3…`, data through 2026-12-18) |
| 80% band on the test period | 80.7% (7 d), 80.5% (30 d) — for the kind chosen *on* that period | 79.3% (95% interval 76.7–81.9) and 79.7% (75.0–84.5), over 150 and 35 separate periods |
| Under the 5% line, test period | 4.5% / 5.9% | 4.9% (3.3–6.6) / 6.5% (3.7–9.7); ETH alone at 30 days: 12.4% |
| Live 7-day ranges | "72.1% of 495 forecasts" | 72.1%; 495 forecasts = 4 separate periods; interval 51–94%; **insufficient evidence** |
| Live 30-day ranges | "53.3% of 150" | 53.3%; not yet one separate period; no interval offered; **insufficient evidence** |
| The signal's result, 28 Nov – 18 Dec | Arithmetic: BTC −4.66%, ETH +0.33% (20 days, at the close, no costs) | Paper account, 21 closes, $10,000 each: **BTC −3.24%** (worst drop −4.98%), **ETH +0.87%** (−4.35%); gate alone 0%; hold −22.90% / −7.85%; cash 0%. One trade per coin, filled 7 h after the close at $48,864.57 and $1,488.47 (with the worst price of that hour instead: −3.28% and +0.74%). **Insufficient evidence.** |
| HALF | Undefined (implicitly: weight restored daily, free) | Fixed units, one purchase, never rebalanced |
| Plan expectancy | Log approximation, no costs, any entry treated as filled | Four arithmetic terms that add up; fill probability apart; record shown (+0.04R predicted, −0.12R realised) |
| Depth of history | A 500-candle path could give a different answer | Unknown below 800 candles; proxy serves 1,000 |
| Versions | None on ledger lines; one pooled forward record | `engine|rules|model` on every line; forward results split; model carries its hashes and build time |
| Guard | Flat-token and fixed-debt assumptions; stale data could read as safe | Section 4 |

The paper figures are better than the arithmetic ones only because price happened to be lower seven hours after the
9 Dec close. That is luck in one trade, not a property of late alerts.

---

## 7. Migration plan

Nothing below has been done. Each step is yours to take.

1. **Review** the patches; run `npm test`.
2. **Merge** `audit-2026-12-19` into main. Vercel redeploys the page and the two functions; the workflow file changes
   with the merge (pushing a workflow needs a token with the `workflow` scope).
3. **The first scan after the merge is the migration.** It finds no `issued.json`, adopts the book from the newest
   published signal entry and the last published board, and appends exactly one line of type `migration` to the ledger.
   Nothing published is rewritten. On the record as it stood on 20 Dec 05:29 UTC it adopts BTC and ETH HOLD HALF since
   9 Dec, stops $40,832.9 and $1,243.2, and decides no alert (live dry run, 5B).
4. **Check after that run:** the Action is green; the ledger's last line is `migration|<day>|16.0.0`; `issued.json`
   exists and its coins match the board; the page says "Issued record, adopted from the published record"; the Alerts
   chip reads "delivered", "page only" or says why not.
5. **What changes for a reader at that moment:** forecast ranges move slightly (pooled tables, data through 18 Dec);
   ledger lines carry a version tag from then on and the scorecard shows two groups ("version not recorded" and
   engine 16); paper accounts open at the first close issued by engine 16 and join the standing targets at their first
   fill; alerts go out after the data branch is pushed.
6. **The open tranches** are carried by the book across the change. The flush entry stays switched on: retiring it is a
   registered research question (R-001), not part of this migration.
7. **Rollback:** revert the merge. The data branch keeps the new files (v14 ignores them) and the appended lines (v14's
   scorecard ignores `migration` and `correction`, and reads the first four fields of the longer signal lines).
   One caveat: engine 16 does not add to `state.sent`, so a rolled-back v14 could repeat an alert that 16 had already
   sent for the same day.
8. **Needs a decision from you, separately:** deploy at all; whether to add a second trigger so scans follow the close
   (section 8, item 1); whether `binance.us` stays in the candle proxy's fallback list (item 5).

---

## 8. Unresolved limitations

1. **Decision latency is the scheduler's, and it is poor** (3.1). The outbox makes delivery dependable once an alert is
   decided; it cannot decide earlier than the scan runs. Options, none built: have a Vercel cron call GitHub's
   `workflow_dispatch` a few minutes after 00:00 UTC (needs a GitHub token stored in Vercel); move the daily decision
   into a Vercel cron with its own storage; or an external scheduler. Until then the page is the timely channel — it
   shows the new close within minutes, marked provisional — and alerts are late by hours.
2. **The first live close on engine 16 has not happened.** Three rehearsals are not a production run.
3. **Delivery is at-least-once.** Telegram offers no idempotency key; an unknown outcome is re-sent marked as a possible
   duplicate. `publishedAt` is the workflow's clock after `git push`, not a figure GitHub confirms; and if that push fails the
   alert is still sent — a late SELL is worse than an unpublished one — with no publication time on its record.
4. **The candidate set is frozen per close but still chosen by the 24-hour volume ranking at the first scan**, whenever
   that scan runs. A rule based on the closed candle's own volume would remove that dependence; it would change the
   universe, so it belongs in a registration, not here.
5. **`api/klines.js` can fall back to `binance.us`**, a different venue with different candles. A switch would show up
   as a logged correction, not be prevented. Not changed.
6. **Input hashes cover the last 365 candles per coin.** An older revision is not detected. Late-issued closes use the
   candles and universe available when they are issued, and say so.
7. **Shipped forecast tables are refitted on all data**, so their only out-of-sample test is the live ledger. The
   validation rests on one year (2023); pooled and bucketed differ by under 2% and the periods disagree.
8. **The rules themselves were chosen with the whole history in view** — rank, gate, events, the tranche. Their
   "since 2024" columns are supporting evidence, not a test. The flush entry rests on seven ETH trades.
9. **Downside is under-stated out of sample**: 30-day touch probabilities of 8%, 15% and 27% were realised 16%, 22% and
   33%. The page now says so beside the guard's figures. The tables were not re-fitted to correct it.
10. **Paper account:** fills at the last traded price a scan sees, at best hourly and in practice hours late; no order
    book; one account per coin, no portfolio; history before engine 16 exists only as the reconstruction in section 6.
11. **Plan odds:** a stop is assumed filled at the stop; the fill probability of a resting entry comes from the
    unconditional touch table; post-entry odds are not conditioned on the move that filled the order.
12. **Guard:** oracle feed timestamps are unavailable for "Capped …" price adapters (the exchange cross-check is used
    instead); one 26-hour staleness limit for every feed; it is a page, not an alarm; unmapped tokens (wstETH, weETH and
    others) show as unsupported; the Ethereum market panel goes beyond the brief.
13. **`minBars200: 800`** is a policy number read off measured residuals, not optimised.
14. **Not built:** the v15 extras (risk budget, trade check, journal) lost with an earlier workspace; any background
    monitor; any execution. No part of this system places trades, and none should.
15. **Housekeeping:** the stage 1 commit message says "16 tests" for `issued.test.js`; the file had 14 then and has
    15 now. Histories were not rewritten because the models record the commits they were built from.

---

## 9. Research from here

Nothing was added to the rules. `docs/research/PROTOCOL.md` holds the procedure — register the change, its baseline,
measure, costs, evaluation period, minimum sample and rejection criterion before computing anything — and two candidates,
registered and untested: retiring the flush-day entry (R-001) and completing the half tranche above the 20-day EMA
(R-002). The variants tried on the morning of 19 December, before the protocol existed, are recorded there as
exploratory, with the verdict they would get: **no supported edge**.
