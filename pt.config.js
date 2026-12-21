// PrecisionTimer — POLICY. Every tunable rule lives here and nowhere else.
// Edit this file in GitHub (pencil icon) → commit → Vercel redeploys and the hourly scan picks it up.
// Anything under `universe`, `rank`, `regime` or `plan` changes what the engine measures, so after
// changing those run the "PrecisionTimer calibrate" workflow (Actions tab) to re-measure the model.

export default {
  // 16 = the audited engine (issued book, delivery outbox, purged validation). 14.1 and 15 were never published; their
  // numbers are not reused, so no ledger line can be mistaken for them.
  version: '16.0.0',

  // Where the hourly scan stores its output (board, ledger, scorecard). The page reads it from here.
  repo: 'williamsjuarez13-ctrl/precision-timer',
  dataBranch: 'pt-data',          // if you rename it, rename it in vercel.json too (git.deploymentEnabled)

  // ── What counts as "the market" ────────────────────────────────────────────────────────────────
  universe: {
    size: 100,                     // top N by 30-day median dollar volume
    candidates: 180,               // live: how many of today's most-traded USDT pairs to examine
    minHistoryDays: 250,           // needs a full 250-day high before it can be ranked
    minMedianDollarVolume: 2e6,    // 30-day median daily volume floor, USD
    minDailyVol: 0.006,            // 30-day σ floor (drops stablecoin-like tickers)
    minWeekendRatio: 0.35,         // weekend range / weekday range — drops tokenised gold & equities
  },

  // ── Which coins are preferred (cross-sectional rank) ───────────────────────────────────────────
  // Factors are defined in engine/rank.js. These two are the only ones that kept working out of
  // sample (2024-2026): closeness to the 250-day high and low 30-day volatility.
  rank: { factors: ['nearHigh', 'lowVol'] },

  // ── Market layer ───────────────────────────────────────────────────────────────────────────────
  regime: {
    breadthThreshold: 0.5,         // "breadth OK" = at least this share of the universe above its 50-day EMA
    gateOnAt: 2,                   // exposure gate turns ON when at least this many of the 3 trend facts are true…
    gateOffAt: 1,                  // …and OFF when this many or fewer are. 2/1 = no hysteresis (tested 3/1, 3/0, 2/0:
                                   // fewer flips, but lower returns since 2020 — docs/EVIDENCE.md, section 7)
    bearConfirmDays: 3,            // while BTC is under its own 200-day EMA, the ON reading must repeat this many daily closes in a
                                   // row before the gate turns ON (1 = off). Exits are never delayed. Tested 3-7: all better than 1
                                   // since 2022 in both universes, no period worse (docs/EVIDENCE.md, section 8)
    washoutMedianRsi: 35,          // whole-market oversold flag
    minBars200: 800,               // BTC's 200-day-EMA fact needs this many candles of BTC; fewer = unknown (a 200-day EMA still
                                   // remembers its first value: 0.14% off at 500 candles on 18 Dec 2026 — engine/series.js)
    minBreadthMembers: 20,         // the breadth fact needs at least this many coins measured; fewer = unknown, not false
                                   // (and unknown, too, when coins that failed to load could have tipped it — engine/regime.js)
  },

  // ── Daily signal (engine/signal.js): extra half-size tranche bought on capitulation while the gate is OFF ──
  signal: {
    // coins: where the tranche is used. Measured since 2020 it added to BTC and ETH and was neutral across
    // ten large coins on average, so it is on for those two only (model/REPORT.md, section 3b).
    // flush: a second way into the tranche — a day whose low is at least `drop` under the prior close and that closes in
    // the upper `close` of its range (0.5 = upper half). On ETH, drops of 8-11% all did better than the turn alone in
    // every period in both universes; BTC almost never has such a day. Thin evidence: about a dozen cases since 2017
    // (docs/EVIDENCE.md, section 10). Remove the `flush` entry to switch it off.
    // minBars200: the coin needs this many candles before its distance from the 200-day EMA is used (entry and target exit);
    // on fewer, those two conditions are not met and the board says so. The stop and the time limit always apply.
    capitulation: { coins: ['BTC', 'ETH'], rsi: 30, below200: 0.15, size: 0.5, exitRsi: 65, exitWithin200: 0.10, maxDays: 90, stopLookback: 20, minBars200: 800, flush: { drop: 0.10, close: 0.5 } },
    coins: ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'LINK', 'AVAX'],   // briefed on the board (holdings are always added)
  },

  // ── Frozen plan attached to every logged event (and the default in the plan calculator) ────────
  plan: { stopAtr: 1.5, targetAtr: 3, maxDays: 14 },

  // ── Yours ──────────────────────────────────────────────────────────────────────────────────────
  holdings: ['ETH', 'LINK', 'AVAX'],          // shown first; tier changes on these are alerted
  track: ['BTC', 'ETH', 'SOL', 'BNB', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'DOT', 'SUI', 'NEAR', 'AAVE', 'LTC', 'UNI'],
                                              // coins whose range forecasts are logged and scored every day
  // Price levels you care about. Add your own lines, e.g. a liquidation price:
  //   { sym: 'ETH', level: 1450, label: 'Aave liquidation' },
  // The board shows how often a level that far away has been touched within 7 / 30 days, and the
  // scan alerts when the 30-day probability rises above alerts.touchProb30 or the level is crossed.
  watch: [],

  // ── Position guard (panels on the page; the scan never touches them) ───────────────────────────
  // Reads one wallet's borrowing positions straight from the chain in your browser — read-only, nothing is signed —
  // and shows the health factor, the prices at which it reaches 1.00, how often one coin has traded that far, what
  // a liquidation would take and what moves the boundary (engine/aave4.js reads, engine/position.js does the sums).
  // The wallet address is typed on the page and kept in that browser only. Do NOT put it in this file:
  // this repository is public. One entry per lending market; remove an entry to hide its panel.
  //   chainId   the chain the market is on — an endpoint answering for another chain is refused
  //   coins     market token → board ticker. Repriced in every scenario, as collateral AND as debt.
  //   stable    tokens counted as a fixed number of dollars. A token in NEITHER list is unsupported: it is shown,
  //             and the assessment is marked incomplete — it is never assumed to hold its value.
  //   max…Seconds / oracleTolerance   when a snapshot stops counting as current (engine/position.js → assess):
  //             the endpoint's newest block and the last successful read must be this recent; each market coin's
  //             price feed must have updated within maxOracleAgeSeconds (26 h covers the longest standard feed
  //             heartbeat) and its oracle price must sit within oracleTolerance of the board's exchange price.
  position: [
    {
      market: 'Aave v4 · Avalanche', chainId: 43114,
      spoke: '0x435272ceff93a1e657e8abfdf0a13e95900a3a56',          // the lending market's contract (public, the same for every user)
      rpc: ['https://api.avax.network/ext/bc/C/rpc', 'https://avalanche-c-chain-rpc.publicnode.com'],   // public endpoints, tried in order — a read never mixes two of them
      coins: { 'WETH.e': 'ETH', WAVAX: 'AVAX', 'BTC.b': 'BTC' },
      stable: ['USDC', 'USDt'],
      targets: [1.25, 1.5, 2],                                       // health factors the "to move the boundary" table is worked out for
      status: { warning: 0.10, serious: 0.25, critical: 0.50 },      // colour of the panel: how often the first boundary's coin has traded that far within 7 days
      refreshSeconds: 60,                                            // how often the open, visible page re-reads the chain — it is not a background alarm
      maxBlockAgeSeconds: 120, maxReadAgeSeconds: 180, maxOracleAgeSeconds: 93600, oracleTolerance: 0.025,
    },
    {
      market: 'Aave v4 · Ethereum', chainId: 1,
      spoke: '0x94e7a5dcbe816e498b89ab752661904e2f56c485',
      rpc: ['https://ethereum-rpc.publicnode.com', 'https://eth.drpc.org'],
      coins: { WETH: 'ETH', LINK: 'LINK', WBTC: 'BTC', cbBTC: 'BTC', AAVE: 'AAVE' },
      stable: ['USDC', 'USDT'],
      targets: [1.25, 1.5, 2],
      status: { warning: 0.10, serious: 0.25, critical: 0.50 },
      refreshSeconds: 60,
      maxBlockAgeSeconds: 120, maxReadAgeSeconds: 180, maxOracleAgeSeconds: 93600, oracleTolerance: 0.025,
    },
  ],

  // ── Alerts (Telegram, optional — see README) ───────────────────────────────────────────────────
  alerts: {
    events: { IGNITION: ['leader'], COIL: ['leader'] },   // which (event, rank tier) pairs are worth a message
    gateFlip: true,                 // exposure gate turned ON or OFF at the daily close
    signalChange: true,             // a briefed coin's action changed (BUY / ADD / TRIM / SELL)
    holdingsTier: true,             // one of `holdings` moved between leader / middle / laggard
    touchProb30: 0.20,              // a watch level's 30-day touch probability crossed above this
    heartbeatHourUTC: 14,           // one summary a day at this hour, so silence always means "broken"
  },

  // ── Paper account (engine/paper.js): what following the issued signals does to money ──────────────
  // One set of four accounts per coin, opened together with the same money: the issued signal, the gate alone,
  // buy-and-hold and cash. Orders are filled by the first scan at least `latencySeconds` after the alert for them
  // was delivered, at the price that scan observes — never at the close the signal was computed from.
  // HALF = fixed units: half the money buys once and the units are left alone (no rebalancing).
  paper: {
    coins: ['BTC', 'ETH'],          // the coins that have the capitulation tranche
    start: 10000,                   // USD per account
    feeRate: 0.001,                 // 0.10% of the traded amount, each trade
    slippage: 0.0005,               // 0.05% against you on the fill price, each trade
    latencySeconds: 300,            // time to act after being told
  },

  // ── Measurement ────────────────────────────────────────────────────────────────────────────────
  calibration: {
    start: '2018-01-01',            // history used
    validationFrom: '2023-01-01',   // forecast tables: fitted on the data before this date; the KIND of table (one pooled
                                    // table, or one per volatility bucket) is chosen on the stretch from here to `split`…
    split: '2024-01-01',            // …and that choice is scored once on the data from here on, which chooses nothing.
                                    // Every other statistic is reported separately for the period since.
    // A sample whose forward window crosses one of the two dates is dropped from the earlier side ("purged"), so no
    // table is ever fitted on prices from the period it is later scored on (scripts/calibrate.js, section 6).
  },

  // ── Data sources (tried in order; all are public market data, no keys) ─────────────────────────
  data: {
    bases: ['https://data-api.binance.vision', 'https://api.binance.com', 'https://api1.binance.com'],
    proxy: 'https://precision-timer-three.vercel.app/api/klines',   // your own Frankfurt proxy as last resort (candles)
    boardEndpoint: 'https://precision-timer-three.vercel.app/api/board',   // …and for the whole board, if the scan's host cannot reach the exchange at all
  },
};
