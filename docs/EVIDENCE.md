# Why v11 looks like this — the evidence, as of the 9 Nov 2026 close

Everything here was computed, not recalled: the deployed dashboard was replayed hour by hour, every
signal was scored against what price did next, and each rule that survived was checked on a later
period. Reproduce any table with `npm run calibrate` (section 4) or the commands in
section 6.

## 1. What happened after the last analysis (28 Sep)

ETH coiled near $2,690 until 6 Oct, never closed above the $2,743 trigger, broke down 7–8 Oct
($2,574 → $2,475), lost $2,357 on 25 Oct and closed 9 Nov at $2,135. The 21 Sep high ($2,808) is the
top so far.

| 28 Sep close → 9 Nov close | |
|---|---|
| BTC | −9.7% (83,500 → 75,368) |
| ETH | −20.6% |
| LINK | −31.0% |
| AVAX | −18.5% |
| Average of the 84 coins in that day's universe | −24.9% (3 of 84 up) |

### The calls, scored

| Date | Call | Result |
|---|---|---|
| 24 Aug | week: chop | right |
| 24 Aug | month: bull bucket | right ($2,808 printed in September) |
| 24 Aug | quarter: 55–60% constructive | failing — ETH is under the level named as the falsifier |
| 25 Aug | September down, 55–60% | wrong |
| 30 Aug | a lower dip first, 60/40 | right (low $2,357) |
| 1 Sep | 65% resolves down | right |
| 1 Sep | 55% tests $2,150–2,205 before FOMC | wrong |
| 5 Sep | 60% upside over two weeks | right |
| 21 Sep | LINK trigger $13.69 | right for a week ($15.41), then −31% |
| 24 Sep | ETH $2,689 "highest-quality entry" | wrong (−21%) |
| 28 Sep | "~60% resolves upward… mid-trend digestion, not a top" | wrong |

Six of ten short-horizon calls were right — about what calls made at 55–65% confidence should
score, and not evidence of an edge. The two that decided capital (24 and 28 Sep) were wrong.
The plain Monte Carlo run in September (median outcome below 1×, roughly 60% chance of loss)
described the following two months better than any of the narratives.

## 2. What the deployed dashboard (v9.3) actually did

Method: the deployed `index.html` was run unmodified in a sandbox with a fake clock, fed real 1-hour
candles, once per hour from Aug 2023 to 10 Nov 2026 — 28,633 hours × 15 coins = 429,135 coin-hours.
"vs market" = minus the 15-coin average over the same hours. Baseline: +0.80% per 7 days.

**The regime / veto layer has never run in swing mode.** The page asks for 60 daily candles, drops
the forming one, then requires at least 60. Result over all 429,135 coin-hours: regime shown
"RANGE" 100% of the time, falling-knife guard fired 0 times, the ETF-outflow veto, crowded-long cap
and structure bonus never executed. Everything v8 was designed around was switched off by one number.

**The composite score does not predict.**

| | n (coin-hours) | next 7 days | vs market |
|---|---|---|---|
| Score 75+ ("high conviction") | 152,279 | +0.95% | −0.13% |
| Score crosses up into 75+ | 9,781 | +0.47% | −0.31% (95% CI −0.5 to −0.1) |
| Score below 30 | 45,746 | +1.97% | +0.27% |

**The expectancy panel would have misled.** Had a tab been open the whole time it would have logged
3,926 closed trades at −0.31R each. Auditing each against real highs and lows: 48% of the recorded
wins never happened — the zone moved under the price. The same entries with levels frozen at entry:
42% hit rate at a median 1.29:1, −0.07R per trade.

**How each improvement did**

| Version | Intended | Measured |
|---|---|---|
| v9.1 re-anchor | stop showing targets already passed | Worked: "all three targets below price" fell from 13.0% to 4.8% of coin-hours. Side effect: 23% of re-anchored hours used "price − 1.5 ATR", which moves with every tick, so the ladder followed price and printed "AT TP1 — SCALE OUT 50%" by construction (the 24 Aug screenshot). The page says some form of "scale out" 57% of all hours. |
| v9.2 turn detection | catch tops and bottoms | At the 21 Sep top it was right: score 5–17, "EXIT", extension +3.4 ATR. As a rule it is not: extension ≥ +3 ATR (scored −8) was followed by +2.85% per 7 days across 9,808 coin-hours — strength continued. Divergences, higher-low retest and the trend gate had no measurable effect. In the decline its bottom detectors (capitulation, higher-low retest, extension ≤ −3 ATR) fired 21 times on ETH and pushed the score up while price kept falling. |
| v9.3 liq shelves, ETH/BTC | context rows | Display-only, never scored, not evaluated here. |
| v10 scanner | catch breakouts across the top 100 | Never deployed — see section 3. |

**The decline, 7 Oct → 9 Nov (ETH −20.8%).** Score averaged 73; "BUY" or "STRONG BUY" 26% of all
hours; ten fresh buy banners, ETH lower a week later after eight of the nine that have matured. On
7 Oct at $2,579, under the stop, the banner read "STRONG BUY — 3 of 4 timeframes aligned", score 100.
On 9 Nov at $2,094: "STRONG BUY — 4 of 4", score 100.

**With the one-number fix (v9.4, `classic.html`)** the same replay shows, for the same decline:
"BEAR REGIME — no new longs" 65% of hours, "FALLING KNIFE" 8%, STRONG BUY 0%; 7 Oct score 38. That
is what v8 was meant to do. It does not make the score predictive (75+ → +0.03% vs market) and its
BEAR flag is on 59% of all hours — the classic page is now safe to look at, not something to trade from.

## 3. v10, audited before shipping

| Problem | Evidence |
|---|---|
| The deployment would have failed | `vercel.json` schedules an hourly cron; Vercel Hobby rejects anything more frequent than daily at deploy time (Vercel docs, "Hobby scheduling limits"). |
| Daily alerts could never fire | The de-dup test compares "now" with the candle's *open* time (24h earlier) against a 70-minute window. Only `?force=1` would ever send. |
| Its ranking pointed at the wrong coins | Ranking by 30-day return vs BTC: best-minus-worst fifth +0.04% per 7 days and −1.57% per 30 on 2024–26 data. On 28 Sep its top fifth went on to lose 30.3% against 24.9% for the market. |
| Events sent unfiltered | Ignition, all coins: beat the market 39% of the time. "Resurrection": −2.6% vs market over 7 days, −8.8% over 30. |
| Also | hand-typed coin list with delisted tickers, September's watch levels frozen in config, mixed UTC / UTC+8 candles on the fallback exchange, no heartbeat. |

## 4. What survived testing — and is in v11

Daily candles, 2020-09 → 2026-11, 208,429 coin-days; universe re-selected every day as the top 100
by 30-day median dollar volume, delisted coins included while they traded. "Since 2024" = from
2024-01-01 on. How much that proves differs by item, and it matters:

- **Ranges, touch and plan tables (c)** were fitted on the earlier data and scored on the later — a
  true out-of-sample test.
- **The rules (a), (b), (d)** — which rank factors, the three trend facts, the event definitions —
  were chosen with the whole history in view. On pre-2024 data alone, closeness to the high was
  significant and low volatility was borderline (+0.81% per 7 days, CI −0.1 to +1.6). So "since
  2024" for these means *it also held later*, which is supporting evidence, not proof.
- The only fully independent test is the live scorecard, starting now.

Full tables: `model/REPORT.md`.

**(a) Rank — which coins to prefer.** Closeness to the 250-day high plus low 30-day volatility.
Since 2024 the best fifth beat the market by +0.99% per 7 days and +4.15% per 30; the worst fifth
lagged by −0.78% and −2.36% (best minus worst +1.82% per 7 days, 95% CI +1.1 to +2.5). It is not
just low beta: after removing market exposure the best fifth still earned +0.79% per 7 days.
Frozen on 28 Sep, to 9 Nov: best fifth −18.6%, market −24.9%, worst fifth −30.6%. It tells you what
to prefer and what to avoid; it does not make a falling market rise.

**(b) Market trend and the exposure gate.** Three facts — BTC above its 200-day EMA, BTC up over
30 days, half the universe above its 50-day EMA. Holding only when at least two are true:

| | buy & hold | gated | worst drawdown |
|---|---|---|---|
| ETH, 2024 → Nov 2026 | −9% | +108% | −68% → −43% |
| BTC, same | +71% | +76% | −53% → −27% |
| ETH, full pipeline replayed daily from Jan 2025 with a model frozen at end-2024 | −36.5% | +37.9% | 44 switches |
| ETH, 1 Aug → 9 Nov 2026 | +15.7% | +6.0% | ON 19 Aug at $2,253, OFF 22 Oct at $2,389 |

It is late at both ends by design and flips about 26 times a year. It did not see the September top
— nothing tested did; all three facts were true on 21 Sep, 28 Sep and 7 Oct. What it does is keep
you out of the long grind: every one of ten trend rules tested was OFF on 25 Jan, 5 Feb, 20 Feb,
1 Jun and 10 Jun 2026, and the gate has been OFF since 22 Oct (ETH $2,389 → $2,135 since).

**(c) Calibrated ranges and touch probabilities.** For each coin, where the close has landed and how
far price has travelled on the way, in units of that coin's own volatility. Out of sample the 80%
range held 81% of the time at 7 days and 82% at 30 (ETH: 81% and 76%). In the 22-month replay with
a frozen model: 84% of 10,065 seven-day ranges and 82% of 9,720 thirty-day ranges.

**(d) Events, by rank tier.** The same breakout means different things in different coins:

| | n | vs market, 7 days | beat market | frozen plan (1.5 ATR stop, 3 ATR target, 14 days) |
|---|---|---|---|---|
| Any coin, any day | 208,429 | 0 | — | −0.03R (since 2024: −0.11R) |
| Ignition in a leader | 1,759 | +1.09% (CI +0.1 to +2.1) | 42% | +0.11R |
| Ignition in a laggard | 975 | −1.15% | 34% | +0.02R (since 2024: −0.14R) |
| Coil under the high, leader | 215 | +2.43% (CI +0.4 to +4.6) | 52% | +0.23R |

Even the good ones lose more often than they win; the edge is in the size of the winners.

**(e) The fact that frames all of it.** An equal-weight basket of the top-100 coins lost 86% from
January 2024 to November 2026. "Scan the top 100 for breakouts" was fishing in a draining pond; BTC
and ETH with a trend gate were not.

## 5. What was removed, and what is still unknown

Removed from anything that scores or alerts: the composite score, intraday oscillator confluence,
the v9.2 score nudges, 30-day relative-strength ranking, "resurrection" and stoch-trigger events,
every estimated win rate.

Not solved: calling tops. Limits of the evidence: six years and roughly two cycles of one exchange's
spot data; coins the exchange has fully delisted are missing (flatters the universe slightly); the
vs-market numbers exclude trading costs (the gate curves include 0.10% per switch); event samples
are small and their intervals wide. That is why v11 keeps a ledger: every forecast is frozen when
made and scored when it matures, and the scorecard shows live results beside these numbers.

## 6. Reproducing this

```
npm run calibrate                      # section 4 → model/REPORT.md
PT_UNTIL=2024-12-31 PT_MODEL_OUT=.cache/m24 npm run calibrate -- --offline
npm run paper -- --from 2025-01-01 --model .cache/m24/model.js    # the 22-month replay
npm test                               # no-look-ahead, live/backtest parity, ledger, scan
```

Section 2 used a browser-sandbox replay of the old page (not shipped — it tests code that v11
replaces); the one finding that matters going forward, the dead veto block, is fixed in
`classic.html` by `tools/patch-classic.mjs`, which lists every change against v9.3.

## 7. v12 — the daily signal (Nov 2026)

Question asked after the Nov 2026 drop: can the board time the swings (lows in Feb, Jun and Nov 2026,
rallies between) closely enough to say BUY, HOLD or SELL 100% every day?

Method: daily candles back to Aug 2017 (9.3 years, three bear markets), every rule decided at the daily
close, 0.10% per change in exposure. Rules were compared on 2017-21 and judged on 2022-26 across eight
coins, then re-checked with the board's own engine and top-100 universe (`npm run calibrate`, report
section 3b).

| Rule family tested | What happened |
|---|---|
| v11 market gate (ON at 2/3, OFF at 1/3) | Beat buy-and-hold on all 8 coins in 2022-26, with smaller drawdowns. Still the core. |
| Buy every capitulation, sell the rally to the 200-day EMA | Lost money: buying falling knives without the trend's permission. |
| Gate + scale-out when overheated (RSI ≥ 80, 40%+ over the 200-day) | Worse: strong trends keep going. Overheat trims cost more than they saved. |
| Faster gates, laddered exposure, volatility targeting | Better on 2017-21, not better on 2022-26. Not adopted. |
| Gate with hysteresis (ON at 3/3, OFF at 1/3, and variants) | Flips 8×/yr instead of 19×. Better with one breadth definition, worse since 2020 with the board's universe. Not robust → not adopted; the setting exists (regime.gateOnAt / gateOffAt). |
| Gate + half-size capitulation tranche (RSI crosses back above 30 with a close above the prior high, 15%+ under the 200-day; sell at RSI 65 near the 200-day, stop at the 20-day low, 90-day limit) | Robust across every parameter tried, small on average across coins, clearly positive for ETH (+106%/yr vs +93% for the gate alone since 2020) and slightly for BTC. Adopted for BTC and ETH. |

What the shipped signal did since 2020 (decision at the close, held to the next close):

| | Signal | Buy & hold |
|---|---|---|
| BTC | +59%/yr, worst drop −37% | +33%/yr, −77% |
| ETH | +106%/yr, worst drop −47% | +36%/yr, −79% |
| ETH, 2026: Feb low $1,827 → Apr high | bought half at $2,049 (Feb 13) | |
| ETH, 2026: Jun low $1,568 → Sep high $2,776 | bought half at $1,673 (Jun 11), full at $2,253 (Aug 19), sold all at $2,389 (Oct 22) | |

Across BTC, ETH, SOL, BNB, XRP, LINK and AVAX it caught a median 47–73% of each big rally and took 25–48%
of each big fall. It is late at both ends by construction and changes position about 20 times a year,
many of them small whipsaw losses. No rule tested here called a top: the 100% SELL is the gate turning
OFF, which in 2026 came 14% below the September high — and that was the best of everything tested.

## 8. v13 — fewer false starts (30 Nov 2026)

Review after the November drop. The v12 rules applied to 2026 (closes through 29 Nov): BTC +12% against −32% for holding,
ETH +18% against −44%, SOL +6% / −43%, BNB +12% / −36%, XRP −5% / −49%, LINK +1% / −25%, AVAX +9% / −48%. Every coin fell
24–31% after the 22 Oct exit. Nearly all of the year's gain came from one spell (19 Aug → 22 Oct); six or seven short
spells between January and May, each a gate that turned ON for 1–15 days while BTC was still under its 200-day EMA, gave
back 5% (BTC) to 18% (AVAX).

Where the short spells come from — every gate-ON spell, by where BTC stood on the entry day and how long the spell lasted
(average return of the test coins from the entry close to the exit close):

| entered with BTC… | lasted | research universe 2018→ | engine universe mid-2020→ |
|---|---|---|---|
| under its 200-day EMA | 1–2 days | 11 spells, 0 winners, −3.5% each | 7 spells, 0 winners, −2.9% each |
| under its 200-day EMA | 3–9 days | 5 spells, 1 winner | 3 spells, 1 winner |
| under its 200-day EMA | 10+ days | 9 spells, 8 winners, the four longest +41% each | 5 spells, 5 winners, the two longest +17% each |
| above its 200-day EMA | 1–2 days | 30 spells, 6 winners, −3.3% each | 17 spells, 3 winners, −3.0% each |
| above its 200-day EMA | 30+ days | 13 spells, 12 winners, +95% each | 12 spells, 11 winners, +183% each |

Long spells that begin above the 200-day EMA pay several times more than those that begin under it, so waiting costs more
there. That is what the tests found:

| Rule family tested (about 100 variants in all) | What happened |
|---|---|
| **Entry confirmation only while BTC is under its 200-day EMA** (ON reading must repeat N closes; exits immediate) | N = 3, 4, 5, 7 all better than no confirmation in 2022-26 in both universes; 2017-21 and 2024-25 unchanged; no period worse at N = 3. N = 2 slightly worse (it buys the second day of a two-day flicker). **Adopted, N = 3** (`regime.bearConfirmDays`). |
| Entry confirmation in every regime; exit confirmation above the 200-day EMA | Fewer flips, but worse in the engine universe (the first days of the long spells are the best ones). Rejected. |
| Breadth latch (ON at 50–65%, OFF at 30–50%), smoothed breadth, a ± band or smoothed comparator on BTC's 30-day change | Better with one breadth definition, worse with the other. Not robust. Rejected. |
| Macro vetoes: Nasdaq-100 / S&P 500 above their 200-, 100- or 50-day average, dollar index, VIX, 10-year yield, high-yield bonds | As a veto or a fourth vote none beat the plain gate in 2022-26 (+9% to +21%/yr against +21%): crypto's own trend already carries that information, and a veto keeps you out of rallies that start while stocks or the dollar still look bad. Asking for a rising Nasdaq or rising credit *only while BTC is under its 200-day EMA* helped about as much as the three-close rule — the same idea, with an outside data dependency. Rejected. |
| Trailing profit lock (10–30% or 3–6 ATR off the peak close, with and without a minimum gain, two re-entry rules) | 14 variants, none better than the gate's own exit out of sample. Rejected — no rule tested so far calls tops. |
| Relative strength vs BTC (hold the alt only above its 30/50/100/200-day average against BTC, otherwise BTC or cash) | Helped in 2024-25 (BTC led), hurt in 2017-21 (alts led). Regime-dependent. Rejected. |
| Capitulation tranche: scale to 100% on reclaiming the 50-day EMA; tranche size 0.33 / 0.75 / 1 | No edge; size only trades return against drawdown. Left at 0.5. Holding the tranche while an ON reading waits for confirmation was worse than managing it as usual. |
| Funding rate (BTC, ETH perpetuals, 2020→): trim or exit on crowded longs, buy on negative funding | The most crowded tenth of days was followed by the *best* 30-day returns. No rule helped. Rejected. |
| Valuation tranche (hold 25–50% while price is under the average holder's cost, MVRV < 1 / 0.9 / 0.8) | Mixed by threshold and coin; three or four past episodes. Rejected as a rule. |

What the three-close rule did:

| | with it | without it |
|---|---|---|
| research universe, 8 coins, 2022-26 (average CAGR / max drawdown) | +25% / −48%, better on 8 of 8 coins | +21% / −52% |
| research universe, 2017-21 | unchanged | |
| engine universe, 10 coins, mid-2020→ | +89% / −54%, better on 8 of 10 | +87% / −57% |
| engine universe, since 2022 | +27% / −51% | +25% / −53% |
| the seven briefed coins in 2026 (average, to 29 Nov) | +14.9%, 6 gate flips | +7.6%, 16 gate flips |
| gate flips per year, mid-2020→ | 17 | 19 |

Its cost: a rally that starts under the 200-day EMA is joined two closes later, so the median share of each big rally caught
falls (BTC 57% → 51%, ETH 69% → 64%, XRP 73% → 54%); total return was still better or equal on 14 of the 15 tracked coins
(DOGE worse). And its weakness as evidence: the idea came from looking at 2026, so 2026 is not an independent test; outside
2026 the gain is small and shows only in 2022-23. `model/REPORT.md` section 3b re-measures it at every calibration, coin by
coin, next to the same rule without it.

Also in v13: each briefing names the exact close that would buy the capitulation tranche (the higher of the prior day's high
and the close that puts RSI back over 30), and the Market panel shows the two BTC levels behind the trend facts for the next
close.

## 9. The close, on time (30 Nov 2026)

The signal is decided at the daily close (00:00 UTC) and every figure above assumes it is acted on there. Two checks.

**The page.** GitHub starts the "hourly" scan only every 5 to 11 hours on this repository (29–30 Nov: 06:50, 16:07, 23:01,
04:03, 15:11 UTC). The page asked the on-demand endpoint only when the scan was more than 3 hours old, so a scan that ran
shortly before a close kept the previous close on screen, marked "Current", for up to 3 hours after it. The page now asks
the endpoint as soon as the scan is a close behind (each close has its own cache entry, so an answer computed before a
close is never served after it), says so when neither source has the new close yet, and reloads 100 seconds after every
close.

**What acting late costs.** The v13 signal on the seven briefed coins, mid-2020 to 30 Nov 2026, with every change executed
some hours after the close on hourly prices (0.10% cost per unit of exposure changed, as everywhere else):

| executed | at the close | 1 h late | 2 h | 4 h | 8 h | 12 h | 24 h | 48 h |
|---|---|---|---|---|---|---|---|---|
| average CAGR, mid-2020→ | +85.9% | +85.9% | +80.5% | +80.4% | +77.3% | +78.4% | +65.0% | +54.0% |
| average CAGR, since 2024 | +14.7% | +15.7% | +10.1% | +10.8% | +15.7% | +15.4% | +12.0% | +4.3% |

On a typical change it makes no difference: the median fill up to 12 hours late was within 0.25% of the close price, and
late buys were on average slightly cheaper. The cost sits in a handful of exits made the evening before the fall
continued. Sold 2 hours late, the exit of 2 Feb 2025 cost 12% and that of 4 Aug 2024 9% (average of the seven coins);
sold a day late, the exit of 8 Nov 2022 cost 21% (SOL 42%). Between 2 and 12 hours the estimate is noisy — it is those
few days, and whether the hour fell before or after the bounce; at 24 and 48 hours the cost shows in both periods.

In practice: a BUY loses nothing measurable by waiting a few hours; a SELL is the one to act on the same evening.

## 10. v14 — the flush day (3 Dec 2026)

On 3 Dec BTC traded 13.7% under the previous close (a new low for the year, $50,855) and closed near the bottom of the day's
range, 23% of the way up, RSI 18. ETH traded 10.1% under the previous close ($1,480, also a new low for the year) and closed
70% of the way back up, at $1,614, RSI 26. v13 said STAY OUT for both. While the gate is OFF its only entry is the turn —
RSI back over 30 with a close above the prior day's high — and after that close it needed BTC above $59,640 or ETH above
$1,671 the next day. The question: is there a better entry for the half-size buy, or a second one?

Sixteen other entries, then a grid of 28 flush thresholds, were tested on BTC and ETH in the research harness (decided at
the close, executed at the next open, 0.10% cost, 2017-21 against 2022-26), and the survivor again in the engine universe
from mid-2020. The exits were left alone.

| Entry tested | What happened |
|---|---|
| **A flush day as a second entry**: a low at least X% under the prior close and a close in the upper half of the day's range, with the coin 15%+ under its 200-day EMA and the gate OFF | ETH: X = 8, 9, 10 and 11% were all better than the turn alone in 2017-21, 2022-23 and 2024-25, with no period worse, and the same in the engine universe. X = 12% and more: mixed (two periods better, two worse). X = 6%: better on ETH, worse on BTC. BTC has had two such days since 2017, three days apart in March 2020 (one trade), so BTC is unchanged either way. **Adopted at 10%** (`signal.capitulation.flush`). |
| The same day, but closing in the top 40% or the top third of its range | Fewer trades and lower returns than the upper half. Rejected. |
| A flush day *instead of* the turn | Worse than the turn in both periods, and nothing bought in 2026: it misses the bottoms that come without a flush (Dec 2018, Nov 2025, Feb and Jun 2026). Rejected. |
| Volume climax: 2, 2.5 or 3 times the 30-day average volume on a down day with RSI at 35 or lower, alone or as a second entry | 10 to 14 winners in 23 to 43 trades, median −4%. Rejected. |
| Buying the oversold reading itself: RSI at or under 20, 22 or 25 | 4 winners in 19 trades, 10 in 30, 13 in 48. Rejected: oversold is not turned. |

What the adopted rule did (CAGR / worst drawdown):

| | turn + flush (v14) | turn only (v13) |
|---|---|---|
| ETH, research harness, 2017-21 | +143% / −56% | +131% / −56% |
| ETH, research harness, 2022-26 | +44% / −42% | +39% / −47% |
| ETH, research harness, 2022-23 · 2024-25 · 2026 | +49% · +48% · +19% | +46% · +37% · +19% |
| ETH, engine universe, mid-2020→ (the model's figure) | +115% / −42% | +109% / −47% |
| ETH, engine universe, 2022-23 · 2024-25 | +54% · +56% | +51% · +45% |
| BTC, both universes | unchanged | |

Across the eight research coins, days like that — a low 10%+ under the prior close, 15%+ under the 200-day EMA, gate OFF,
RSI at 40 or lower — that closed in the upper half of their range: 85 coin-days on 36 dates, 28 separate episodes. Fourteen
days later the median episode was +5.9% and 68% were higher; for the 64 episodes that closed in the lower half it was −1.0%
and 44%. After 30 days the upper-half episodes were higher exactly half the time (median +0.9%; lower half 38%, −3.2%).
A flush day that closes strong has usually been followed by a bounce. It has not marked the low.

What this is not:

- **Thin, and found on the day it fires.** Twelve closed flush entries on ETH since 2017 (six since mid-2020), seven winners,
  median +5.9%; five were stopped out, at −10% to −18%. The idea came from looking at 3 Dec, the rule buys on 3 Dec, and
  ETH cleared the 10% line that day by 0.15 of a point — so 3 Dec is not a test of it. The evidence is the earlier dozen and
  the fact that 8, 9 and 11% tell the same story.
- **Lower first, most times.** In nine of the twelve (four of the seven winners) ETH traded at least 7% under the entry close
  before the trade ended; in eleven, at least 5%. The tranche can sit through that because it is half size, unborrowed, and
  stopped only by a daily close under the flush day's low. A borrowed position cannot: its liquidation line is hit by the
  price, not by the close, and can sit above that stop (section 11).
- **Not signalled live on 3 Dec.** v13 was running; the log recorded STAY OUT for ETH at that close. The BUY that v14 shows
  for 3 Dec is the new rule replayed.

`model/REPORT.md` section 3b re-measures it at every calibration — by entry, next to the same signal without the flush.

## 11. The position guard (3 Dec 2026)

Every figure above is for an unborrowed allocation that acts once a day. A borrowed position has a second line, and that
one does not wait for the close. The guard puts that line on the page: it reads one wallet's position on a lending market
(Aave v4 on Avalanche — `pt.config.js → position`) from the chain, in the browser, and works out four things.

| Shown | How |
|---|---|
| Health factor | Read from the market (`getUserAccountData`) and rebuilt from its parts: Σ collateral × oracle price × collateral factor ÷ debt. The two must agree to 0.2% or the panel shows only the market's figure and draws no line. |
| Liquidation line | The fall that takes the health factor to 1: (Σ counted collateral − debt) ÷ counted collateral of the coins that fall. Shown for every market coin falling by the same share, and for each alone. |
| Odds the line trades | The board's measured touch tables (section 4), from the oracle price to the line, with the coin's own daily volatility — the largest collateral's for the first line. |
| One liquidation | The market's own rules (`LiquidationLogic.sol`, verified source): the bonus runs from 1 + (max bonus − 1) × 0.9 at a health factor of 1 to the max bonus at 0.9; the debt repaid is debt × (target − health factor) ÷ (target − bonus × collateral factor), with the target at 1.24 today; the collateral taken is that times the bonus, or all of that collateral if it is not enough. All four settings are read from the chain. |
| To move the line | New money: debt − counted collateral ÷ target. Selling a collateral to repay: (target × debt − counted collateral) ÷ (target − its collateral factor); swap cost not counted. |

Checked: the rebuilt health factor matched the market's to eleven digits on a live position. The liquidation formulas were
run on the state of a real liquidation on this market — the block's own oracle prices, the position one transaction
earlier — and gave the debt repaid to the cent, the collateral taken to 0.000002 ETH and a health factor afterwards of
1.2400. The twelve function selectors were checked against keccak-256 of their signatures. In a browser test the wallet
address appeared in request bodies to the RPC endpoint only: never in a URL, and in nothing sent to any other host.

Limits. "Together" means every market coin falls by the same share; smaller coins usually fall further than ETH, so
with mixed collateral the real line is at that number or slightly above it. Oracle prices can sit a fraction of a percent
from exchange prices. Interest moves the line up a little every day and is not projected. The odds are a coin's history at
that distance and volatility, not a forecast of this week. And it is a page, not an alarm: it shows the line when it is
open, reads the chain once a minute, and tells nobody anything when it is closed.

Not built: a wallet connection or anything that signs; other markets or chains; an alert.

## 12. The audit of 19 December 2026 (engine 16)

No rule that decides what to hold was changed. What changed is whether the engine can be trusted to say what it said,
to say it on time, and to describe its own record. The full report, with every test and its result, is
`docs/audit/2026-12-19/AUDIT.md`; the frozen public record it was run against is beside it.

| What was wrong | What it did | What replaced it |
|---|---|---|
| "Yesterday" was replayed under today's rules | The ledger says ETH 0% STAY OUT at the 3 Dec close and 0% **SELL** at the 4 Dec close: v14, deployed in between, re-dated a flush-day buy onto 3 Dec, so 4 Dec was worded against a purchase nobody had been told about. A SELL alert went out. | The issued book (`engine/issued.js`): the published target and tranche of each coin, carried forward one close at a time through the same transition the backtest uses. A replay is shown beside it and never overrides it. |
| The candidate set was today's 24-hour volume ranking | The same 18 Dec close was built from 55 coins (breadth 14.5%) at 15:45 UTC and from 56 (16.1%) at 19:39 UTC. | The candidate set, universe hash and input-candle hash of a close are recorded when it is first decided; a rescan uses the same set; later candle changes are logged as corrections and the decision stands. |
| A fact that could not be measured counted as false | Missing coins lowered breadth silently; three ON readings with a hole between them satisfied "three closes in a row". | Unknown is unknown: the gate holds, and the run of ON closes starts again (`engine/regime.js`, `stepGate`). |
| Alerts were marked sent before they were sent | A failed delivery was never retried, and no record shows whether any of the 39 published alerts arrived. The 9 Dec BUY was recorded 6 h 42 min after its close. | The outbox (`engine/outbox.js`): on record before sending, every attempt recorded before and after, bounded retries, "possible duplicate" on unknown outcomes, a visible health figure; close, decision, publication and delivery times kept apart. |
| Training outcomes ran into the test period; the kind of table was chosen on the test | "Before the split" statistics changed when only post-split prices were changed. Bucketed tables were shipped because they scored better on the test (9.95 vs 10.09); on a separate validation year pooled is better (8.27 vs 8.42). | Purged train / validation / test; thresholds from the fitting side only; the test chooses nothing. Tables: pooled. |
| The signal's "result" was arithmetic | Every change priced at the close it was computed from, no costs, 50% restored free each day. | The paper account (`engine/paper.js`): fills after delivery at an observed price, fee and slippage, HALF = fixed units, cash and units to the cent; signal, gate alone, hold and cash over one window. |
| Plan odds mixed log and price terms, and hid their own record | Open plans were valued at mean log return ÷ stop distance in σ; an entry away from the price was treated as filled; out of sample the tables said 20% target-first and 16% happened. | Arithmetic payoffs that add up term by term with costs; the chance the entry fills shown apart from what follows; the out-of-sample record printed with every answer. |
| The 200-day EMA depended on how many candles arrived | From 500 candles (the proxy's cap) it was 0.14% (BTC) and 0.31% (ETH) off the 1,000-candle value on 18 Dec, and yes/no facts about it differed on 6 and 11 of the last 219 closes. | Below 800 candles those facts are unknown (`minBars200`); the proxy serves 1,000. |
| The time limit ran one close longer than shown | A tranche was sold at the 91st close while the briefing counted down to zero on the 90th. | Sold at the close 90 days after entry. No published signal was affected (no tranche has reached the limit live). |

What the repaired measurements say, on data through 18 Dec 2026:

- Ranges, on the test period the tables never saw (2024 on, 97,914 forecasts = 150 separate 7-day periods, 35 separate
  30-day ones): the 80% band held 79.3% at 7 days (95% interval 76.7–81.9) and 79.7% at 30 (75.0–84.5). The downside runs
  thin: 6.5% of 30-day closes under the 5% line (3.7–9.7), and 12.4% for ETH alone.
- Touch tables understate 30-day drops out of sample: where they said 8%, it happened 16%; 15% → 22%; 27% → 33%.
- Plan odds were optimistic: predicted +0.04R, realised −0.12R before costs.
- Live ranges (the published record): 72.1% at 7 days on 495 forecasts — which are 4 separate periods; the interval is
  51–94%. **Insufficient evidence.**
- The published signals of 28 Nov – 18 Dec as a paper account: BTC −3.24% and ETH +0.87%, against −22.90% and −7.85% for
  holding and 0% for the gate alone or cash. One trade per coin, 21 closes. **Insufficient evidence.**

Nothing was added to the rules. Two candidates are registered, untested, in `docs/research/PROTOCOL.md`.

