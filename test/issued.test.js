// The issued book: published state is authoritative (audit of 19 Dec 2026, stage 1).
// Real candles (test/fixtures) and the frozen public ledger (docs/audit/2026-12-19/frozen) are used where the point
// is to reproduce what happened; the synthetic market where the point is the scan's behaviour.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAY, buildSeries } from '../engine/series.js';
import { stepGate, stepCoin, gatePath, exposurePath, actionOf } from '../engine/signal.js';
import { issueClose, bootstrapBook, replayCoin, divergence, applyIssued, nextDay } from '../engine/issued.js';
import { fetchBoard } from '../engine/live.js';
import { runScan, inputHashes } from '../scripts/scan.js';
import config from '../pt.config.js';
import model from '../model/model.js';
import { makeMarket, fakeClient, shallowOk } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = sym => JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures', `${sym.toLowerCase()}-daily-1000-2026-12-18.json`), 'utf8'));   // 1,000 real daily candles, as the live fetch returns
const fixture = sym => buildSeries(sym, raw(sym));
const FROZEN = path.join(ROOT, 'docs/audit/2026-12-19/frozen');
const ledger = () => fs.readFileSync(path.join(FROZEN, 'ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
const ix = (S, day) => S.t.indexOf(Date.parse(day + 'T00:00:00Z'));
const R = config.regime, V13 = { ...config.signal.capitulation, flush: null }, V14 = { ...V13, flush: { drop: 0.10, close: 0.5 } };
const OFF = { trend: 0, full: 3, above200: false }, gateOff = () => false;
const emptyBook = (day, syms) => ({ schema: 1, day, gate: { on: false, streak: 0, known: true }, reading: null, coins: Object.fromEntries(syms.map(s => [s, { exposure: 0, action: 'STAY OUT', mode: 'cash', cap: null, since: null, sincePrice: null }])), meta: {} });
// issue every close from the day after `book.day` through `to`, in order
const run = (book, to, coins, C, reading = OFF) => { const log = []; for (let d = nextDay(book.day); d <= to; d = nextDay(d)) { const r = issueClose(book, { day: d, reading, coins, C, R }); book = r.book; log.push([d, ...Object.entries(book.coins).map(([s, c]) => `${s} ${c.action}`)]); } return { book, log }; };

test('gate: the three-close confirmation needs CONSECUTIVE closes — an unknown close holds the gate and breaks the run', () => {
  const G = { gateOnAt: 2, gateOffAt: 1, bearConfirmDays: 3 }, on = { trend: 2, full: 3, above200: false }, off = { trend: 0, full: 3, above200: false };
  let st = { on: false, streak: 0 }; for (const x of [on, on, null, on]) st = stepGate(st, x, G);
  assert.deepEqual(st, { on: false, streak: 1, known: true }, 'two ON readings, a hole, one ON reading: not three in a row');
  st = stepGate(stepGate(st, on, G), on, G); assert.equal(st.on, true);
  // an unknown close is not an OFF reading: the gate holds, and says it does not know
  assert.deepEqual(stepGate({ on: true, streak: 5 }, null, G), { on: true, streak: 0, known: false });
  assert.deepEqual(stepGate({ on: false, streak: 0 }, undefined, G), { on: false, streak: 0, known: false });
  assert.equal(stepGate({ on: true, streak: 9 }, off, G).on, false, 'a known OFF reading still turns it OFF at once');
  // the replay walks through the same function
  assert.deepEqual(gatePath([on, on, null, on, on, on], G), [false, false, false, false, false, true]);
  assert.deepEqual(gatePath([on, on, on], G), [false, false, true]);
});

test('one transition for replay and live: stepping close by close gives exactly the replayed path, on the real candles', () => {
  for (const sym of ['BTC', 'ETH']) for (const C of [V13, V14]) {
    const S = fixture(sym), gate = t => (t < Date.UTC(2026, 9, 22) ? true : false), path = exposurePath(S, gate, 201, C);
    let cap = null; for (let i = 201; i < S.n; i++) { const s = stepCoin(S, i, gate(S.t[i]), cap, C); cap = s.cap || null; assert.equal(s.x, path[i].x, `${sym} ${new Date(S.t[i]).toISOString().slice(0, 10)}`); assert.equal(s.mode, path[i].mode); }
  }
  // the facts of December 2026, as the candles give them
  const E = fixture('ETH'), B = fixture('BTC'), pe = exposurePath(E, gateOff, 201, V13), pb = exposurePath(B, gateOff, 201, V13), i9 = ix(E, '2026-12-09');
  assert.deepEqual([pe[i9 - 1].x, pe[i9].x, pe[i9].cap.why, pe[i9].cap.entry, pe[i9].cap.stop], [0, 0.5, 'rsi', 1510.15, 1243.2]);
  assert.deepEqual([pb[ix(B, '2026-12-09')].x, pb[ix(B, '2026-12-09')].cap.entry, pb[ix(B, '2026-12-09')].cap.stop], [0.5, 50433.05, 40832.87]);
  assert.equal(pe[E.n - 1].x, 0.5, 'still held at the 18 Dec close: the retest of 16 Dec did not close under the stop');
});

test('3–4 Dec 2026, reproduced: the replay turns a STAY OUT into a SELL; the book cannot', () => {
  const E = fixture('ETH'), L = ledger(), pub = day => L.find(l => l.type === 'signal' && l.day === day).coins.find(c => c[0] === 'ETH');
  // what was published (frozen ledger): 0% STAY OUT at the 3 Dec close, then 0% with the word SELL at the 4 Dec close
  assert.deepEqual(pub('2026-12-03').slice(1, 3), [0, 'STAY OUT']); assert.deepEqual(pub('2026-12-04').slice(1, 3), [0, 'SELL']);
  // the mechanism: under v13 the 3 Dec close buys nothing; v14's replay says it was a flush-day BUY, stopped out on 4 Dec
  const i3 = ix(E, '2026-12-03'), p13 = exposurePath(E, gateOff, 201, V13), p14 = exposurePath(E, gateOff, 201, V14);
  assert.equal(p13[i3].x, 0); assert.deepEqual([p14[i3].x, p14[i3].cap.why, p14[i3].cap.entry, p14[i3].cap.stop], [0.5, 'flush', 1614.46, 1480]);
  assert.deepEqual([p14[i3 + 1].x, p14[i3 + 1].exit], [0, 'stop']);
  assert.equal(actionOf(p14[i3].x, p14[i3 + 1].x), 'SELL', 'today\'s replay of yesterday against today\'s replay of today: the published word');
  // the book: v13 issues 3 Dec; v14 is deployed; 4 Dec is applied to what was ISSUED, under v14
  const at3 = run(emptyBook('2026-12-01', ['ETH']), '2026-12-03', { ETH: E }, V13);
  assert.deepEqual(at3.log.map(x => x[1]), ['ETH STAY OUT', 'ETH STAY OUT']);
  const r4 = issueClose(at3.book, { day: '2026-12-04', reading: OFF, coins: { ETH: E }, C: V14, R });
  assert.deepEqual([r4.book.coins.ETH.exposure, r4.book.coins.ETH.action, r4.changes.length], [0, 'STAY OUT', 0], 'nothing was issued, so there is nothing to sell');
  // and the difference is reported, not applied: at the 3 Dec close the v14 replay holds a tranche the book never issued
  const d = divergence(at3.book, { ETH: replayCoin(E, p14, i3) });
  assert.equal(d.length, 1); assert.deepEqual([d[0].sym, d[0].issued, d[0].replay], ['ETH', 0, 0.5]); assert.match(d[0].text, /never issued/);
  // carried on under v14 to the 9 Dec turn: one BUY, on the day the ledger has it
  const on = run(r4.book, '2026-12-10', { ETH: E }, V14);
  assert.deepEqual(on.log.filter(x => !/STAY OUT|HOLD HALF/.test(x[1])), [['2026-12-09', 'ETH BUY']]);
  assert.deepEqual(pub('2026-12-09').slice(1, 3), [0.5, 'BUY']);
});

test('migration: deploying during an open tranche adopts the published targets, explicitly — and re-issues nothing', () => {
  const E = fixture('ETH'), B = fixture('BTC'), coins = { BTC: B, ETH: E }, C = config.signal.capitulation;
  const rep = day => ({ day, gate: { on: false, streak: 0 }, coins: Object.fromEntries(Object.entries(coins).map(([s, S]) => [s, replayCoin(S, exposurePath(S, gateOff, 201, C), ix(S, day))])) });
  // (a) from the ledger alone (no board on record for that close): exposures are the ledger's, tranche details the replay's — and it says so
  const L17 = ledger().filter(l => !l.day || l.day <= '2026-12-17'), a = bootstrapBook({ lines: L17, lastBoard: null, replay: rep('2026-12-17'), meta: { engine: 'test' }, at: '2026-12-18T00:10:00.000Z' });
  assert.equal(a.book.day, '2026-12-17'); assert.equal(a.book.gate.on, false);
  assert.deepEqual(a.book.coins.ETH, { exposure: 0.5, action: 'HOLD HALF', mode: 'capitulation', exit: null, close: 1437.69, cap: { since: '2026-12-09', entry: 1510.15, stop: 1243.2, why: 'rsi' }, since: '2026-12-09', sincePrice: 1510.15 });
  assert.deepEqual([a.book.coins.BTC.exposure, a.book.coins.BTC.cap.entry, a.book.coins.BTC.cap.stop], [0.5, 50433.1, 40832.9].map((x, k) => (k ? a.book.coins.BTC.cap[k === 1 ? 'entry' : 'stop'] : x)));
  assert.equal(a.book.coins.LINK.exposure, 0); assert.equal(a.book.coins.LINK.cap, null);
  assert.equal(a.entry.type, 'migration'); assert.equal(a.entry.id, 'migration|2026-12-17|test'); assert.ok(a.entry.notes.some(n => /ETH: tranche entry and stop taken from today's replay/.test(n)));
  // the next close on top of it: HOLD HALF, no second BUY, the stop unchanged
  const n = issueClose(a.book, { day: '2026-12-18', reading: OFF, coins, C, R });
  assert.deepEqual([n.book.coins.ETH.action, n.book.coins.ETH.exposure, n.book.coins.ETH.cap.stop, n.changes.length], ['HOLD HALF', 0.5, 1243.2, 0]);
  // (b) with the published board for that close: the tranche details are the PUBLISHED ones, no replay involved
  const board = JSON.parse(fs.readFileSync(path.join(FROZEN, 'board.json'), 'utf8')), b = bootstrapBook({ lines: ledger(), lastBoard: board, replay: rep('2026-12-18'), meta: { engine: 'test' } });
  assert.equal(b.book.day, '2026-12-18'); assert.deepEqual(b.book.coins.ETH.cap, { since: '2026-12-09', entry: 1510.15, stop: 1243.2, why: 'rsi' }); assert.ok(!b.entry.notes.some(n => /replay/.test(n)));
  // (c) a published exposure the replay disagrees with: the published one is adopted and the difference written down
  const odd = ledger().map(l => (l.type === 'signal' && l.day === '2026-12-18' ? { ...l, coins: l.coins.map(c => (c[0] === 'ETH' ? ['ETH', 0, 'STAY OUT', c[3]] : c)) } : l));
  const c = bootstrapBook({ lines: odd, lastBoard: null, replay: rep('2026-12-18'), meta: { engine: 'test' } });
  assert.equal(c.book.coins.ETH.exposure, 0); assert.ok(c.entry.notes.some(n => /ETH: published 0% at 2026-12-18; a replay under the current rules says 50% — the published figure is adopted/.test(n)));
  // (d) nothing published at all: the replay is the only record, and the entry says so
  const f = bootstrapBook({ lines: [], lastBoard: null, replay: rep('2026-12-18'), meta: { engine: 'test' } }); assert.equal(f.entry.from, 'nothing published'); assert.equal(f.book.coins.ETH.exposure, 0.5);
});

test('closes are issued in order, once; a missing candle carries the target; an unknown market holds the gate', () => {
  const E = fixture('ETH'), B = fixture('BTC'), base = run(emptyBook('2026-12-01', ['BTC', 'ETH']), '2026-12-10', { BTC: B, ETH: E }, V13).book;
  assert.equal(issueClose(base, { day: '2026-12-10', reading: OFF, coins: { ETH: E }, C: V13, R }), null, 'never twice');
  assert.equal(issueClose(base, { day: '2026-12-05', reading: OFF, coins: { ETH: E }, C: V13, R }), null);
  assert.throws(() => issueClose(base, { day: '2026-12-13', reading: OFF, coins: { ETH: E }, C: V13, R }), /every close is issued in order/);
  assert.throws(() => issueClose(null, { day: '2026-12-13', reading: OFF, coins: {}, C: V13, R }), /adopt one explicitly/);
  // a scanner that was down from 11 to 17 Dec issues each missed close when it comes back, and ends where a daily one does
  const late = run(base, '2026-12-18', { BTC: B, ETH: E }, V13); assert.equal(late.log.length, 8); assert.equal(late.book.day, '2026-12-18'); assert.equal(late.book.coins.ETH.since, '2026-12-09');
  // BTC's candle for the close is missing: its issued target is carried and flagged; ETH is decided as usual
  const cut = buildSeries('BTC', raw('BTC').filter(b => b[0] < Date.parse('2026-12-11T00:00:00Z')));
  const c = issueClose(base, { day: '2026-12-11', reading: OFF, coins: { BTC: cut, ETH: E }, C: V13, R });
  assert.deepEqual([c.book.coins.BTC.action, c.book.coins.BTC.cap.stop], ['HOLD HALF', base.coins.BTC.cap.stop]);
  assert.deepEqual([c.book.coins.BTC.exposure, c.book.coins.BTC.carried], [0.5, 'no-candle']);
  assert.equal(c.events.length, 1); assert.match(c.events[0].text, /BTC: no candle for the 2026-12-11 close — the target issued before \(50%\) is carried/); assert.equal(c.book.coins.ETH.carried, undefined);
  // market state unknown at a close: the gate is not switched OFF by silence
  const onBook = { ...base, gate: { on: true, streak: 4, known: true }, coins: { ETH: { exposure: 1, action: 'HOLD', mode: 'trend', cap: null, since: '2026-12-01', sincePrice: 1 } } };
  const u = issueClose(onBook, { day: '2026-12-11', reading: null, coins: { ETH: E }, C: V13, R });
  assert.deepEqual(u.book.gate, { on: true, streak: 0, known: false }); assert.deepEqual([u.book.coins.ETH.exposure, u.book.coins.ETH.action], [1, 'HOLD']);
});

test('applyIssued: the board shows what was issued; the replay is kept beside it and never overrides', () => {
  const book = { day: '2026-12-04', gate: { on: false, streak: 0, known: true }, coins: { ETH: { exposure: 0, action: 'STAY OUT', mode: 'cash', cap: null, since: '2026-10-22', sincePrice: 2100, exit: null } }, meta: { engine: 'x' } };
  const mk = () => ({ asOf: '2026-12-04', market: { gate: 'OFF', trend: 0 }, signals: { ETH: { exposure: 0, action: 'SELL', mode: 'cash', exit: 'stop', changedToday: true, cap: null, since: '2026-12-04', sincePrice: 1414.43, next: [{ to: 0.5, when: 'x' }], history: { days: ['2026-12-03', '2026-12-04'], close: [1614.46, 1414.43], x: [0.5, 0] } } } });
  const b = applyIssued(mk(), book, { history: { ETH: [['2026-12-03', 0], ['2026-12-04', 0]] } });
  assert.deepEqual([b.signals.ETH.action, b.signals.ETH.changedToday, b.signals.ETH.since, b.signals.ETH.exit], ['STAY OUT', false, '2026-10-22', null]);
  assert.deepEqual(b.signals.ETH.history.x, [0, 0], 'the chart shades what was published, not what the replay now says'); assert.equal(b.signals.ETH.history.issuedFrom, '2026-12-03');
  assert.equal(b.replay.signals.ETH.action, 'SELL'); assert.equal(b.issued.source, 'issued'); assert.equal(b.issued.divergence.length, 0);
  // a book for another close is not put on this board: the board then says it is a replay
  const other = applyIssued(mk(), { ...book, day: '2026-12-03' }); assert.equal(other.issued, null); assert.equal(other.signals.ETH.action, 'SELL');
});

/* ───────── the scan: frozen universe, corrections, late issue — on the synthetic market ───────── */
const END = Date.UTC(2026, 10, 9);
const setup = () => { const market = makeMarket({ coins: 45, days: 500 }), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-issued-')), client = fakeClient(market);
  const cfg = { ...config, universe: { ...config.universe, size: 20, candidates: 24 }, holdings: ['ETH', 'C03'], track: ['BTC', 'ETH'], watch: [], signal: { ...config.signal, coins: ['BTC', 'ETH', 'C03'] }, alerts: { ...config.alerts, heartbeatHourUTC: undefined } };
  const scan = async (now, c = client) => { c.now = now; return runScan({ client: c, now, dataDir: dir, config: shallowOk(cfg), model }); };
  const read = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), lines = () => fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return { market, dir, client, cfg, scan, read, lines }; };

test('scan: one decision per close — a later scan with a different volume ranking changes nothing that was issued', async () => {
  const T = setup(), now = END + DAY + 600e3; await T.scan(now - DAY); const out1 = await T.scan(now);
  const issued1 = T.read('issued.json'), board1 = T.read('board.json'), ledger1 = fs.readFileSync(path.join(T.dir, 'ledger.jsonl'), 'utf8');
  assert.equal(out1.issued, '2026-11-09'); assert.equal(issued1.book.day, '2026-11-09'); assert.equal(issued1.decision.candidates.length >= 20, true); assert.equal(board1.issued.source, 'issued');
  // six hours later the 24-hour volume ranking has turned over completely
  const flipped = Object.create(T.client); flipped.tickers = async function () { const t = await T.client.tickers.call(this); const max = Math.max(...t.map(x => x.quoteVolume)); return t.map(x => ({ ...x, quoteVolume: max * 1.5 - x.quoteVolume })); };
  // the test bites: left to today's ranking, the board for the SAME close would be built from other coins
  flipped.now = now + 6 * 3600e3; const loose = await fetchBoard({ client: flipped, now: now + 6 * 3600e3, config: shallowOk(T.cfg), model });
  assert.notDeepEqual(loose.board.rows.map(r => r.sym).sort(), board1.rows.map(r => r.sym).sort());
  const out2 = await T.scan(now + 6 * 3600e3, flipped), issued2 = T.read('issued.json'), board2 = T.read('board.json');
  assert.equal(out2.frozenUniverse, true); assert.deepEqual(issued2, issued1, 'book, candidate set and input hash: unchanged');
  assert.equal(fs.readFileSync(path.join(T.dir, 'ledger.jsonl'), 'utf8'), ledger1, 'the ledger is byte-for-byte the same');
  assert.deepEqual(board2.rows.map(r => r.sym).sort(), board1.rows.map(r => r.sym).sort());
  assert.deepEqual([board2.market.trend, board2.market.gate, board2.market.breadth50, board2.market.members], [board1.market.trend, board1.market.gate, board1.market.breadth50, board1.market.members]);
  assert.deepEqual(Object.fromEntries(Object.entries(board2.signals).map(([k, s]) => [k, [s.exposure, s.action]])), Object.fromEntries(Object.entries(board1.signals).map(([k, s]) => [k, [s.exposure, s.action]])));
  // every ledger line of the new close says which engine, rules and model produced it, and when it was published
  const L = T.lines().filter(l => l.day === '2026-11-09' && l.type !== 'score'); assert.ok(L.length > 4 && L.every(l => /^\d+\.\d+\.\d+\|[0-9a-f]{8}\|[0-9a-f]{8}$/.test(l.v) && l.at));
  const sig = L.find(l => l.type === 'signal'); assert.equal(sig.issued, true); assert.equal(sig.late, false); assert.equal(sig.inputHash, issued1.decision.inputHash); assert.equal(sig.coins[0].length, 8);
});

test('scan: a candle corrected after the decision is a logged correction — once — and the decision stands', async () => {
  const T = setup(), now = END + 600e3; await T.scan(now - DAY); await T.scan(now);   // the close of 8 Nov is decided
  const issued1 = T.read('issued.json'), n1 = T.lines().length, member = issued1.decision.universe.find(s => s !== 'BTC' && s !== 'ETH');
  const bars = T.market.get(member), k = bars.length - 120; bars[k] = [bars[k][0], bars[k][1], bars[k][2] * 1.3, bars[k][3], bars[k][4] * 1.25, bars[k][5], bars[k][6]];   // the exchange revises an old candle
  await T.scan(now + 3600e3); const L2 = T.lines(), corr = L2.filter(l => l.type === 'correction');
  assert.equal(corr.length, 1); assert.deepEqual(corr[0].symbols, [member]); assert.equal(corr[0].was, issued1.decision.inputHash); assert.match(corr[0].text, /the issued decision stands/);
  assert.equal(L2.length, n1 + 1); assert.deepEqual(T.read('issued.json').book, issued1.book); assert.equal(T.read('issued.json').decision.inputHash, issued1.decision.inputHash, 'the record of what was decided is not rewritten');
  assert.equal(T.read('board.json').issued.corrections, 1);
  await T.scan(now + 2 * 3600e3); assert.equal(T.lines().filter(l => l.type === 'correction').length, 1, 'the same correction is not logged twice');
  // the hash is of closed candles only, and only those up to the decision's close
  const S = [buildSeries('X', bars)], h = inputHashes(S, ['X'], '2026-11-09'); assert.equal(h.per.X, inputHashes(S, ['X'], '2026-11-09').per.X); assert.notEqual(h.per.X, inputHashes(S, ['X'], '2026-11-08').per.X);
  // the next close is decided on the candles as they then are, on top of the book as issued
  const out = await T.scan(now + DAY); assert.equal(out.issued, '2026-11-09'); assert.equal(T.read('issued.json').decision.day, '2026-11-09');
  assert.notEqual(T.read('issued.json').decision.inputHash, issued1.decision.inputHash);
});

test('scan: a scanner that missed closes issues them late, in order, flagged — and a restart re-issues nothing', async () => {
  const T = setup(), now = END + DAY + 600e3; await T.scan(now - 4 * DAY);
  const out = await T.scan(now), L = T.lines(), sig = L.filter(l => l.type === 'signal').sort((a, b) => (a.day < b.day ? -1 : 1));   // three closes went by with no scan
  assert.deepEqual(sig.map(l => [l.day, !!l.late]), [['2026-11-05', false], ['2026-11-06', true], ['2026-11-07', true], ['2026-11-08', true], ['2026-11-09', false]]);
  assert.equal(out.issued, '2026-11-09'); assert.equal(new Set(L.filter(l => l.id).map(l => l.id)).size, L.filter(l => l.id).length);
  assert.equal(L.filter(l => l.type === 'market').length, 2, 'forecasts are frozen only for closes that were actually scanned');
  assert.equal(L.filter(l => l.type === 'migration').length, 1, 'the book was adopted once, on the first run');
  // the words are consistent along the issued path: each close's word compares it with the close issued before
  for (let j = 1; j < sig.length; j++) for (const c of sig[j].coins) { const p = sig[j - 1].coins.find(x => x[0] === c[0]); assert.equal(c[2], actionOf(p[1], c[1]), `${sig[j].day} ${c[0]}`); }
  const before = fs.readFileSync(path.join(T.dir, 'ledger.jsonl'), 'utf8'), book = T.read('issued.json');
  await T.scan(now + 60e3); await T.scan(now + 3600e3);
  assert.equal(fs.readFileSync(path.join(T.dir, 'ledger.jsonl'), 'utf8'), before); assert.deepEqual(T.read('issued.json'), book);
});

/* ───────── unknown is not OFF; the on-demand endpoint; provisional closes ───────── */
import { marketState } from '../engine/regime.js';
import { overlayBook, readingOf } from '../engine/issued.js';

test('market state: a fact that could not be measured is unknown — and only matters when it could change the gate', () => {
  const feats = (n, above) => Array.from({ length: n }, (_, j) => ({ above50: j < above, above200: false, rsi: 40 }));
  const down = { above200: false, chg30: -5, v200: -30 }, mixed = { above200: false, chg30: 3, v200: -30 }, up = { above200: true, chg30: 3, v200: 5 };
  // everything measured: known, decisive
  let m = marketState(mixed, feats(30, 14), R); assert.deepEqual([m.trend, m.known.breadthOk, m.decisive, m.components.breadthOk], [1, true, true, false]);
  // four coins did not load: 14 of 34 … 18 of 34 straddles 50% — the breadth fact is unknown
  m = marketState(mixed, feats(30, 14), R, { missing: 4 }); assert.deepEqual([m.known.breadthOk, m.decisive, m.missing], [false, false, 4]);
  assert.equal(readingOf({ ...m }), null, 'one BTC fact true and breadth unknown: the reading could be ON or OFF, so it is neither');
  // the same hole when BTC settles it either way: decisive, whatever the missing coins would have said
  assert.equal(marketState(down, feats(30, 14), R, { missing: 4 }).decisive, true); assert.equal(marketState(up, feats(30, 14), R, { missing: 4 }).decisive, true);
  assert.deepEqual(readingOf(marketState(down, feats(30, 14), R, { missing: 4 })), { trend: 0, full: 3, above200: false });
  // missing coins that cannot reach the threshold do not make it unknown: 9 of 56, 20 missing → at most 29 of 76
  assert.equal(marketState(mixed, feats(56, 9), R, { missing: 20 }).known.breadthOk, true);
  // too few coins measured: unknown; BTC itself missing: unknown
  assert.deepEqual([marketState(mixed, feats(12, 12), R).known.breadthOk, marketState(mixed, feats(12, 12), R).decisive], [false, false]);
  assert.deepEqual([marketState(null, feats(30, 20), R).known.btcAbove200, marketState(null, feats(30, 20), R).decisive], [false, false]);
  // and the gate, handed such a reading, holds: ON stays ON, the count of ON closes starts again
  assert.deepEqual(stepGate({ on: true, streak: 2 }, readingOf(marketState(mixed, feats(30, 14), R, { missing: 4 })), R), { on: true, streak: 0, known: false });
});

test('live fetch: coins that fail to load are counted, and the board carries whether its reading is decisive', async () => {
  const market = makeMarket({ coins: 45, days: 500 }), cfg = { ...config, universe: { ...config.universe, size: 20, candidates: 24 }, holdings: ['ETH'], track: ['BTC', 'ETH'], watch: [], signal: { ...config.signal, coins: ['BTC', 'ETH'] } };
  const ok = fakeClient(market); ok.now = END + DAY + 600e3; const a = await fetchBoard({ client: ok, now: ok.now, config: shallowOk(cfg), model });
  assert.deepEqual([a.board.market.missing, a.board.market.decisive], [0, true]);
  const lost = a.candidates.filter(s => s !== 'BTC' && s !== 'ETH').slice(0, 3), bad = fakeClient(market, { failing: new Set(lost) }); bad.now = ok.now;
  const b = await fetchBoard({ client: bad, now: bad.now, config: shallowOk(cfg), model });
  assert.equal(b.board.market.missing, 3); assert.equal(typeof b.board.market.decisive, 'boolean'); assert.equal(b.board.market.known.btcAbove200, true);
  assert.equal(readingOf(b.board.market) === null, !b.board.market.decisive);
});

test('on-demand board: shows the issued record; steps an un-issued close from the book, provisionally; says replay when there is no book', () => {
  const E = fixture('ETH'), i4 = ix(E, '2026-12-04'), p14 = exposurePath(E, gateOff, 201, V14);
  // a board for the 4 Dec close as the stateless replay builds it under v14: ETH "SELL" (of the 3 Dec flush buy that was never issued)
  const mk = () => ({ asOf: '2026-12-04', market: { gate: 'OFF', trend: 0, decisive: true, components: { btcAbove200: false }, confirm: { need: 3, have: 0, waiting: false }, history: [] },
    signals: { ETH: { exposure: p14[i4].x, action: actionOf(p14[i4 - 1].x, p14[i4].x), mode: p14[i4].mode, exit: p14[i4].exit, changedToday: true, cap: null, since: '2026-12-04', sincePrice: 1414.43, next: [] } } });
  assert.equal(mk().signals.ETH.action, 'SELL');
  const book3 = run(emptyBook('2026-12-01', ['ETH']), '2026-12-03', { ETH: E }, V13).book;
  // the scan has issued 3 Dec only: the endpoint steps 4 Dec from that book — nothing was held, so nothing is sold
  const prov = overlayBook(mk(), { book: book3 }, { coins: { ETH: E }, btc: fixture('BTC'), C: V14, R });
  assert.deepEqual([prov.issued.source, prov.issued.lastIssued, prov.issued.pending], ['provisional', '2026-12-03', ['2026-12-04']]);
  assert.deepEqual([prov.signals.ETH.action, prov.signals.ETH.exposure, prov.signals.ETH.changedToday], ['STAY OUT', 0, false]); assert.equal(prov.replay.signals.ETH.action, 'SELL');
  // once the scan has issued 4 Dec, the endpoint shows exactly that
  const book4 = issueClose(book3, { day: '2026-12-04', reading: OFF, coins: { ETH: E }, C: V14, R }).book, iss = overlayBook(mk(), { book: book4, decision: { day: '2026-12-04', inputHash: 'abc', universeHash: 'u', firstPublishedAt: '2026-12-05T00:07:00.000Z' } }, { coins: { ETH: E }, btc: fixture('BTC'), C: V14, R });
  assert.deepEqual([iss.issued.source, iss.signals.ETH.action, iss.issued.inputHash, iss.issued.firstPublishedAt], ['issued', 'STAY OUT', 'abc', '2026-12-05T00:07:00.000Z']);
  // no book to read: the board is a replay and is marked as one; a book that cannot be stepped is marked behind
  assert.equal(overlayBook(mk(), null, {}).issued, null); assert.equal(overlayBook(mk(), null, {}).signals.ETH.action, 'SELL');
  assert.deepEqual(overlayBook(mk(), { book: book3 }, {}).issued, { day: '2026-12-03', source: 'behind' });
  // a board that already carries its replay (it came through the endpoint) is not double-counted by a second overlay
  const twice = overlayBook(prov, { book: book4 }, { coins: { ETH: E }, btc: fixture('BTC'), C: V14, R }); assert.equal(twice.replay.signals.ETH.action, 'SELL'); assert.equal(twice.issued.source, 'issued');
});

/* ───────── found by rehearsing the migration on the real record (docs/audit/2026-12-19) ───────── */
import { adoptBook, advanceBook } from '../engine/issued.js';

test('migration: an open tranche is dated from the ledger itself; one that cannot be recovered is carried — never sold by default', () => {
  const E = fixture('ETH'), B = fixture('BTC'), coins = { BTC: B, ETH: E }, C = config.signal.capitulation;
  const L16 = ledger().filter(l => !l.day || l.day <= '2026-12-16'), stale = { day: '2026-12-16', gate: { on: false, streak: 0 }, coins: {} };   // a replay that has nothing to say about these coins
  // no board on record and no replay for that close: the ledger dates the purchase, the candles of that day give the rule's stop
  const a = bootstrapBook({ lines: L16, lastBoard: null, replay: stale, coins, C, meta: { engine: 'test' } });
  assert.deepEqual(a.book.coins.ETH.cap, { since: '2026-12-09', entry: 1510.15, stop: 1243.2, why: 'rsi' });
  assert.deepEqual(a.book.coins.BTC.cap, { since: '2026-12-09', entry: 50433.1, stop: 40832.9, why: 'rsi' });
  assert.ok(a.entry.notes.some(n => /ETH: tranche dated from the ledger \(bought at the 2026-12-09 close, 1510\.15\); stop 1243\.2 recomputed from that day's candles/.test(n)));
  assert.deepEqual(run(a.book, '2026-12-18', coins, C).log, [['2026-12-17', 'BTC HOLD HALF', 'ETH HOLD HALF', 'SOL STAY OUT', 'BNB STAY OUT', 'XRP STAY OUT', 'LINK STAY OUT', 'AVAX STAY OUT'], ['2026-12-18', 'BTC HOLD HALF', 'ETH HOLD HALF', 'SOL STAY OUT', 'BNB STAY OUT', 'XRP STAY OUT', 'LINK STAY OUT', 'AVAX STAY OUT']]);
  // nothing to recover it from: the 50% is adopted with no stop, and says so …
  const b = bootstrapBook({ lines: L16, lastBoard: null, replay: stale, meta: { engine: 'test' } });
  assert.equal(b.book.coins.ETH.cap, null); assert.ok(b.entry.notes.some(n => /ETH: published at 50% but no tranche details could be recovered/.test(n)));
  // … and the next close neither sells it (what stepping a tranche-less 50% as "flat" did) nor buys it a second time
  const n = issueClose(b.book, { day: '2026-12-17', reading: OFF, coins, C, R });
  assert.deepEqual([n.book.coins.ETH.exposure, n.book.coins.ETH.action, n.book.coins.ETH.carried, n.changes.length], [0.5, 'HOLD HALF', 'no-tranche', 0]);
  assert.match(n.events.find(e => e.sym === 'ETH').text, /50% is on record with no entry or stop — the target is carried/);
  const g = issueClose(b.book, { day: '2026-12-17', reading: { trend: 3, full: 3, above200: true }, coins, C, R });
  assert.deepEqual([g.book.coins.ETH.exposure, g.book.coins.ETH.action, g.book.coins.ETH.carried], [1, 'ADD', undefined], 'gate ON needs no tranche');
  // a purchase older than the ledger, or behind a hole in it, cannot be dated from it
  const pre = [{ type: 'signal', day: '2026-12-15', coins: [['ETH', 0.5, 'HOLD HALF', 1470]] }, { type: 'signal', day: '2026-12-16', coins: [['ETH', 0.5, 'HOLD HALF', 1437]] }];
  assert.equal(bootstrapBook({ lines: pre, replay: stale, coins, C }).book.coins.ETH.cap, null);
  const hole = [{ type: 'signal', day: '2026-12-08', coins: [['ETH', 0, 'STAY OUT', 1400]] }, { type: 'signal', day: '2026-12-12', coins: [['ETH', 0.5, 'HOLD HALF', 1500]] }];
  assert.equal(bootstrapBook({ lines: hole, replay: { ...stale, day: '2026-12-12' }, coins, C }).book.coins.ETH.cap, null);
});

test('migration: the book is adopted AT the newest published close; the closes after it are then issued in order', () => {
  const E = fixture('ETH'), B = fixture('BTC'), coins = { BTC: B, ETH: E }, C = config.signal.capitulation;
  const day = d => ({ day: d, trend: 0, gate: 'OFF', gateKnown: true, breadth50: 0.15 });
  const board = { asOf: '2026-12-18', market: { trend: 0, decisive: true, components: { btcAbove200: false }, history: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18'].map(day) } };
  const L16 = ledger().filter(l => !l.day || l.day <= '2026-12-16');
  const boot = adoptBook({ lines: L16, lastBoard: null, board, coins, btc: B, C, R, meta: { engine: 'test' } });
  assert.equal(boot.book.day, '2026-12-16', 'not the close before the board\'s: the one the record ends at'); assert.equal(boot.entry.id, 'migration|2026-12-16|test');
  const adv = advanceBook(boot.book, { board, coins, btc: B, C, R });
  assert.deepEqual(adv.steps.map(x => [x.day, x.late, x.changes.length, x.gateTo]), [['2026-12-17', true, 0, false], ['2026-12-18', false, 0, false]]);
  assert.deepEqual([adv.book.coins.BTC.action, adv.book.coins.ETH.action, adv.book.coins.ETH.cap.since], ['HOLD HALF', 'HOLD HALF', '2026-12-09']);
  // with the whole published record (it has the board's close): adopted at that close, nothing left to issue
  const full = adoptBook({ lines: ledger(), lastBoard: null, board, coins, btc: B, C, R, meta: { engine: 'test' } });
  assert.equal(full.book.day, '2026-12-18'); assert.equal(advanceBook(full.book, { board, coins, btc: B, C, R }).steps.length, 0);
  // with nothing published: the close before the board's, from the replay, and the entry says so
  const none = adoptBook({ lines: [], lastBoard: null, board, coins, btc: B, C, R, meta: { engine: 'test' } });
  assert.equal(none.book.day, '2026-12-17'); assert.equal(none.entry.from, 'nothing published');
});

test('time limit: a tranche is sold at the close maxDays after its entry — the same count the briefing shows', async () => {
  const { briefingFor } = await import('../engine/signal.js');
  // a coin that drifts sideways far under its 200-day average: no stop, no target, only the clock
  const n = 140, t0 = Date.UTC(2026, 0, 1), S = { sym: 'BTC', n, t: Array.from({ length: n }, (_, j) => t0 + j * DAY), c: Array(n).fill(100), h: Array(n).fill(101), l: Array(n).fill(99), rsi: Array(n).fill(45), e200: Array(n).fill(150) };
  const C = { ...V13, maxDays: 90, minBars200: 0 }, cap = { t: S.t[10], entry: 100, stop: 90, why: 'rsi' };   // (a 140-day toy series)
  const at = held => stepCoin(S, 10 + held, false, cap, C);
  assert.deepEqual([at(1).x, at(89).x, at(89).exit], [0.5, 0.5, undefined], 'held through day 89');
  assert.deepEqual([at(90).x, at(90).exit], [0, 'time'], 'sold at the close 90 days after the entry close');
  // (the engine before the audit sold one close later, at day 91, while the briefing counted down to zero on day 90)
  const words = held => { const p = []; p[10 + held] = { x: 0.5, mode: 'capitulation', cap }; p[10 + held - 1] = { x: 0.5 }; return briefingFor(S, p, 10 + held, 'OFF', 0, C, R, { above200: false }).next.find(x => /more daily close/.test(x.when)).when; };
  assert.match(words(88), /^2 more daily closes pass without either \(time limit: day 90 after the entry\)$/); assert.match(words(89), /^1 more daily close pass/);
  // the replayed path agrees with the single step
  const path = exposurePath({ ...S, rsi: S.rsi.map((v, j) => (j === 9 ? 25 : j === 10 ? 35 : v)), h: S.h.map((v, j) => (j === 9 ? 99.5 : v)) }, () => false, 2, { ...C, below200: 0.15 });
  assert.deepEqual([path[10].x, path[99].x, path[100].x, path[100].exit], [0.5, 0.5, 0, 'time']);
});
