PrecisionTimer data branch — written by the hourly scan (scripts/scan.js). Do not edit by hand.

- board.json — latest board (its signals and gate are the issued ones; board.replay is what today's rules replayed)
- issued.json — the issued book: the last close decided, the gate, each coin's target and tranche, and the candidate set and input hash of that decision
- ledger.jsonl — every frozen forecast and its score (append-only)
- scorecard.json — the ledger, aggregated
- outbox.json — every alert decided, with each delivery attempt and its outcome
- paper.json — the paper accounts: cash, units, every order and fill (engine/paper.js)
- alerts.json — last 200 alerts as the page lists them (state of delivery included)
- delivery.json — delivery health
- state.json — scan bookkeeping
