# PrecisionTimer model — measured 2026-12-19

Built 2026-12-19 21:57 UTC from daily candles through 2026-12-18 · engine 16.0.0 (88f721463d5a)
model 2e52e3e33f9a2fde · rules 99a5c808185937e2 · inputs cb2aa93573ad1b40 (691 series) · universe 426413a42d693639

History 2020-05-31 → 2026-12-18 · 213,576 coin-days · 2369 days · universe = top 100 by 30-day median $ volume, re-selected every day.
"Since 2024" = from 2024-01-01 on. For the range, touch and plan tables (section 4) that is an out-of-sample test: they were fitted on earlier data only, the kind of table was chosen on a separate stretch, and samples whose outcome window crossed a boundary were dropped.
For the rules themselves (which rank factors, the trend facts, the event definitions) it is weaker — they were picked with the whole history in view, so read those columns as "it also held in the later period". The only fully independent test is the live scorecard.

## 1. Rank (nearHigh + lowVol) — average return over the same-day universe, %

| horizon | period | worst fifth | 2nd | 3rd | 4th | best fifth | best − worst [95% CI] |
|---|---|---|---|---|---|---|---|
| 7d | before 2024 | -0.41 | -0.13 | +0.10 | +0.02 | +0.42 | +0.91 [+0.1, +1.8] |
| 7d | since 2024 | -0.74 | -0.25 | -0.37 | +0.36 | +0.99 | +1.75 [+1.0, +2.4] |
| 14d | before 2024 | -0.78 | -0.12 | +0.04 | +0.06 | +0.79 | +1.70 [+0.0, +3.5] |
| 14d | since 2024 | -1.24 | -0.62 | -0.75 | +0.64 | +1.96 | +3.25 [+1.9, +4.6] |
| 30d | before 2024 | -1.50 | +0.08 | +0.07 | -0.21 | +1.55 | +3.49 [-0.3, +8.2] |
| 30d | since 2024 | -2.32 | -1.10 | -1.54 | +0.68 | +4.25 | +6.60 [+3.5, +9.9] |

## 2. Market trend state — what followed, all history (median %, share of periods that were up, chance of a 10%+ drop)

| state | days | BTC 30d | ETH 30d | top-100 avg 30d |
|---|---|---|---|---|
| 3/3 | 724 | +2.6% · up 57% · −10% 12% | +6.1% · up 62% · −10% 18% | +6.3% · up 55% · −10% 30% |
| 2/3 | 454 | -1.3% · up 45% · −10% 27% | -0.4% · up 48% · −10% 30% | -3.4% · up 42% · −10% 41% |
| 1/3 | 543 | +3.9% · up 59% · −10% 25% | -0.4% · up 49% · −10% 31% | -3.5% · up 43% · −10% 39% |
| 0/3 | 648 | +0.3% · up 52% · −10% 24% | -2.2% · up 44% · −10% 34% | -6.5% · up 35% · −10% 42% |
| washout (median RSI < 35) | 146 | -0.0% · up 50% · −10% 23% | -2.7% · up 40% · −10% 33% | -3.6% · up 42% · −10% 36% |

### Exposure gate (turns ON at 2/3, OFF at 1/3; 0.10% per switch)

| asset | period | buy & hold | gated | max drawdown hold → gated | switches / yr |
|---|---|---|---|---|---|
| BTC | before 2024 | +362% | +925% | -77% → -37% | 12.5 |
| BTC | since 2024 | +4% | +74% | -65% → -27% | 21.9 |
| ETH | before 2024 | +844% | +3192% | -79% → -33% | 12.5 |
| ETH | since 2024 | -36% | +115% | -73% → -41% | 21.9 |
| universe | before 2024 | +352% | +4021% | -88% → -36% | 12.5 |
| universe | since 2024 | -90% | -58% | -94% → -74% | 21.9 |

## 3. Events — return over the same-day universe, and the frozen plan (stop 1.5 ATR, target 3 ATR, 14 days)

Any coin on any day, same plan: -0.037R (since 2024: -0.130R).

| event | rank tier | period | n | 7d excess [CI] | beat market | 30d excess | plan mean R | plan win |
|---|---|---|---|---|---|---|---|---|
| Ignition | leader | all | 1812 | +1.23% [+0.2, +2.3] | 42% | +3.42% | +0.107 | 39% |
| Ignition | leader | since 2024 | 785 | +1.74% [+0.3, +3.2] | 46% | +4.62% | +0.013 | 35% |
| Ignition | middle | all | 1750 | -0.17% [-1.4, +1.1] | 38% | +1.10% | +0.139 | 39% |
| Ignition | middle | since 2024 | 722 | -0.77% [-2.5, +1.1] | 39% | +0.47% | +0.082 | 38% |
| Ignition | laggard | all | 999 | -0.85% [-2.5, +0.9] | 34% | -1.67% | +0.015 | 35% |
| Ignition | laggard | since 2024 | 423 | -0.04% [-2.2, +2.6] | 38% | -0.93% | -0.137 | 29% |
| Ignition | all | all | 4561 | +0.24% [-0.5, +1.1] | 39% | +1.41% | +0.099 | 38% |
| Ignition | all | since 2024 | 1930 | +0.41% [-0.7, +1.6] | 42% | +1.85% | +0.006 | 35% |
| Coil under the high | leader | all | 228 | +2.72% [+0.6, +4.9] | 53% | +3.11% | +0.236 | 44% |
| Coil under the high | leader | since 2024 | 83 | +2.78% [+0.3, +5.5] | 55% | +4.07% | +0.123 | 42% |
| Coil under the high | middle | all | 190 | +2.09% [-0.9, +5.5] | 43% | +2.84% | +0.055 | 37% |
| Coil under the high | middle | since 2024 | 67 | -1.23% [-4.5, +2.0] | 42% | -8.19% | -0.109 | 33% |
| Coil under the high | laggard | all | 83 | -0.84% [-3.7, +2.7] | 27% | -4.57% | -0.159 | 33% |
| Coil under the high | laggard | since 2024 | 20 | -5.21% [—, —] | 15% | -9.70% | -0.467 | 20% |
| Coil under the high | all | all | 501 | +1.89% [+0.3, +3.4] | 45% | +1.74% | +0.102 | 40% |
| Coil under the high | all | since 2024 | 170 | +0.26% [-1.5, +2.1] | 45% | -2.38% | -0.038 | 36% |

| just being in the tier (no event) | period | n | 7d excess | 30d excess | plan mean R |
|---|---|---|---|---|---|
| leader | all | 70688 | +0.52% | +1.83% | -0.002 |
| leader | since 2024 | 33154 | +0.79% | +3.00% | -0.093 |
| middle | all | 72200 | -0.12% | -0.45% | -0.052 |
| middle | since 2024 | 33819 | -0.25% | -1.19% | -0.155 |
| laggard | all | 70688 | -0.40% | -1.38% | -0.056 |
| laggard | since 2024 | 33154 | -0.53% | -1.79% | -0.142 |

## 3b. Daily signal — market gate (ON at 2/3, OFF at 1/3; under BTC's 200-day EMA the ON reading must repeat for 3 closes) + half-size capitulation tranche

Gate flips per year: 16.8 with the 3-close rule, 19 without it.

| coin | period | signal CAGR / max DD | buy & hold CAGR / max DD | without the 3-close rule | plain gate, no tranche | in market | changes / yr | capitulation trades (hit) | rallies caught / falls taken (median share) |
|---|---|---|---|---|---|---|---|---|---|
| BTC | 2020→ | +57% / -37% | +27% / -77% | +57% / -37% | +57% / -38% | 52% | 19.2 | 5 (60%) | 51% of 9 / 41% of 9 |
| BTC | since 2024 | +21% / -27% | +1% / -65% | +21% / -27% | +21% / -27% | 52% | 24.6 |  |  |
| ETH | 2020→ | +111% / -42% | +33% / -79% | +108% / -42% | +91% / -43% | 55% | 20.1 | 10 (70%) | 68% of 11 / 34% of 11 |
| ETH | since 2024 | +42% / -42% | -14% / -73% | +40% / -42% | +28% / -43% | 55% | 26.3 |  |  |
| SOL | 2021→ | +141% / -48% | +29% / -96% | +134% / -53% | +134% / -53% | 44% | 18.6 | 0 (—) | 47% of 20 / 25% of 20 |
| SOL | since 2024 | +1% / -48% | -20% / -79% | -3% / -52% | -3% / -52% | 46% | 22.3 |  |  |
| BNB | 2020→ | +108% / -41% | +64% / -71% | +108% / -41% | +108% / -41% | 48% | 17.7 | 0 (—) | 55% of 9 / 25% of 9 |
| BNB | since 2024 | +38% / -41% | +12% / -68% | +38% / -41% | +38% / -41% | 46% | 22.3 |  |  |
| XRP | 2020→ | +57% / -70% | +23% / -83% | +53% / -70% | +53% / -70% | 48% | 17.7 | 0 (—) | 54% of 14 / 43% of 14 |
| XRP | since 2024 | +19% / -49% | +7% / -79% | +17% / -57% | +17% / -57% | 46% | 22.3 |  |  |
| LINK | 2020→ | +56% / -55% | +10% / -90% | +54% / -56% | +54% / -56% | 48% | 17.7 | 0 (—) | 49% of 19 / 41% of 19 |
| LINK | since 2024 | -2% / -55% | -21% / -76% | -6% / -56% | -6% / -56% | 46% | 22.3 |  |  |
| AVAX | 2021→ | +53% / -71% | -25% / -96% | +52% / -76% | +52% / -76% | 43% | 19 | 0 (—) | 61% of 19 / 41% of 19 |
| AVAX | since 2024 | -25% / -71% | -48% / -91% | -28% / -76% | -28% / -76% | 46% | 22.3 |  |  |
| DOGE | 2020→ | +144% / -62% | +56% / -94% | +150% / -68% | +150% / -68% | 48% | 17.7 | 0 (—) | 61% of 25 / 49% of 25 |
| DOGE | since 2024 | +28% / -62% | -20% / -91% | +23% / -68% | +23% / -68% | 46% | 22.3 |  |  |
| ADA | 2020→ | +71% / -59% | +9% / -96% | +65% / -64% | +65% / -64% | 48% | 17.7 | 0 (—) | 61% of 17 / 38% of 17 |
| ADA | since 2024 | -5% / -58% | -41% / -90% | -9% / -61% | -9% / -61% | 46% | 22.3 |  |  |
| DOT | 2021→ | +10% / -74% | -51% / -99% | +6% / -79% | +6% / -79% | 44% | 18.7 | 0 (—) | 46% of 17 / 34% of 17 |
| DOT | since 2024 | -25% / -74% | -60% / -96% | -29% / -79% | -29% / -79% | 46% | 22.3 |  |  |
| SUI | 2023→ | +63% / -56% | +2% / -90% | +51% / -61% | +51% / -61% | 48% | 21.4 | 0 (—) | 60% of 9 / 36% of 9 |
| SUI | since 2024 | +44% / -56% | -11% / -90% | +33% / -61% | +33% / -61% | 46% | 22.3 |  |  |
| NEAR | 2021→ | +70% / -83% | -14% / -95% | +66% / -86% | +66% / -86% | 43% | 18.8 | 0 (—) | 35% of 24 / 45% of 24 |
| NEAR | since 2024 | +5% / -83% | -15% / -89% | +2% / -86% | +2% / -86% | 46% | 22.3 |  |  |
| AAVE | 2021→ | +30% / -53% | -24% / -92% | +21% / -62% | +21% / -62% | 43% | 18.8 | 0 (—) | 43% of 14 / 29% of 14 |
| AAVE | since 2024 | +27% / -53% | -6% / -84% | +20% / -54% | +20% / -54% | 46% | 22.3 |  |  |
| LTC | 2020→ | +48% / -51% | -1% / -92% | +44% / -54% | +44% / -54% | 48% | 17.7 | 0 (—) | 71% of 13 / 39% of 13 |
| LTC | since 2024 | +16% / -49% | -18% / -76% | +11% / -49% | +11% / -49% | 46% | 22.3 |  |  |
| UNI | 2021→ | +13% / -70% | -29% / -94% | +5% / -75% | +5% / -75% | 43% | 18.9 | 0 (—) | 31% of 17 / 31% of 17 |
| UNI | since 2024 | +29% / -66% | -17% / -87% | +19% / -69% | +19% / -69% | 46% | 22.3 |  |  |

Half-size buy by entry — the turn (RSI back over 30 with a close above the prior day's high) and the flush (a low 10% or more under the prior close, closing in the upper half of the day's range):

| coin | entry | trades | winners | median result | median deepest dip before the exit | signal without the flush entry: CAGR / max DD, and since the split |
|---|---|---|---|---|---|---|
| BTC | turn | 5 | 60% | +6.3% | -8.7% |  |
| BTC | flush | 0 | — | — | — | +57% / -37%, +21% / -27% |
| ETH | turn | 3 | 100% | +13.7% | -9.6% |  |
| ETH | flush | 7 | 57% | +5.9% | -10.8% | +107% / -47%, +37% / -47% |

## 4. Ranges and touch probabilities — purged out-of-sample check (tables: pooled)

How it was done. Fitted on 2020-05-31 → 2022-12-01 (74,806 coin-days). The kind of table — one pooled table, or one per volatility bucket — was chosen on 2023-01-01 → 2023-12-01 (32,528): pooled 8.2703 vs bucketed 8.417 (pinball loss, lower is better) → **pooled**. That choice was refitted on everything before 2024-01-01 (110,090) and scored once on 2024-01-01 → 2026-11-18 (97,914), below. Samples whose 30-day outcome window crossed a boundary were dropped from the earlier side (2,756 and 3,000).

The tables that ship are fitted on every complete sample through 2026-11-18 — more data, but not the tables scored here. Their only out-of-sample test is the live ledger.

| horizon | 80% band held [95% CI] | 50% band held | closed below the 5% line [95% CI] | closed above the 95% line | average width of the 80% band | forecasts · days · separate periods |
|---|---|---|---|---|---|---|
| 7d | 79% [77%–82%] | 48% [45%–50%] | 4.9% [3%–7%] | 4.7% | 35.3% of the median | 97,914 · 1053 · 150 |
| 30d | 80% [75%–85%] | 50% [45%–56%] | 6.5% [4%–10%] | 3.8% | 89.5% of the median | 97,914 · 1053 · 35 |

Nominal vs observed — share of outcomes that closed below each line (it should equal the line's own number):

| horizon | 5% line | 10% line | 25% line | 50% line | 75% line | 90% line | 95% line |
|---|---|---|---|---|---|---|---|
| 7d | 4.9% | 11.5% | 30.0% | 55.1% | 77.5% | 90.7% | 95.3% |
| 30d | 6.5% | 13.1% | 30.6% | 55.7% | 80.7% | 92.8% | 96.2% |

The intervals resample whole blocks of calendar days: forecasts made on neighbouring days, and for different coins on the same day, are not separate observations. "Separate periods" is how many non-overlapping windows the test stretch holds — the honest sample size for a statement about the horizon.

Downside misses (outcomes under the 10% line, which should happen 10% of the time):

- 7d: 11.5% of forecasts, on 711 separate days; when it missed, the close was a median -4.8% under the line (mean -7%, worst -93.4%)
- 30d: 13.1% of forecasts, on 729 separate days; when it missed, the close was a median -9.4% under the line (mean -12.2%, worst -92.1%)

Touch probability — predicted vs realised (levels 5–50% away from spot):

- down7: 1→2 · 3→3 · 7→8 · 15→17 · 27→31 · 42→46 · 60→64 · 77→79 · 92→89
- down30: 1→5 · 4→10 · 8→16 · 15→22 · 27→33 · 43→49 · 60→67 · 81→85 · 92→95
- up7: 1→2 · 3→4 · 7→7 · 14→12 · 27→23 · 43→39 · 61→57 · 76→69 · 92→70
- up30: 1→3 · 4→12 · 8→16 · 16→16 · 27→24 · 42→35 · 60→54 · 80→76 · 92→81

By coin (80% band held · closed below the 5% line; touch predicted → realised). One coin gives about 35 separate 30-day periods, so these are indications, not measurements:

- BTC: 7d 76% · 5.8%, 30d 75% · 11.1%; 30d touch -10% 40→41, -20% 13→16, -30% 4→5, +10% 38→44, +20% 17→14
- ETH: 7d 75% · 5.7%, 30d 68% · 12.4%; 30d touch -10% 56→61, -20% 25→31, -30% 10→16, +10% 51→53, +20% 29→27
- LINK: 7d 77% · 4.0%, 30d 76% · 6.6%; 30d touch -10% 64→66, -20% 33→42, -30% 16→22, +10% 58→63, +20% 36→34
- AVAX: 7d 78% · 4.8%, 30d 75% · 9.0%; 30d touch -10% 66→68, -20% 36→45, -30% 18→29, +10% 60→62, +20% 38→38

Plan odds (config plan, 14d): target first predicted 20% vs realised 16%; stop first 43% vs 50%; expectancy predicted +0.040R vs realised -0.124R (before costs). The plan tables were too optimistic out of sample; the calculator says so next to every answer.
