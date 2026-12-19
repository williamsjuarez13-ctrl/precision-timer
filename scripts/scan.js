#!/usr/bin/env node
// PrecisionTimer — the hourly scan.
//
//   node scripts/scan.js --data-dir data      (what the GitHub Action runs; `data` is the pt-data branch)
//
// Each run: fetch daily candles for today's most-traded coins → engine.buildBoard() → on a new daily
// close, freeze today's forecasts into the ledger → score every forecast that has matured → work out
// which alerts are due → write board.json / scorecard.json / alerts.json / state.json / ledger.jsonl.
// Telegram is optional (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID); without it alerts still land in
// alerts.json and show on the page — marked "page only", and the page says no channel is configured.
//
// Alerts go through the OUTBOX (engine/outbox.js): each one is written to outbox.json when it is decided, before
// anything else is written and before anything is sent; every attempt is recorded before and after. With --no-deliver
// the scan only decides and writes (the Action then pushes the data branch and runs scripts/deliver.js, so that an
// alert never goes out before the record it refers to is public). Without it, delivery happens here, last.
//
// Failure is loud by design: incomplete data, a stale candle or any exception exits non-zero (the
// Action run goes red), sends a Telegram message if configured, and leaves the previous board in
// place — where the page shows its age.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DAY, buildSeries, splitSegments } from '../engine/series.js';
import { indexAt } from '../engine/board.js';
import { fetchBoard } from '../engine/live.js';
import { entriesFor, scoreDue, scorecard } from '../engine/ledger.js';
import { adoptBook, advanceBook, applyIssued, nextFor } from '../engine/issued.js';
import { emptyOutbox, enqueue, recover, deliver, health, feedOf, markPublished } from '../engine/outbox.js';
import { sha, versionsOf, versionTag } from './provenance.js';
import { PAPER_SCHEMA, PAPER_DEFAULTS, openSet, orderSet, fillSet, markSet, summarySet, noticeTime } from '../engine/paper.js';
import { paperVerdict } from '../engine/verdict.js';
export { versionsOf } from './provenance.js';
import { DETECTORS } from '../engine/detectors.js';
import { makeClient } from '../engine/data.js';

const isoDay = t => new Date(t).toISOString().slice(0, 10);
const pc = (x, d = 0) => (x === null || x === undefined ? '—' : (x * 100).toFixed(d) + '%');
const sg = (x, d = 1) => (x === null || x === undefined ? '—' : (x >= 0 ? '+' : '') + x.toFixed(d) + '%');
export function fmtPrice(p) {
  if (p === null || p === undefined) return '—';
  const a = Math.abs(p);
  return a >= 1000 ? p.toLocaleString('en-US', { maximumFractionDigits: 0 }) : a >= 100 ? p.toFixed(1) : a >= 1 ? p.toFixed(2) : a >= 0.01 ? p.toFixed(4) : p.toPrecision(3);
}
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } };
// A file is replaced whole or not at all: written beside itself, then renamed over the old one.
export const writeAtomic = (f, text) => { const tmp = `${f}.tmp-${process.pid}`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, f); };
// alerts.json = what the page lists: records from before the outbox existed (kept exactly as they were published —
// they say nothing about delivery, and nothing is added to them) followed by the outbox's own feed.
export function writeDelivery(dataDir, box, now, channel) {
  const F = n => path.join(dataDir, n), ids = new Set(box.records.map(r => r.id));
  const legacy = readJson(F('alerts.json'), []).filter(a => !('state' in a) && !ids.has(a.id));
  writeAtomic(F('alerts.json'), JSON.stringify(legacy.concat(feedOf(box)).slice(-200)));
  const h = health(box, now, { channel }); writeAtomic(F('delivery.json'), JSON.stringify(h)); return h;
}
// Send what is due, persisting the outbox around every provider call.
export async function deliverOutbox({ dataDir, notify, now = () => Date.now(), publishedAt = null, log = () => {} }) {
  const f = path.join(dataDir, 'outbox.json'), box = readJson(f, null) || emptyOutbox(), persist = () => writeAtomic(f, JSON.stringify(box));
  const channel = notify ? 'telegram' : 'none';
  recover(box, now()); if (publishedAt) markPublished(box, publishedAt); persist();
  const results = notify ? await deliver(box, { send: notify, persist, now, log }) : [];
  return { results, health: writeDelivery(dataDir, box, now(), channel) };
}
const readLines = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
// Hash of the closed candles behind a decision — per symbol, then one over the list — up to and including `day`.
// The window is the last HASH_BARS candles: every data path returns at least that many (the direct fetch 1,000 for BTC
// and ETH and 420 for the rest, the proxy at most 500), so the same candles hash the same whichever path delivered
// them. `depth` (how many candles each series actually had) is recorded beside the hash, not in it: a 200-day average
// started from 500 candles and one started from 1,000 differ by a hair, and the record should show which it was.
export const HASH_BARS = 365;
export function inputHashes(seriesList, syms, day) {
  const t = Date.parse(day + 'T00:00:00Z'), per = {}, depth = {};
  for (const sym of [...new Set(syms)].sort()) { const S = seriesList.find(x => x && x.sym === sym); if (!S) { per[sym] = null; continue; }
    const rows = []; let n = 0; for (let i = 0; i < S.n && S.t[i] <= t; i++) { rows.push([S.t[i], S.o[i], S.h[i], S.l[i], S.c[i]]); n++; } per[sym] = sha(rows.slice(-HASH_BARS)).slice(0, 16); depth[sym] = n; }
  return { per, depth, all: sha(per) };
}
// The ledger line for one issued close: target, word, close, and the tranche it rests on, per coin.
const signalEntry = (day, book, extra = {}) => ({ type: 'signal', id: `signal|${day}`, day, issued: true, gate: book.gate.on === null ? null : book.gate.on ? 'ON' : 'OFF',
  coins: Object.entries(book.coins).map(([sym, c]) => [sym, c.exposure, c.action, c.close, c.mode, c.cap ? c.cap.since : null, c.cap ? c.cap.entry : null, c.cap ? c.cap.stop : null]), ...extra });

/* ───────── alert texts: every number in them comes from the board or from model.js ───────── */
function gateText(board, model) {
  const m = board.market, st = model.market.byTrend[m.trend], g = model.market.gateCurves, c = m.components;
  return [
    `EXPOSURE GATE ${m.gate} — market trend ${m.trend}/3 at the ${board.asOf} close`,
    `BTC vs 200d EMA ${sg(m.btcVs200)} (${c.btcAbove200 ? 'above' : 'below'}) · BTC 30d ${sg(m.btc30d)} · ${pc(m.breadth50)} of the top ${m.members} above their 50d EMA`,
    st ? `After ${st.days} days like this since ${model.fittedFrom.slice(0, 4)}: next 30d ETH median ${sg(st.ETH[30]?.median)}, up ${pc(st.ETH[30]?.pUp)}, 10%+ drop ${pc(st.ETH[30]?.pDown10)} · BTC median ${sg(st.BTC[30]?.median)}, 10%+ drop ${pc(st.BTC[30]?.pDown10)}` : '',
    `Since ${model.split}: holding ETH only while the gate is ON ${sg(g.ETH.test.gated.totalPct, 0)} vs ${sg(g.ETH.test.hold.totalPct, 0)} buy-and-hold, max drawdown ${sg(g.ETH.test.gated.maxDrawdownPct, 0)} vs ${sg(g.ETH.test.hold.maxDrawdownPct, 0)}. It flips about ${g.ETH.test.gated.switchesPerYear}× a year.`,
  ].filter(Boolean).join('\n');
}
// One message per daily close, however many coins fired: each (event, tier) class is described once
// with what it has historically been worth, then the coins are listed with their frozen plans.
function eventsDigest(evs, board, model) {
  const groups = new Map(); for (const e of evs) { const k = `${e.event}|${e.tier}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(e); }
  const L = [`EVENTS at the ${board.asOf} close — gate ${board.market.gate} (trend ${board.market.trend}/3)`];
  for (const [k, list] of groups) {
    const [id, tier] = k.split('|'), D = DETECTORS[id], st = model.events.byEvent[id]?.tiers[tier], a = st?.all, t = st?.test;
    L.push('', `${D.label.toUpperCase()} · ${tier}s — ${D.describe}`);
    if (a && a[7]) L.push(`Measured (n=${a.n}, ${t?.n ?? 0} of them since ${model.split.slice(0, 4)}): beat the market over 7d ${pc(a[7].beat)} of the time, average ${sg(a[7].excessMean)} vs market (since ${model.split.slice(0, 4)}: ${sg(t?.[7]?.excessMean)}). Plan below: ${a.plan ? (a.plan.meanR >= 0 ? '+' : '') + a.plan.meanR + 'R per trade, ' + pc(a.plan.win) + ' winners' : '—'}; any coin on any day ${model.events.plan.baseline.all.meanR}R.`);
    list.sort((x, y) => x.rank - y.rank);
    for (const e of list.slice(0, 12)) L.push(`• ${e.sym} #${e.rank} — ${fmtPrice(e.close)} → target ${fmtPrice(e.plan?.target)} / stop ${fmtPrice(e.plan?.stop)} (${e.plan?.days}d)`);
    if (list.length > 12) L.push(`• +${list.length - 12} more on the board`);
  }
  if (board.market.gate === 'OFF') L.push('', 'The exposure gate is OFF: these are relative-strength facts, not a reason to add risk.');
  return L.join('\n');
}
// The daily briefing as text: one line per coin, actions that changed at this close first.
// " · ON reading, close 2 of 3" while a bear-market ON reading is still being confirmed, else ""
const confirmText = m => (m.confirm && m.confirm.waiting ? ` · ON reading, close ${m.confirm.have} of ${m.confirm.need} needed` : '');
export function briefingLines(board) {
  const sigs = Object.entries(board.signals || {}); if (!sigs.length) return [];
  sigs.sort((a, b) => (b[1].changedToday ? 1 : 0) - (a[1].changedToday ? 1 : 0));
  return sigs.map(([sym, s]) => {
    const why = s.mode === 'trend' ? `market trend ${s.trend}/3` : s.mode === 'capitulation' ? `capitulation tranche (${s.cap.why === 'flush' ? 'flush day' : 'RSI turn'}) since ${s.cap.since} @ ${fmtPrice(s.cap.entry)}, stop ${fmtPrice(s.cap.stop)}` : s.exit ? `capitulation tranche closed (${s.exit})` : `market trend ${s.trend}/3`;
    // what would change it: buy triggers when out or half in, sell triggers when in (at most three, in the engine's order —
    // out of the market that is the gate, then the two ways into the half-size tranche)
    const verb = n => (n.to > s.exposure ? (s.exposure === 0 ? 'BUY ' : 'ADD to ') + Math.round(n.to * 100) + '%' : n.to === 0 ? 'SELL' : 'TRIM');
    const list = s.next.filter(n => (s.exposure >= 1 ? n.to < s.exposure : true)).slice(0, 3).map(n => `${verb(n)} when ${n.when}`);
    const nxt = list.length ? ` · next: ${list.join(' | ')}` : '';
    return `${s.changedToday ? '▶ ' : ''}${sym} ${fmtPrice(s.price)}: ${s.action} — ${Math.round(s.exposure * 100)}% (${why})${s.changedToday ? '' : ` since ${s.since}`}${nxt}`;
  });
}
function heartbeatText(board, card, model, state) {
  const m = board.market, rows = new Map([...board.rows, ...(board.extra || [])].map(r => [r.sym, r]));
  const L = [`PrecisionTimer daily — close of ${board.asOf}`, `Market: trend ${m.trend}/3, exposure gate ${m.gate} for ${m.gateDays}d${confirmText(m)} · breadth ${pc(m.breadth50)} · median RSI ${m.medianRsi}${m.washout ? ' (washout)' : ''}`, '', 'BRIEFING', ...briefingLines(board), ''];
  for (const s of board.holdings) { const r = rows.get(s); if (!r) continue; const b = r.bands[7];
    L.push(`${s} ${fmtPrice(r.price)} (7d ${sg(r.chg7)}) · ${r.rank ? `rank #${r.rank}/${board.rows.length} ${r.tier}` : 'outside the universe'} · 7d 80% range ${b ? fmtPrice(b.p10) + '–' + fmtPrice(b.p90) : '—'}`); }
  for (const lv of board.levels.filter(l => l.kind === 'watch')) L.push(`${lv.sym} ${lv.label} ${fmtPrice(lv.level)} (${sg(lv.distPct)}): touch 7d ${pc(lv.touch7)} · 30d ${pc(lv.touch30)}`);
  if (board.events.length) L.push(`Events today: ${board.events.map(e => `${e.sym} ${e.event}/${e.tier}`).join(', ')}`);
  const b7 = card.bands[7];
  if (b7 && b7.n >= 20) L.push(`Live record: 80% ranges held ${pc(b7.in80)} of ${b7.n} (target 80%)${card.rank[7].n ? ` · best-fifth vs market ${sg(card.rank[7].topExcess, 2)}/7d over ${card.rank[7].n} days` : ''}`);
  if (board.notInUniverse.length) L.push(`Outside today's universe (no rank): ${board.notInUniverse.join(', ')}`);
  if (board.noData.length) L.push(`NO DATA for: ${board.noData.join(', ')} — check the ticker in pt.config.js`);
  L.push(`Scan #${state.runs} · if this message stops arriving, the scan is broken.`);
  return L.join('\n');
}

/* ───────── the run ───────── */
// deliverNow: false = decide and write only (scripts/deliver.js sends afterwards). channel: 'telegram' | 'none' — given
// explicitly when notify is not passed but a channel exists (the --no-deliver run of the Action).
export async function runScan({ client, now: nowArg, dataDir, config, model, notify = null, log = () => {}, fallbackBoard = null, deliverNow = true, channel = notify ? 'telegram' : 'none', clock = null }) {
  // `now` is the moment this run decides at. Delivery is stamped by the clock as it happens: the real one, unless the
  // caller fixed the time (tests, replays), in which case the fixed time is used throughout.
  const now = nowArg ?? Date.now(), tick = clock || (nowArg === undefined ? () => Date.now() : () => now);
  // 1–3. candles → board (engine/live.js; the on-demand endpoint runs the very same function).
  // If this host cannot reach the exchange at all, take the board from the deployed endpoint instead
  // (same engine, same model) and fetch only the few candle series that scoring needs, via the proxy.
  fs.mkdirSync(dataDir, { recursive: true });
  const F = n => path.join(dataDir, n);
  // the issued book and the candidate set frozen for the close it last decided (engine/issued.js)
  const prior = readJson(F('issued.json'), null);
  const freeze = prior && prior.decision ? { day: prior.decision.day, candidates: prior.decision.candidates } : null;
  let board, seriesList, live, failed, must, candidates = null, frozen = false;
  try { ({ board, seriesList, live, failed, must, candidates, frozen } = await fetchBoard({ client, now, config, model, freeze })); }
  catch (e) {
    if (!fallbackBoard) throw e;
    log(`direct fetch failed (${e.message}) — using the deployed board endpoint`);
    board = await fallbackBoard();
    if (!board || !Array.isArray(board.rows) || !board.rows.length || !board.asOf) throw new Error(`direct fetch failed (${e.message}) and the board endpoint returned nothing usable`);
    if ((now - Date.parse(board.asOfCloseTime)) / 3600e3 > 30) throw new Error(`stale data from the board endpoint: newest closed daily candle is ${board.asOf}`);
    board.source = 'board endpoint (direct fetch failed: ' + e.message.slice(0, 80) + ')';
    seriesList = []; failed = []; live = Object.fromEntries([...board.rows, ...(board.extra || [])].map(r => [r.sym, r.price]));
    must = new Set(['BTC', 'ETH', ...(config.holdings || []), ...(config.track || []), ...(config.watch || []).map(w => w.sym)]);
  }

  // 4. ledger so far
  const state = readJson(F('state.json'), { runs: 0, sent: [], tiers: {}, touchAlerted: {}, lastPrice: {} });
  const lines = readLines(F('ledger.jsonl')), have = new Set(lines.map(l => l.id).filter(Boolean)), append = [];
  const nowIso = new Date(now).toISOString(), V = versionsOf(config, model), vTag = versionTag(V);
  const tOf = d => Date.parse(d + 'T00:00:00Z');

  // 4a. THE ISSUED BOOK — what was published at each close, carried forward one close at a time. The board built above
  // is a replay under today's rules; from here on its signals and gate are replaced by what is (or was) issued.
  const C = config.signal.capitulation, R = config.regime, briefed = Object.keys(board.signals || {});
  const longer = new Map(), seriesLong = async sym => {
    let S = seriesList.find(x => x.sym === sym); if (S) return S; if (longer.has(sym)) return longer.get(sym);
    try { const { bars } = await client.daily(sym, sym === 'BTC' || sym === 'ETH' ? 1000 : 420, now); const segs = splitSegments(bars.filter(b => b[4] > 0 && b[1] > 0)); S = buildSeries(sym, segs[segs.length - 1]); } catch { S = null; }
    longer.set(sym, S); return S; };
  const coins = {}; for (const sym of briefed) coins[sym] = await seriesLong(sym);
  const btcS = await seriesLong('BTC'), direct = seriesList.length > 0;
  let book = prior && prior.book ? prior.book : null;
  if (!book) {   // MIGRATION: adopt what was last published, once, and write down that it was adopted
    const boot = adoptBook({ lines, lastBoard: readJson(F('board.json'), null), board, coins, btc: btcS, C, R, meta: V, at: nowIso });
    book = boot.book; if (!have.has(boot.entry.id)) { append.push({ ...boot.entry, v: vTag }); have.add(boot.entry.id); }
  }
  const universe = (board.rows || []).map(r => r.sym), universeHash = sha([...universe].sort()).slice(0, 16);
  const ih = inputHashes(direct ? seriesList : Object.values(coins).filter(Boolean), direct ? [...universe, ...briefed, 'BTC'] : [...briefed, 'BTC'], board.asOf);
  const basis = direct ? 'candles' : 'board endpoint (only the briefed coins\' candles were fetched here)';
  const adv = advanceBook(book, { board, coins, btc: btcS, C, R, metaFor: (d, late) => ({ ...V, issuedAt: nowIso, decisionClose: new Date(tOf(d) + DAY).toISOString(), late,
    basis: late ? 'issued late, from the candles available now' : basis, universeHash: late ? null : universeHash, inputHash: late ? null : ih.all }) });
  const lateChanges = [], bookNotes = [], gateFlips = [];
  for (const st of adv.steps) {
    bookNotes.push(...st.events.map(e => e.text));
    if (st.gateTo !== null && st.gateFrom !== null && st.gateTo !== st.gateFrom) gateFlips.push(st);
    if (!st.late) continue;
    // a close no scan issued in time: logged now, in order, and marked late (its forecasts cannot be frozen after the fact)
    const lateBook = { gate: { on: st.gateTo }, coins: st.coins };
    const e = signalEntry(st.day, lateBook, { late: true, at: nowIso, v: vTag, ...(st.events.length ? { notes: st.events.map(x => x.text) } : {}) });
    if (!have.has(e.id)) { append.push(e); have.add(e.id); } if (st.changes.length) lateChanges.push({ day: st.day, changes: st.changes });
  }
  book = adv.book;
  // the candidate set and the candles this close was decided on: recorded once; a later difference is a CORRECTION
  // event, written down — the issued decision stands, and the next close is applied to it as issued
  let decision = prior && prior.decision && prior.decision.day === board.asOf ? prior.decision : null; const corrections = (prior && prior.corrections) || [];
  if (!decision) decision = { day: board.asOf, candidates: candidates || universe, universe, universeHash, inputHash: ih.all, per: ih.per, depth: { BTC: ih.depth.BTC ?? null, ETH: ih.depth.ETH ?? null }, basis, firstPublishedAt: nowIso, missing: board.market.missing || 0 };
  else if (decision.basis === basis && decision.inputHash !== ih.all) {
    const changed = Object.keys({ ...decision.per, ...ih.per }).filter(k => (decision.per || {})[k] !== ih.per[k]), id = `correction|${board.asOf}|${ih.all.slice(0, 12)}`;
    if (!have.has(id)) { append.push({ type: 'correction', id, day: board.asOf, at: nowIso, was: decision.inputHash, now: ih.all, symbols: changed, v: vTag,
      text: `the candles behind the ${board.asOf} decision changed after it was issued (${changed.slice(0, 8).join(', ')}${changed.length > 8 ? '…' : ''}); the issued decision stands` }); have.add(id); corrections.push({ id, day: board.asOf, at: nowIso, symbols: changed }); }
  }
  const pubHist = {}; for (const l of lines.concat(append)) if (l.type === 'signal') for (const c of l.coins) (pubHist[c[0]] = pubHist[c[0]] || []).push([l.day, c[1]]);
  for (const [sym, c] of Object.entries(book.coins)) (pubHist[sym] = pubHist[sym] || []).push([book.day, c.exposure]);
  for (const k of Object.keys(pubHist)) pubHist[k].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  applyIssued(board, book, { nextOf: nextFor(board, coins, C, R), history: pubHist });
  if (board.issued) Object.assign(board.issued, { universeHash: decision.universeHash, inputHash: decision.inputHash, firstPublishedAt: decision.firstPublishedAt, frozenUniverse: frozen, corrections: corrections.filter(c => c.day === board.asOf).length, notes: bookNotes });

  // 4b. freeze today's forecasts once (each line carries the versions that produced it), then score whatever has matured
  const newDay = !state.lastLedgerDay || board.asOf > state.lastLedgerDay;
  if (newDay) for (const e of entriesFor(board, model)) { if (have.has(e.id)) continue;
    const x = e.type === 'signal' ? signalEntry(board.asOf, book, { late: false, universeHash: decision.universeHash, inputHash: decision.inputHash, ...(bookNotes.length ? { notes: bookNotes } : {}) }) : e;
    append.push({ ...x, v: vTag, at: nowIso }); have.add(e.id); }
  const extra = new Map(), seriesOf = async sym => {
    let S = seriesList.find(x => x.sym === sym) || extra.get(sym);
    if (S === undefined) { try { const { bars } = await client.daily(sym, 120, now); const segs = splitSegments(bars); S = buildSeries(sym, segs[segs.length - 1]); } catch { S = null; } extra.set(sym, S); }
    return S;
  };
  const closeOn = async (sym, day) => { const S = await seriesOf(sym); if (!S) return null; const i = indexAt(S, Date.parse(day + 'T00:00:00Z')); return i >= 0 ? S.c[i] : null; };
  const barsBetween = async (sym, a, b) => { const S = await seriesOf(sym); if (!S) return null; const i = indexAt(S, Date.parse(a + 'T00:00:00Z')), j = indexAt(S, Date.parse(b + 'T00:00:00Z')); if (i < 0 || j < 0) return null; const out = []; for (let q = i; q <= j; q++) out.push([S.t[q], S.o[q], S.h[q], S.l[q], S.c[q]]); return out; };
  const scores = await scoreDue(lines.concat(append), board.asOf, closeOn, barsBetween);
  append.push(...scores);
  const all = lines.concat(append), card = scorecard(all);

  // 5. alerts
  state.runs = (state.runs || 0) + 1;
  const A = config.alerts || {}, alerts = [], rows = new Map([...board.rows, ...(board.extra || [])].map(r => [r.sym, r]));
  // The outbox: an alert is ON RECORD from here, under a stable id, before anything else is written or sent. state.sent
  // is the list the scan kept before the outbox existed: its ids are honoured (never sent again) and it is no longer
  // added to.
  const boxFile = F('outbox.json'), box = readJson(boxFile, null) || emptyOutbox(), legacySent = new Set(state.sent || []);
  recover(box, now);
  const closeIso = board.asOfCloseTime, closeOf = d => new Date(tOf(d) + DAY).toISOString();
  const push = (id, kind, title, text, decisionClose = null) => { if (legacySent.has(id)) return; const rec = enqueue(box, { id, kind, title, text, decisionClose }, now, { channel }); if (rec) alerts.push(rec); };
  if (newDay) {
    if (A.gateFlip) for (const g of gateFlips) push(`gate|${g.day}`, 'gate', `Exposure gate ${g.gateTo ? 'ON' : 'OFF'}${g.late ? ' (issued late)' : ''}`,
      g.late ? `EXPOSURE GATE ${g.gateTo ? 'ON' : 'OFF'} at the ${g.day} close — issued late, at ${nowIso.slice(0, 16).replace('T', ' ')} UTC: no scan had issued that close.` : gateText(board, model), closeOf(g.day));
    // heads-up on the first ON reading that still has to be confirmed (BTC under its 200-day EMA)
    if (A.gateFlip && !gateFlips.some(g => g.day === board.asOf) && board.market.confirm && board.market.confirm.waiting && board.market.confirm.have === 1) push(`pending|${board.asOf}`, 'gate', 'Gate reading ON — not confirmed yet',
      [`The market trend reached ${board.market.trend}/3 at the ${board.asOf} close, but BTC is under its 200-day EMA, so the gate needs ${board.market.confirm.need} such closes in a row before it turns ON. This was close 1.`, '', 'No change to any signal yet.'].join('\n'), closeIso);
    const changed = Object.entries(board.signals || {}).filter(([, s]) => s.changedToday);
    if (A.signalChange && changed.length) push(`signal|${board.asOf}`, 'signal', `${changed.map(([sym, s]) => `${sym} ${s.action}`).join(', ')}`,
      [`SIGNAL CHANGE at the ${board.asOf} close`, ...briefingLines(board).filter(l => l.startsWith('▶')).map(l => l.slice(2)), '', `Market trend ${board.market.trend}/3, gate ${board.market.gate}.`].join('\n'), closeIso);
    for (const lc of lateChanges) push(`signal|${lc.day}`, 'signal', `${lc.changes.map(c => `${c.sym} ${c.action}`).join(', ')} (issued late)`,
      [`SIGNAL CHANGE at the ${lc.day} close — issued late, at ${nowIso.slice(0, 16).replace('T', ' ')} UTC: no scan had issued that close.`, ...lc.changes.map(c => `${c.sym}: ${c.action} — ${Math.round(c.from * 100)}% → ${Math.round(c.to * 100)}%`)].join('\n'), closeOf(lc.day));
    const evs = board.events.filter(e => (A.events?.[e.event] || []).includes(e.tier));
    if (evs.length) push(`events|${board.asOf}`, 'event', `${evs.length} event${evs.length > 1 ? 's' : ''}: ${evs.slice(0, 4).map(e => e.sym).join(', ')}${evs.length > 4 ? '…' : ''}`, eventsDigest(evs, board, model), closeIso);
    // a holding's tier change is only reported once it has held for two closes (ranks near a boundary flap)
    state.tierPending = state.tierPending || {};
    for (const s of board.holdings) { const r = rows.get(s); if (!r) continue; const was = state.tiers[s];
      if (!was) { state.tiers[s] = r.tier; continue; }
      if (r.tier === was) { delete state.tierPending[s]; continue; }
      const p = state.tierPending[s]; state.tierPending[s] = p && p.tier === r.tier ? { tier: r.tier, days: p.days + 1 } : { tier: r.tier, days: 1 };
      if (state.tierPending[s].days < 2) continue;
      delete state.tierPending[s]; state.tiers[s] = r.tier;
      if (A.holdingsTier) { const q = model.rank.horizons[30].test.quintileExcess;
        push(`tier|${board.asOf}|${s}`, 'tier', `${s}: ${was} → ${r.tier}`, `${s} moved from ${was} to ${r.tier} (rank #${r.rank}/${board.rows.length}) and held there for two closes.\nSince ${model.split}, 30 days later the best fifth of the rank averaged ${sg(q[4])} vs the market and the worst fifth ${sg(q[0])}.`, closeIso); } }
    state.gate = board.market.gate;   // kept for older readers; the gate itself lives in issued.json
    state.lastLedgerDay = board.asOf;
  }
  for (const lv of board.levels.filter(l => l.kind === 'watch')) {
    const key = `${lv.sym}|${lv.level}`, price = rows.get(lv.sym)?.price ?? live[lv.sym], prev = state.lastPrice[lv.sym];
    if (prev > 0 && price > 0 && (prev - lv.level) * (price - lv.level) <= 0 && prev !== price)
      push(`cross|${key}|${new Date(now).toISOString().slice(0, 13)}`, 'level', `${lv.sym} crossed ${fmtPrice(lv.level)}`, `${lv.sym} traded through ${lv.label} ${fmtPrice(lv.level)} — now ${fmtPrice(price)} (was ${fmtPrice(prev)} at the last scan).`);
    if (A.touchProb30 && lv.touch30 !== null) {
      if (lv.touch30 >= A.touchProb30 && !state.touchAlerted[key]) { state.touchAlerted[key] = true;
        push(`touch|${key}|${board.asOf}`, 'level', `${lv.sym} ${lv.label}: 30-day touch risk ${pc(lv.touch30)}`, `${lv.sym} ${fmtPrice(price)} is ${sg(-lv.distPct)} above ${lv.label} ${fmtPrice(lv.level)}.\nLevels this far away (in units of the coin's own volatility) were reached within 30 days ${pc(lv.touch30)} of the time, within 7 days ${pc(lv.touch7)}. Alert threshold ${pc(A.touchProb30)}.`); }
      else if (lv.touch30 < A.touchProb30 * 0.7) delete state.touchAlerted[key];
    }
  }
  for (const s of must) { const p = rows.get(s)?.price ?? live[s]; if (p > 0) state.lastPrice[s] = p; }
  const today = isoDay(now), hour = new Date(now).getUTCHours();
  if (A.heartbeatHourUTC !== undefined && hour >= A.heartbeatHourUTC && state.lastHeartbeatDay !== today) { state.lastHeartbeatDay = today; push(`heartbeat|${today}`, 'heartbeat', 'Daily summary', heartbeatText(board, card, model, state)); }
  state.sent = (state.sent || []).slice(-600); state.lastRunAt = new Date(now).toISOString(); state.lastError = null;

  // 5b. the paper account (engine/paper.js). In time order: the closes issued by this run are marked with what was
  // held at each of them; then orders from EARLIER runs are filled at the price this run observes, if their alert
  // has been delivered long enough ago; then this run's own changes become orders — they cannot fill before a later
  // run, because nobody has been told yet.
  const PP = { ...PAPER_DEFAULTS, ...(config.paper || {}) }, paper = readJson(F('paper.json'), null) || { schema: PAPER_SCHEMA, coins: {} }; let paperFills = 0;
  paper.policy = { start: PP.start, feeRate: PP.feeRate, slippage: PP.slippage, latencySeconds: PP.latencySeconds, half: PP.half };
  for (const sym of (config.paper && config.paper.coins) || []) {
    if (!book.coins[sym]) continue;
    const mine = adv.steps.filter(st => st.coins[sym] && st.coins[sym].close > 0); let set = paper.coins[sym];
    if (!set && mine.length) set = paper.coins[sym] = openSet({ sym, day: mine[0].day, start: PP.start });
    if (!set) continue;
    for (const st of mine) markSet(set, { day: st.day, close: st.coins[sym].close }, PP);
    const price = rows.get(sym)?.price ?? live[sym];
    paperFills += fillSet(set, { price, at: now, notBefore: o => noticeTime(o, box.records) + PP.latencySeconds * 1000 }, PP).length;
    for (const st of mine) orderSet(set, { day: st.day, exposure: st.coins[sym].exposure, gateOn: st.gateTo, decisionClose: closeOf(st.day), decidedAt: nowIso, refClose: st.coins[sym].close,
      alertOf: n => (n === 'signal' && box.records.some(r => r.id === `signal|${st.day}`) ? `signal|${st.day}` : n === 'gate' && box.records.some(r => r.id === `gate|${st.day}`) ? `gate|${st.day}` : null) });
  }
  // …and what may be concluded from them so far: signal against buy-and-hold, and against the gate alone (engine/verdict.js)
  card.paper = Object.fromEntries(Object.entries(paper.coins).map(([sym, set]) => [sym, { ...summarySet(set, PP),
    verdict: { vsHold: paperVerdict(set.accounts.signal.marks, set.accounts.hold.marks), vsGate: paperVerdict(set.accounts.signal.marks, set.accounts.gate.marks) } }])); card.paperPolicy = paper.policy;

  // 6. write, then deliver. Order matters:
  //   outbox first — an alert that was decided is on record before the state that would stop it being decided again
  //   (the book, the ledger). A run that dies after this line re-decides the same close and enqueues the same ids:
  //   no duplicate, no loss;
  //   then the ledger, the board, the book and the rest, each file replaced whole;
  //   delivery last (or left to scripts/deliver.js), recording each attempt before and after the provider is called.
  writeAtomic(boxFile, JSON.stringify(box));
  if (append.length) fs.appendFileSync(F('ledger.jsonl'), append.map(l => JSON.stringify(l)).join('\n') + '\n');
  writeAtomic(F('board.json'), JSON.stringify(board));
  writeAtomic(F('issued.json'), JSON.stringify({ schema: 1, book, decision, corrections: corrections.slice(-50) }));
  writeAtomic(F('scorecard.json'), JSON.stringify({ updatedAt: new Date(now).toISOString(), modelFittedThrough: model.fittedThrough, ...card }));
  writeAtomic(F('paper.json'), JSON.stringify(paper));
  writeAtomic(F('state.json'), JSON.stringify(state));
  writeAtomic(F('vercel.json'), JSON.stringify({ git: { deploymentEnabled: false } }));     // this branch is data, not a site
  writeAtomic(F('README.md'), `PrecisionTimer data branch — written by the hourly scan (scripts/scan.js). Do not edit by hand.\n\n- board.json — latest board (its signals and gate are the issued ones; board.replay is what today's rules replayed)\n- issued.json — the issued book: the last close decided, the gate, each coin's target and tranche, and the candidate set and input hash of that decision\n- ledger.jsonl — every frozen forecast and its score (append-only)\n- scorecard.json — the ledger, aggregated\n- outbox.json — every alert decided, with each delivery attempt and its outcome\n- paper.json — the paper accounts: cash, units, every order and fill (engine/paper.js)\n- alerts.json — last 200 alerts as the page lists them (state of delivery included)\n- delivery.json — delivery health\n- state.json — scan bookkeeping\n`);
  let dh = writeDelivery(dataDir, box, now, channel), delivered = 0;
  if (deliverNow && notify) { const out = await deliverOutbox({ dataDir, notify, now: tick, log }); dh = out.health; delivered = out.results.filter(x => x.outcome === 'accepted').length; }
  return { asOf: board.asOf, members: board.rows.length, gate: board.market.gate, trend: board.market.trend, newDay, ledgerAdded: append.length - scores.length, scored: scores.length, alerts: alerts.length, delivered, delivery: dh.status, waiting: dh.waiting, failed: failed.length, source: client.source, issued: book.day, issuedLate: adv.steps.filter(st => st.late).length, frozenUniverse: frozen, paperFills };
}

// One provider call per message part (engine/outbox.js splits long texts and resumes after the last confirmed part).
// Resolves only when Telegram CONFIRMED the message ({ ok: true, result.message_id }). Throws otherwise; .definite is
// true when Telegram answered with a refusal (4xx: nothing was delivered), and absent when the outcome is unknown
// (timeout, connection lost, 5xx) — the message may or may not have gone out.
export function telegramNotifier(token, chatId, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  return async text => {
    let res;
    try { res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(timeoutMs) }); }
    catch (e) { throw new Error(`Telegram: no answer (${e && e.name === 'TimeoutError' ? 'timed out after ' + timeoutMs / 1000 + ' s' : (e && e.message) || e})`); }
    let body = null; try { body = await res.json(); } catch { body = null; }
    if (res.ok && body && body.ok === true) return { providerId: body.result && body.result.message_id };
    const err = new Error(`Telegram HTTP ${res.status}${body && body.description ? ': ' + String(body.description).slice(0, 160) : ''}`);
    if (res.status >= 400 && res.status < 500) err.definite = true;
    throw err;
  };
}

/* ───────── CLI ───────── */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const dataDir = path.resolve(opt('--data-dir') || path.join(ROOT, 'data'));
  const { TELEGRAM_BOT_TOKEN: tok, TELEGRAM_CHAT_ID: chat } = process.env;
  const notify = tok && chat ? telegramNotifier(tok, chat) : null, deliverNow = !argv.includes('--no-deliver'), channel = notify ? 'telegram' : 'none';
  try {
    const [{ default: config }, { default: model }] = await Promise.all([import('../pt.config.js'), import('../model/model.js')]);
    const fallbackBoard = config.data.boardEndpoint ? async () => { const r = await fetch(config.data.boardEndpoint); if (!r.ok) throw new Error('board endpoint HTTP ' + r.status); return r.json(); } : null;
    const out = await runScan({ client: makeClient(config.data), dataDir, config, model, notify, fallbackBoard, deliverNow, channel, log: m => console.error(m) });
    console.log(JSON.stringify({ ok: true, telegram: !!notify, deliverNow, ...out }));
  } catch (e) {
    console.error('SCAN FAILED:', e.stack || e.message);
    try { fs.mkdirSync(dataDir, { recursive: true }); const f = path.join(dataDir, 'state.json'), st = readJson(f, {}); st.lastError = { at: new Date().toISOString(), message: e.message }; writeAtomic(f, JSON.stringify(st)); } catch { /* nothing more we can do */ }
    // the failure notice goes through the outbox like any alert: one per hour at most, recorded, retried
    try { const f = path.join(dataDir, 'outbox.json'), box = readJson(f, null) || emptyOutbox(), now = Date.now();
      enqueue(box, { id: `failure|${new Date(now).toISOString().slice(0, 13)}`, kind: 'failure', title: 'Scan failed', text: `PrecisionTimer scan FAILED: ${e.message}\nThe board is not updating until this is fixed (GitHub → Actions → PrecisionTimer scan).` }, now, { channel });
      writeAtomic(f, JSON.stringify(box)); if (deliverNow) await deliverOutbox({ dataDir, notify }); else writeDelivery(dataDir, box, now, channel); } catch { /* already failing */ }
    process.exit(1);
  }
}
