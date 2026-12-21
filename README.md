# PrecisionTimer v16 — the measured board

> **v16 (audit of 19 December 2026) changes no rule that decides what to hold.** It changes whether the engine can be
> trusted to say what it said, on time, and to describe its own record: an issued-signal book, a delivery outbox, purged
> validation, an executable paper account, honest probability reporting and a position guard that fails closed.
> What was found, what was done, every test and its result, the migration plan and what is still unresolved:
> [docs/audit/2026-12-19/AUDIT.md](docs/audit/2026-12-19/AUDIT.md). How a rule change earns its place from here on:
> [docs/research/PROTOCOL.md](docs/research/PROTOCOL.md).

v11 replaces the score with things that were measured on six years of history and still held in
the most recent three: a market trend state with an exposure gate, a rank of the top coins, calibrated price ranges and
level-touch probabilities, breakout events filtered by rank — and a ledger that freezes every
forecast and scores it later, so the tool keeps checking itself. Why: [docs/EVIDENCE.md](docs/EVIDENCE.md).

| Page | What it is |
|---|---|
| `/` (`index.html`) | The measured board, opening with the **daily briefing**: BUY / ADD / HOLD / SELL / STAY OUT and a target exposure for each coin in `signal.coins` plus your holdings, what would change it, and that rule's measured record — then the **position guard**: a borrowing position's health factor, liquidation line and what moves it, read from the chain in your browser |
| `/classic.html` | Your v9.3 dashboard with its bugs fixed (v9.4). Zones and intraday view; its score is not validated. |

## Deploy (about 10 minutes)

**1. Upload the files.** Unzip. In GitHub open the repo → **Add file → Upload files** → drag in
everything *inside* the `precision-timer-v11` folder → **Commit changes**. This replaces
`index.html`, `vercel.json` and `package.json`, and adds the rest. Vercel redeploys by itself; the
board works straight away (it computes on demand until step 2 is done).

> The `.github` folder is hidden on a Mac. In Finder press **Cmd + Shift + .** to show it before
> dragging. If it still did not upload, create the two files by hand: **Add file → Create new file**,
> name it `.github/workflows/pt-scan.yml`, paste the contents of that file from the zip, commit;
> repeat for `.github/workflows/pt-calibrate.yml`.

**2. Start the hourly scan.** Repo → **Actions** tab (enable workflows if asked) → **PrecisionTimer
scan** → **Run workflow**. A green tick and a new `pt-data` branch mean it worked; the board's status
chip changes to "hourly scan". From then on it runs every hour by itself.
If the *Publish* step fails with a permission error: **Settings → Actions → General → Workflow
permissions → Read and write permissions → Save**, then run it again.

**3. Alerts on your phone (optional).** In Telegram, message **@BotFather** → `/newbot` → copy the
token. Send your new bot any message, then open
`https://api.telegram.org/bot<TOKEN>/getUpdates` and copy the number after `"chat":{"id":`.
Repo → **Settings → Secrets and variables → Actions → New repository secret**, twice:
`TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`. Without this, alerts still appear on the board.

**4. Make it yours.** Edit `pt.config.js` in GitHub (pencil icon): `holdings`, `track`, and `watch`
— e.g. `{ sym: 'ETH', level: 1450, label: 'Aave liquidation' }` to see, and be alerted on, how
likely that level is to trade.

## What you will get on Telegram

- **Exposure gate ON / OFF** at the daily close, with what followed that state historically.
- **One event digest per day** (ignitions and coils in leaders), each with its measured record and a frozen plan.
- **Watch levels**: crossed, or 30-day touch probability above your threshold.
- **A holding changes rank tier** (confirmed over two closes).
- **A daily summary at 14:00 UTC.** If it stops arriving, the scan is broken — that is its job.
- **Scan failed**, with the reason. The board also shows a red banner and the age of its data.

Every alert is written to `outbox.json` before anything is sent, and each attempt is recorded. Delivered once it is
confirmed; retried if refused; re-sent marked **POSSIBLE DUPLICATE** if an attempt's outcome is unknown; marked
**DELAYED** if it goes out an hour or more after it was decided; given up on, visibly, after six attempts or when it is too
old to act on. The page's "Alerts" chip says whether they are reaching you — or that no channel is set up.

## Position guard

Type a wallet address into the panel under the briefing. The page then reads that wallet's position on the lending
market named in `pt.config.js → position` (Aave v4 on Avalanche) straight from the chain, once a minute while the page
is open, and shows:

- the **health factor** — the market's own figure, checked against the collateral and debt it is made of;
- the **liquidation line** — the prices where it reaches 1.00 if the coins fall together, or one alone — and how often
  a line that far away has traded within 7 and 30 days (the same measured tables as the rest of the board);
- **what one liquidation would take**: debt repaid, collateral taken and the cost, by the market's own formula;
- **what moves the line**: the money to repay, or the collateral to sell, for a health factor of 1.25, 1.5 or 2.

It is read-only: public `eth_call` requests, no wallet connection, nothing signed. The address is kept in that
browser's storage and sent only to the public RPC endpoints in the config — never to this repository, the scan or the
board endpoint. "Forget" removes it. Each browser (phone, laptop) needs it typed once. Do not put the address in
`pt.config.js`: this repository is public.

It is a page, not an alarm: it shows the line when you look and messages nobody when the health factor falls.
How it was checked: [docs/EVIDENCE.md](docs/EVIDENCE.md), section 11.

## Iterating

The rule for every change: *measure it on the later period before it reaches the screen — then let
the live scorecard confirm it.* (The later period is a fair test only for ideas you had before
looking at it; the scorecard is the one test nobody can tune to.)

| To try… | Do this | Then |
|---|---|---|
| a different rank, gate or universe rule | edit `pt.config.js` | Actions → **PrecisionTimer calibrate** → Run workflow; read `model/REPORT.md` |
| a new rank factor | add one line to `FACTORS` in `engine/rank.js`, name it in `pt.config.js` | same |
| a new event | add a detector to `engine/detectors.js` | same — it appears in the report by rank tier; list it under `alerts.events` only if it earns it |
| a forward test of the whole pipeline | `npm run paper -- --from 2026-01-01` (see the header of `scripts/paper-run.js`) | compare the scorecard it prints |

If the “since 2024” rows do not improve, the idea did not work. The calibrate workflow also
runs every Monday so the model never goes stale; the board warns if it is more than 60 days old or
if the config was changed without re-measuring.

## Layout

```
pt.config.js            policy — every tunable rule (the only file you normally edit)
model/model.js          measurements — generated by calibrate, never edited (model.provenance says what it was built from)
model/REPORT.md         the same, readable
engine/                 the maths, shared by the page, the scan, the endpoint and the backtest
  series.js rank.js regime.js detectors.js forecast.js board.js ledger.js live.js data.js
  signal.js indicators.js    the daily signal: gate, half-size capitulation buy (turn or flush day) — one transition per close
  issued.js                  the issued book: what was published at each close, carried forward; replay kept apart
  outbox.js                  alerts: on record before sending, every attempt recorded, delivery health
  paper.js verdict.js        the paper account (executable fills, costs, HALF = fixed units) and what may be concluded from it
  position.js aave4.js       the position guard: the sums, and the read-only chain reader
scripts/calibrate.js    backtest + measurement → model/ (purged train / validation / test)
scripts/scan.js         hourly: board, issued book, ledger, scoring, paper account, alerts → pt-data branch
scripts/deliver.js      sends what is waiting in the outbox (the Action runs it after the data branch is pushed)
scripts/provenance.js   the hashes that tie a ledger line to the engine, rules and model behind it
scripts/paper-run.js    replays the real scan over a past window
api/board.js            on-demand board, with the published book laid over it (issued / provisional / replay)
index.html              the board            classic.html   v9.4
docs/EVIDENCE.md        why each thing is on the page        docs/research/PROTOCOL.md   how a rule change is tested
docs/audit/2026-12-19/  the audit: report, frozen public records with hashes, evidence
test/                   npm test — no look-ahead, parity, issued state, delivery, validation leaks, paper account, guard
tools/patch-classic.mjs every change made to v9.3, as code
```

Data branch (`pt-data`), written by the scan: `board.json` · `issued.json` · `ledger.jsonl` (append-only) ·
`scorecard.json` · `outbox.json` · `alerts.json` · `delivery.json` · `paper.json` · `state.json`.

Local: `npm test`, `npm run scan -- --data-dir data`, `npm run dev` then open
`http://localhost:8787/?data=data`. Needs Node 22.

## Verified, and not

Run here for v16: the 90 tests; calibration on 213,576 coin-days through 18 Dec 2026; the migration rehearsed on the
frozen public record and once against the live record with live data (local copy, nothing published); the scan run end
to end 58 times over real candles from an empty data folder; the page in a headless browser in its issued, replay-only
and delivery-failing states. Details and results: [docs/audit/2026-12-19/AUDIT.md](docs/audit/2026-12-19/AUDIT.md).

**Not run here — first deploy is the test:** the Vercel build of `api/board.js` and `api/klines.js`, the GitHub Actions
workflow on GitHub's runners (scan → publish → deliver → publish), real Telegram delivery (the provider was simulated),
and the first live close on the new engine. After merging, check that the first run is green, that the ledger gained
exactly one `migration` line, and that the page says "Issued record, adopted from the published record".

**Known and not fixed:** GitHub runs the "hourly" scan about 2.5 times a day (28 Nov – 19 Dec 2026: the first scan
after a daily close came a median 4.7 hours later, 16.6 at worst). Alerts and paper fills cannot be earlier than the scan
that decides them. The page itself does not wait: it shows the new close within minutes, marked provisional.

Not financial advice. The board states what has happened historically after conditions like
today's; it cannot know what happens next.
