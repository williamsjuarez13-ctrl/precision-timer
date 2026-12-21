// PrecisionTimer engine — the ISSUED BOOK: what was actually published at each daily close, carried forward one
// close at a time.
//
// Why it exists (audit of 19 Dec 2026, docs/EVIDENCE.md section 12): until v14 the board re-derived "yesterday" by
// replaying history under whatever rules were deployed today, and worded today's action against that replay. When a
// rule changed, the replayed yesterday changed with it. On 3 Dec 2026 the ledger recorded ETH STAY OUT (0%); v14 was
// deployed; its replay now said 3 Dec had been a BUY, so on 4 Dec the ledger recorded ETH 0% with the word SELL — a
// sale of something never issued. A replay answers "what would today's rules have done?". It cannot answer "what did
// we tell the user?". Only a stored record can, so that is what this file keeps:
//
//   • one book: the last close issued, the gate (ON / OFF and the run of ON closes), and per coin the target
//     exposure, the open tranche (entry, stop, since) and since when the target has stood;
//   • the next close is applied TO THAT BOOK through the same single-close transitions the backtest uses
//     (signal.js stepGate / stepCoin) — never recomputed from a replay;
//   • the word for a close (BUY / HOLD / SELL …) compares the new target with the target last ISSUED;
//   • closes are issued in order, each exactly once; a close that was missed is issued late and says so;
//   • where a replay under today's rules disagrees with the book, the book stands and the difference is reported;
//   • the first book is adopted from the published record by an explicit migration, not invented.
//
// Pure functions: the scan (scripts/scan.js) does the file work and the hashing; the page can overlay a book on a
// board computed on demand.
import { DAY } from './series.js';
import { stepGate, stepCoin, actionOf, exposurePath, briefingFor, isFlush } from './signal.js';

export const BOOK_SCHEMA = 1;
const ms = d => Date.parse(d + 'T00:00:00Z'), iso = t => new Date(t).toISOString().slice(0, 10);
export const nextDay = d => iso(ms(d) + DAY);
const idx = (S, day) => { if (!S) return -1; const t = ms(day), i = Math.round((t - S.t[0]) / DAY); return i >= 0 && i < S.n && S.t[i] === t ? i : S.t.indexOf(t); };
const sig6 = x => (x === null || x === undefined ? null : +(+x).toPrecision(6));
const CHANGE = new Set(['BUY', 'ADD', 'TRIM', 'SELL']);
export const isChange = action => CHANGE.has(action);

// The market reading of one close, from a board built for that close (null = the market state is unknown).
// A reading that is not decisive (a fact that matters could not be measured — regime.js) is unknown too.
export const readingOf = market => (market && market.trend !== null && market.trend !== undefined && market.components && market.decisive !== false
  ? { trend: market.trend, full: 3, above200: !!market.components.btcAbove200 } : null);

// The readings of the closes a board covers: the board's own close from its market state, earlier closes from its
// 180-day history (rebuilt from the candles available now — which is why a close issued from it is marked late).
function readingsOf(board, btc) {
  const hist = new Map((board.market.history || []).map(h => [h.day, h]));
  const reading = day => { if (day === board.asOf) return readingOf(board.market);
    const h = hist.get(day), i = idx(btc, day); return h && h.trend !== null && h.trend !== undefined && i >= 0 ? { trend: h.trend, full: 3, above200: btc.c[i] > btc.e200[i] } : null; };
  const gateAt = t => { const h = hist.get(iso(t)); return h ? (h.gateKnown === false ? null : h.gate === 'ON') : null; };
  return { reading, gateAt, first: (board.market.history || [])[0] || null };
}

// Advance the book by ONE close.
//   book     the book as it stands (its .day is the close before `day`)
//   reading  { trend, full, above200 } for `day`, or null when unknown (the gate holds, the ON run is broken)
//   coins    { SYM: series } — closed daily candles; the bar for `day` must be in it
//   C, R     config.signal.capitulation, config.regime
//   meta     provenance stored with the close (versions, hashes, issuedAt, late …)
// → { book, changes: [{ sym, action, from, to }], events: [...] }, or null if `day` is not after the book's day
// (a close is never issued twice). A gap is refused: issue every close in order.
export function issueClose(book, { day, reading, coins, C, R, meta = {} }) {
  if (!book || !book.day) throw new Error('no issued book — adopt one explicitly (bootstrapBook)');
  if (day <= book.day) return null;
  if (ms(day) - ms(book.day) !== DAY) throw new Error(`cannot issue ${day} on top of ${book.day}: every close is issued in order`);
  const gate = stepGate(book.gate, reading, R), out = {}, changes = [], events = [];
  for (const sym of Object.keys(coins)) {
    const S = coins[sym], i = idx(S, day), prev = book.coins[sym] || { exposure: 0, mode: 'cash', cap: null, since: null, sincePrice: null };
    if (i < 1) {   // no candle for this coin at this close: the target is CARRIED, visibly — not recomputed, not zeroed
      out[sym] = { ...prev, action: actionOf(prev.exposure, prev.exposure), exit: null, close: null, carried: 'no-candle' };
      events.push({ type: 'carried', sym, day, text: `${sym}: no candle for the ${day} close — the target issued before (${Math.round(prev.exposure * 100)}%) is carried, not recomputed` });
      continue;
    }
    // a part-size target with no entry or stop on record (an adoption that could not recover them): stepping it as
    // if nothing were held would word the next close SELL — or buy the same tranche twice. It is carried, loudly,
    // until the gate turns ON (100% needs no tranche) or the record is repaired.
    if (prev.exposure > 1e-9 && prev.exposure < 1 - 1e-9 && !prev.cap && gate.on !== true) {
      out[sym] = { ...prev, action: actionOf(prev.exposure, prev.exposure), exit: null, close: sig6(S.c[i]), carried: 'no-tranche' };
      events.push({ type: 'carried', sym, day, text: `${sym}: ${Math.round(prev.exposure * 100)}% is on record with no entry or stop — the target is carried; the stop and the exit rules cannot be applied to it until the tranche is re-established` });
      continue;
    }
    const s = stepCoin(S, i, gate.on, prev.cap ? { t: ms(prev.cap.since), entry: prev.cap.entry, stop: prev.cap.stop, why: prev.cap.why } : null, C);
    const same = Math.abs(s.x - prev.exposure) < 1e-9, action = actionOf(prev.exposure, s.x);
    out[sym] = { exposure: s.x, action, mode: s.mode, exit: s.exit || null, close: sig6(S.c[i]),
      cap: s.cap ? { since: iso(s.cap.t), entry: sig6(s.cap.entry), stop: sig6(s.cap.stop), why: s.cap.why || 'rsi' } : null,
      since: same && prev.since ? prev.since : day, sincePrice: same && prev.since ? prev.sincePrice : sig6(S.c[i]) };
    if (s.shallow) { out[sym].shallow = true; events.push({ type: 'shallow', sym, day, text: `${sym}: only ${i + 1} candles were available — too few for its 200-day EMA (needs ${C.minBars200}), so the tranche's entry and target-exit conditions were not evaluated at this close; the stop and the time limit were` }); }
    if (!same) changes.push({ sym, action, from: prev.exposure, to: s.x });
  }
  // a coin that was in the book but is no longer briefed keeps its last record, untouched and marked
  for (const sym of Object.keys(book.coins)) if (!(sym in out)) out[sym] = { ...book.coins[sym], action: actionOf(book.coins[sym].exposure, book.coins[sym].exposure), carried: true, close: null };
  return { book: { schema: BOOK_SCHEMA, day, gate: { on: gate.on, streak: gate.streak, known: gate.known }, reading: reading || null, coins: out, meta }, changes, events };
}

// Bring a book up to a board's close: every close after the book's day, in order, each through issueClose. Pure — the
// caller persists the result (the scan) or shows it as provisional (the on-demand endpoint).
//   coins { SYM: series } for the briefed coins;  btc  BTC's series;  metaFor(day, late) → provenance for that close
// → { book, steps: [{ day, late, changes, events, gateFrom, gateTo }] }
export function advanceBook(book, { board, coins, btc, C, R, metaFor = () => ({}) }) {
  const { reading } = readingsOf(board, btc), steps = [];
  for (let d = nextDay(book.day); d <= board.asOf; d = nextDay(d)) {
    const late = d < board.asOf, gateFrom = book.gate.on, r = issueClose(book, { day: d, reading: reading(d), coins, C, R, meta: metaFor(d, late) });
    book = r.book; steps.push({ day: d, late, changes: r.changes, events: r.events, gateFrom, gateTo: book.gate.on, streak: book.gate.streak, known: book.gate.known, coins: book.coins });
  }
  return { book, steps };
}

// The first book: adopt the published record (bootstrapBook), with a replay under the current rules for whatever the
// record does not hold. If the ledger already has the board's close, that close is adopted; otherwise the close before
// it, and the board's close is then issued on top like any other.
export function adoptBook({ lines = [], lastBoard = null, board, coins, btc, C, R, meta = {}, at = null }) {
  const { reading, gateAt, first } = readingsOf(board, btc);
  // adopt AT the newest published close (the replay that fills gaps must describe that same close); with nothing
  // published, at the close before the board's — the board's close is then issued on top like any other
  const pub = lines.filter(l => l.type === 'signal' && l.day <= board.asOf).map(l => l.day).sort().pop() || null, d0 = pub || iso(ms(board.asOf) - DAY);
  let gate = { on: null, streak: 0 }; if (first) for (let d = first.day; d <= d0; d = nextDay(d)) gate = stepGate(gate, reading(d), R);
  const rep = {}; for (const [sym, S] of Object.entries(coins)) { const i = idx(S, d0); rep[sym] = S && i >= 202 ? replayCoin(S, exposurePath(S, gateAt, Math.max(201, S.n - 180), C), i) : null; }
  return bootstrapBook({ lines, lastBoard, replay: { day: d0, gate, coins: rep }, coins, C, meta, at });
}

// The "what would change it" list for an ISSUED state (the replay's own list describes the replay's state).
export const nextFor = (board, coins, C, R) => (sym, b) => {
  const S = coins[sym], i = idx(S, board.asOf); if (i < 1) return [];
  const p = []; p[i] = { x: b.exposure, mode: b.mode, ...(b.exit ? { exit: b.exit } : {}), ...(b.cap ? { cap: { t: ms(b.cap.since), entry: b.cap.entry, stop: b.cap.stop, why: b.cap.why } } : {}) }; p[i - 1] = { x: b.exposure };
  try { return briefingFor(S, p, i, board.market.gate, board.market.trend, C, R, { above200: board.market.components.btcAbove200, confirm: board.market.confirm }).next.map(n => ({ ...n, level: n.level === undefined ? undefined : sig6(n.level) })); } catch { return []; }
};

// Where there is no ledger to write (the on-demand endpoint): put the PUBLISHED book on a freshly built board.
//   • the book covers the board's close            → the board shows what was issued (source 'issued');
//   • the book is older and the candles are here   → the closes in between are stepped from the book, exactly as the
//     scan will step them, and shown as PROVISIONAL: nothing is issued until the scan logs it;
//   • no book could be read                        → board.issued = null: the board is a replay and must say so.
export function overlayBook(board, file, { coins = null, btc = null, C, R } = {}) {
  const book = file && file.book && file.book.day ? file.book : null;
  if (!book) { board.issued = null; return board; }
  if (book.day === board.asOf) { applyIssued(board, book, coins ? { nextOf: nextFor(board, coins, C, R) } : {}); if (board.issued && file.decision && file.decision.day === book.day) Object.assign(board.issued, { universeHash: file.decision.universeHash, inputHash: file.decision.inputHash, firstPublishedAt: file.decision.firstPublishedAt }); return board; }
  if (book.day < board.asOf && coins && btc) {
    try { const adv = advanceBook(book, { board, coins, btc, C, R, metaFor: (d, late) => ({ provisional: true, late }) });
      applyIssued(board, adv.book, { nextOf: nextFor(board, coins, C, R), source: 'provisional' });
      if (board.issued) Object.assign(board.issued, { lastIssued: book.day, pending: adv.steps.map(x => x.day), notes: adv.steps.flatMap(x => x.events.map(e => e.text)) });
      return board; } catch (e) { board.issued = { day: book.day, source: 'behind', error: String(e && e.message || e) }; return board; }
  }
  board.issued = { day: book.day, source: 'behind' };
  return board;
}

// What a replay under the CURRENT rules says for one close, in the book's own shape — used to adopt the first book
// and, every day, to report where replay and book disagree. path = exposurePath() result, i = index of `day`.
export function replayCoin(S, path, i) {
  const p = path[i]; if (!p) return null;
  let k = i; while (k > 0 && path[k - 1] && Math.abs(path[k - 1].x - p.x) < 1e-9) k--;
  return { exposure: p.x, mode: p.mode, exit: p.exit || null, close: sig6(S.c[i]), since: iso(S.t[k]), sincePrice: sig6(S.c[k]),
    cap: p.cap ? { since: iso(p.cap.t), entry: sig6(p.cap.entry), stop: sig6(p.cap.stop), why: p.cap.why || 'rsi' } : null };
}

// MIGRATION — there is no book yet (the first run of an engine that keeps one). Adopt, explicitly and once, what was
// last PUBLISHED, in this order of authority:
//   1. target exposures: the newest 'signal' ledger entry (what the scan froze at that close);
//   2. the gate: the 'market' ledger entry of the same day;
//   3. tranche details (entry, stop, since), from the most direct record that has them:
//        a. the last published board, when it describes that same close and the same exposure;
//        b. the ledger itself: the close at which the published target went to this size, and the close price it
//           published that day — the stop is then recomputed from the candles of that day (the rule is mechanical:
//           the lowest low of the stopLookback days up to the entry), and the note says so;
//        c. today's replay, when it agrees with the published exposure;
//        d. none — the target is carried with no stop (issueClose never steps such a coin as if it were flat).
// With no ledger at all (a fresh install) the replay is the only record there is, and the note says that too.
//   lines      ledger lines so far;  lastBoard  the board.json published before this run (or null)
//   replay     { day, gate: { on, streak }, coins: { SYM: replayCoin() } } under the current rules, for the close before
//              the one about to be issued
// → { book, entry } — entry is the ledger line that records the adoption.
export function bootstrapBook({ lines = [], lastBoard = null, replay, coins: series = {}, C = null, meta = {}, at = null }) {
  const sigs = lines.filter(l => l.type === 'signal' && l.day <= replay.day).sort((a, b) => (a.day < b.day ? -1 : 1)), sig = sigs[sigs.length - 1] || null;
  const notes = [], coins = {};
  if (!sig) {
    for (const [sym, r] of Object.entries(replay.coins)) if (r) coins[sym] = { exposure: r.exposure, action: actionOf(r.exposure, r.exposure), mode: r.mode, exit: null, close: r.close, cap: r.cap, since: r.since, sincePrice: r.sincePrice };
    notes.push('no published signal record exists: the book starts from a replay under the current rules');
    const book = { schema: BOOK_SCHEMA, day: replay.day, gate: { on: replay.gate.on, streak: replay.gate.streak || 0, known: true }, reading: null, coins, meta: { ...meta, adopted: 'replay' } };
    return { book, entry: { type: 'migration', id: `migration|${replay.day}|${meta.engine || 'engine'}`, day: replay.day, at, from: 'nothing published', to: meta, adopted: summarise(book), notes } };
  }
  if (sig.day !== replay.day) notes.push(`the newest published signal is for ${sig.day}; closes after it are issued late, in order`);
  const mk = lines.filter(l => l.type === 'market' && l.day === sig.day)[0] || null;
  const boardOk = lastBoard && lastBoard.asOf === sig.day && lastBoard.signals, sameDay = replay.day === sig.day;
  for (const [sym, exposure, , close] of sig.coins) {
    const pub = boardOk ? lastBoard.signals[sym] : null, rep = sameDay ? replay.coins[sym] : null, mode = exposure >= 1 - 1e-9 ? 'trend' : exposure > 1e-9 ? 'capitulation' : 'cash';
    let cap = null, since = null, sincePrice = null, led = null;
    if (mode === 'capitulation') {
      if (pub && Math.abs(pub.exposure - exposure) < 1e-9 && pub.cap) { cap = { since: pub.cap.since, entry: pub.cap.entry, stop: pub.cap.stop, why: pub.cap.why || 'rsi' }; since = pub.since || pub.cap.since; sincePrice = pub.sincePrice ?? pub.cap.entry; }
      else if ((led = publishedEntry(sigs, sym, exposure)) && (cap = trancheFrom(series[sym], led, C))) { since = led.day; sincePrice = led.close; notes.push(`${sym}: tranche dated from the ledger (bought at the ${led.day} close, ${led.close}); stop ${cap.stop} recomputed from that day's candles — no published board for ${sig.day}`); }
      else if (rep && Math.abs(rep.exposure - exposure) < 1e-9 && rep.cap) { cap = rep.cap; since = rep.since; sincePrice = rep.sincePrice; notes.push(`${sym}: tranche entry and stop taken from today's replay (no published board for ${sig.day}); it agrees with the published ${Math.round(exposure * 100)}%`); }
      else notes.push(`${sym}: published at ${Math.round(exposure * 100)}% but no tranche details could be recovered — it has no stop until it is re-established`);
    } else if (pub && Math.abs(pub.exposure - exposure) < 1e-9) { since = pub.since || null; sincePrice = pub.sincePrice ?? null; }
    else if (rep && Math.abs(rep.exposure - exposure) < 1e-9) { since = rep.since; sincePrice = rep.sincePrice; }
    if (rep && Math.abs(rep.exposure - exposure) > 1e-9) notes.push(`${sym}: published ${Math.round(exposure * 100)}% at ${sig.day}; a replay under the current rules says ${Math.round(rep.exposure * 100)}% — the published figure is adopted`);
    coins[sym] = { exposure, action: actionOf(exposure, exposure), mode, exit: null, close: close ?? null, cap, since, sincePrice };
  }
  const on = mk ? mk.gate === 'ON' : (sameDay ? replay.gate.on : null);
  if (!mk) notes.push('no published market entry for that close: the gate is taken from the replay');
  const streak = boardOk && lastBoard.market && lastBoard.market.confirm ? lastBoard.market.confirm.have || 0 : (sameDay ? replay.gate.streak || 0 : 0);
  const book = { schema: BOOK_SCHEMA, day: sig.day, gate: { on, streak, known: on !== null }, reading: null, coins, meta: { ...meta, adopted: 'published record' } };
  return { book, entry: { type: 'migration', id: `migration|${sig.day}|${meta.engine || 'engine'}`, day: sig.day, at, from: 'ledger entries without version fields (engine 14.0.0 or earlier)', to: meta, adopted: summarise(book), notes } };
}
// The close at which the PUBLISHED record itself went to this exposure — only when the record saw it happen: the
// run of entries at this exposure is unbroken (one per day) and the entry the day before shows another figure.
function publishedEntry(sigs, sym, exposure) {
  const at = j => { const c = sigs[j] && sigs[j].coins.find(x => x[0] === sym); return c ? { day: sigs[j].day, x: c[1], close: c[3] } : null; };
  let j = sigs.length - 1; const last = at(j); if (!last || Math.abs(last.x - exposure) > 1e-9) return null;
  while (j > 0) { const p = at(j - 1); if (!p || ms(sigs[j].day) - ms(p.day) !== DAY) return null; if (Math.abs(p.x - exposure) > 1e-9) return { day: sigs[j].day, close: at(j).close }; j--; }
  return null;   // the run reaches the first entry of the ledger: the purchase predates the record
}
// The tranche for a published entry day: entry = the close the ledger published, stop = the rule's own stop for that day.
function trancheFrom(S, led, C) {
  const i = idx(S, led.day); if (i < 1 || !C || !(led.close > 0)) return null;
  let lo = Infinity; for (let j = Math.max(0, i - C.stopLookback + 1); j <= i; j++) lo = Math.min(lo, S.l[j]);
  const turn = S.rsi[i] !== null && S.rsi[i - 1] !== null && S.rsi[i - 1] <= C.rsi && S.rsi[i] > C.rsi && S.c[i] > S.h[i - 1];
  return Number.isFinite(lo) ? { since: led.day, entry: sig6(led.close), stop: sig6(lo), why: turn ? 'rsi' : isFlush(S, i, C.flush) ? 'flush' : 'rsi' } : null;
}
const summarise = book => ({ day: book.day, gate: book.gate.on === null ? 'unknown' : book.gate.on ? 'ON' : 'OFF', coins: Object.entries(book.coins).map(([sym, c]) => [sym, c.exposure, c.cap ? c.cap.since : null, c.cap ? c.cap.entry : null, c.cap ? c.cap.stop : null]) });

// Where a replay under today's rules and the book disagree at the book's close. Reported, never applied.
export function divergence(book, replayCoins) {
  const out = [];
  for (const [sym, b] of Object.entries(book.coins)) {
    const r = replayCoins[sym]; if (!r || b.carried) continue;
    if (Math.abs(r.exposure - b.exposure) > 1e-9) out.push({ sym, issued: b.exposure, replay: r.exposure, text: `${sym}: issued ${Math.round(b.exposure * 100)}%; a replay under today's rules says ${Math.round(r.exposure * 100)}%${r.cap ? ` (in since ${r.cap.since} at ${r.cap.entry})` : ''} — that was never issued` });
    else if (b.cap && r.cap && (b.cap.since !== r.cap.since || Math.abs(b.cap.stop / r.cap.stop - 1) > 1e-6)) out.push({ sym, issued: b.exposure, replay: r.exposure, text: `${sym}: the issued tranche is from ${b.cap.since} (stop ${b.cap.stop}); a replay under today's rules has it from ${r.cap.since} (stop ${r.cap.stop})` });
  }
  return out;
}

// Put the book on a board: the board's signals and gate become the ISSUED ones; what the replay said is kept beside
// them as board.replay. `nextOf(sym, coin)` (optional) returns the "what would change it" list for the issued state —
// the scan has the candles to work it out; without it the replay's list is kept only where replay and book agree.
export function applyIssued(board, book, { nextOf = null, history = null, source = 'issued' } = {}) {
  if (!book || book.day !== board.asOf) { board.issued = null; return board; }
  // what the replay said: taken once — a board that already carries board.replay (it passed through the on-demand
  // endpoint) keeps it, so a second overlay never mistakes issued figures for the replay's
  const rep = board.replay ? board.replay.signals : {}; if (!board.replay) for (const [sym, s] of Object.entries(board.signals || {})) rep[sym] = { exposure: s.exposure, mode: s.mode, action: s.action, cap: s.cap || null, since: s.since, sincePrice: s.sincePrice };
  const div = divergence(book, rep);
  if (!board.replay) board.replay = { gate: board.market.gate, signals: rep };
  if (book.gate.on !== null) { const g = book.gate.on ? 'ON' : 'OFF'; if (g !== board.market.gate) { board.market.gateDays = null; } board.market.gate = g; }
  board.market.gateKnown = book.gate.known !== false;
  if (board.market.confirm) { const cf = board.market.confirm; cf.have = Math.min(book.gate.streak || 0, cf.need || 1); cf.waiting = book.gate.on !== true && (book.gate.streak || 0) > 0; }
  for (const [sym, s] of Object.entries(board.signals || {})) {
    const b = book.coins[sym]; if (!b) continue;
    const agrees = !div.some(d => d.sym === sym);
    Object.assign(s, { exposure: b.exposure, action: b.action, mode: b.mode, exit: b.exit || null, cap: b.cap || null, changedToday: isChange(b.action), carried: b.carried || false, shallow: !!b.shallow });
    if (b.since) { s.since = b.since; s.sincePrice = b.sincePrice; }
    if (nextOf) s.next = nextOf(sym, b) || []; else if (!agrees) s.next = [];
    if (history && history[sym] && s.history) for (const [day, x] of history[sym]) { const j = s.history.days.indexOf(day); if (j >= 0) s.history.x[j] = x; }
    if (history && history[sym] && history[sym].length && s.history) s.history.issuedFrom = history[sym][0][0];
  }
  board.issued = { day: book.day, source, meta: book.meta || {}, gate: book.gate, divergence: div };
  return board;
}
