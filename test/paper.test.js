// The paper account (audit of 19 Dec 2026, stage 4): executable fills, costs, cash and units to the cent, and the four
// strategies over one window. Arithmetic is spelled out in the tests so a reader can check it by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAY } from '../engine/series.js';
import { openAccount, placeOrder, fillDue, mark, summary, openSet, orderSet, fillSet, markSet, summarySet, PAPER_DEFAULTS } from '../engine/paper.js';
import { runScan } from '../scripts/scan.js';
import config from '../pt.config.js';
import model from '../model/model.js';
import { makeMarket, fakeClient, shallowOk } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const P = { ...PAPER_DEFAULTS }, close = d => new Date(Date.parse(d + 'T00:00:00Z') + DAY).toISOString(), near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} ≠ ${b}`);
const T = (d, hm = '00:00') => Date.parse(`${d}T${hm}:00Z`);

test('HALF is fixed units: half the money buys once, the units are then left alone, and every cent is accounted for', () => {
  const a = openAccount({ name: 'signal', start: 10000, day: '2026-12-08' });
  placeOrder(a, { day: '2026-12-09', to: 0.5, decisionClose: close('2026-12-09'), decidedAt: '2026-12-10T00:07:00.000Z', refClose: 100 });
  // told at 06:42, acted five minutes later: the price is then 101, not the 100 the signal was computed from
  const [f] = fillDue(a, { price: 101, at: T('2026-12-10', '06:47') }, P);
  // spend 5,000 · fee 0.10% = 5.00 · fill 101 × 1.0005 = 101.0505 · units = 4,995 / 101.0505
  near(f.fillPrice, 101.0505); near(f.fee, 5); near(f.units, 4995 / 101.0505); near(a.cash, 5000); near(f.slippageCost, 0.0505 * f.units);
  assert.equal(f.latencySeconds, 6 * 3600 + 47 * 60); near(f.vsClosePct, 1.0505, 1e-9);
  // the fill itself costs exactly the fee plus the slippage: equity at the observed price fell by those two and nothing else
  near(a.cash + a.units * 101, 10000 - f.fee - f.slippageCost, 1e-9);
  mark(a, { day: '2026-12-10', close: 110 }, P); near(a.marks[0].equity, 5000 + (4995 / 101.0505) * 110);
  // the price doubles: the units do not change (no rebalancing), so the coin is now 68.5% of the account, not 50%
  mark(a, { day: '2026-12-11', close: 220 }, P); near(a.units, 4995 / 101.0505); assert.equal(a.fills.length, 1);
  near((a.units * 220) / a.marks[1].equity, 0.685028, 1e-5);
  mark(a, { day: '2026-12-12', close: 180 }, P); near(a.maxDrawdown, (5000 + a.units * 180) / (5000 + a.units * 220) - 1);
  // sold: every unit, at 200 × (1 − 0.0005) = 199.9, fee 0.10% of the proceeds
  placeOrder(a, { day: '2026-12-13', to: 0, decisionClose: close('2026-12-13'), decidedAt: '2026-12-14T00:07:00.000Z', refClose: 205 });
  const u = a.units, [g] = fillDue(a, { price: 200, at: T('2026-12-14', '00:12') }, P);
  near(g.units, u); near(g.fillPrice, 199.9); near(g.fee, u * 199.9 * 0.001); near(a.cash, 5000 + u * 199.9 * 0.999); assert.equal(a.units, 0);
  mark(a, { day: '2026-12-13', close: 205 }, P);
  const s = summary(a, P); assert.deepEqual([s.trades, s.target, s.pendingOrders, s.closes], [2, 0, 0, 4]); near(s.fees, 5 + +(u * 199.9 * 0.001).toFixed(2), 0.011); assert.equal(s.equity, +a.cash.toFixed(2));
  assert.match(s.basis, /fills at the first price observed at least 300 s after the alert was delivered; 0\.10% fee and 0\.05% slippage per trade; HALF = fixed units, never rebalanced/);
});

test('an order is not filled before the reader could have known, and never twice', () => {
  const a = openAccount({ name: 'signal', start: 10000, day: '2026-12-08' });
  const o = { day: '2026-12-09', to: 0.5, decisionClose: close('2026-12-09'), decidedAt: '2026-12-10T00:07:00.000Z', refClose: 100 };
  assert.ok(placeOrder(a, o)); assert.equal(placeOrder(a, o), null, 'the same close twice is one order');
  const notBefore = () => T('2026-12-10', '06:47');   // delivered 06:42 + 300 s
  assert.equal(fillDue(a, { price: 99, at: T('2026-12-10', '01:07'), notBefore }, P).length, 0, 'the 01:07 scan saw a better price — nobody had been told yet');
  assert.equal(a.cash, 10000); assert.equal(a.orders.length, 1);
  assert.equal(fillDue(a, { price: 101, at: T('2026-12-10', '07:07'), notBefore }, P).length, 1);
  assert.equal(fillDue(a, { price: 101, at: T('2026-12-10', '08:07'), notBefore }, P).length, 0); assert.equal(placeOrder(a, o), null);
  // an order that was never filled before the target moved again was never held: nothing is bought, nothing is sold
  const b = openAccount({ name: 'signal', start: 10000, day: '2026-12-02' });
  placeOrder(b, { day: '2026-12-03', to: 0.5, decisionClose: close('2026-12-03'), decidedAt: '2026-12-04T00:07:00.000Z' });
  assert.equal(placeOrder(b, { day: '2026-12-04', to: 0, decisionClose: close('2026-12-04'), decidedAt: '2026-12-05T00:07:00.000Z' }), null);
  assert.deepEqual([b.orders.length, b.target, b.held, b.cash, b.skipped.length, b.skipped[0].superseded], [0, 0, 0, 10000, 1, '2026-12-04']);
  assert.equal(fillDue(b, { price: 100, at: T('2026-12-06') }, P).length, 0);
});

test('to 100% spends the rest of the cash; a cut sells the matching share of the units', () => {
  const a = openAccount({ name: 'signal', start: 10000, day: '2026-01-01' }), at = d => ({ decisionClose: close(d), decidedAt: close(d) });
  placeOrder(a, { day: '2026-01-02', to: 0.5, ...at('2026-01-02') }); fillDue(a, { price: 100, at: T('2026-01-03', '00:10') }, P); const u1 = a.units;
  placeOrder(a, { day: '2026-01-05', to: 1, ...at('2026-01-05') }); const [f] = fillDue(a, { price: 120, at: T('2026-01-06', '00:10') }, P);
  near(f.notional, 5000); near(a.cash, 0); near(a.units, u1 + (5000 * 0.999) / (120 * 1.0005));
  placeOrder(a, { day: '2026-01-09', to: 0.5, ...at('2026-01-09') }); const [g] = fillDue(a, { price: 130, at: T('2026-01-10', '00:10') }, P);
  near(g.units, (u1 + (5000 * 0.999) / (120 * 1.0005)) / 2); assert.equal(g.side, 'sell');
  placeOrder(a, { day: '2026-01-12', to: 0, ...at('2026-01-12') }); fillDue(a, { price: 90, at: T('2026-01-13', '00:10') }, P); assert.equal(a.units, 0); assert.equal(a.held, 0);
});

test('the other definition of HALF — restore the weight every close — trades every day and pays for it', () => {
  const run = half => { const Q = { ...P, half }, a = openAccount({ name: 'signal', start: 10000, day: '2026-01-01' });
    placeOrder(a, { day: '2026-01-01', to: 0.5, decisionClose: close('2026-01-01'), decidedAt: close('2026-01-01') }); fillDue(a, { price: 100, at: T('2026-01-02', '00:10') }, Q);
    let px = 100; for (let d = 2; d <= 21; d++) { px *= d % 2 ? 0.93 : 1.08; mark(a, { day: `2026-01-${String(d).padStart(2, '0')}`, close: px }, Q); } return summary(a, Q); };
  const fixed = run('fixed-units'), reb = run('rebalance-daily');
  assert.equal(fixed.trades, 1); assert.equal(reb.trades, 21, 'one purchase and twenty rebalances');
  assert.ok(reb.fees > fixed.fees * 1.5 && reb.slippage > fixed.slippage); assert.match(reb.basis, /HALF = weight restored at every close/);
});

test('four strategies, one window: the published ETH signals of 28 Nov – 18 Dec 2026 on real closes', () => {
  // the record as published (frozen ledger) and the real daily closes; fills at the close of the next day stand in here
  // for "the first observed price after notice" (the audit report prices them from hourly candles)
  const L = fs.readFileSync(path.join(ROOT, 'docs/audit/2026-12-19/frozen/ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const sig = L.filter(l => l.type === 'signal').sort((a, b) => (a.day < b.day ? -1 : 1)), mk = new Map(L.filter(l => l.type === 'market').map(l => [l.day, l]));
  const set = openSet({ sym: 'ETH', day: sig[0].day, start: 10000 });
  for (let j = 0; j < sig.length; j++) { const s = sig[j], [, x, , c] = s.coins.find(q => q[0] === 'ETH');
    if (j > 0) fillSet(set, { price: c, at: T(s.day) + DAY }, P);      // yesterday's orders meet today's close
    orderSet(set, { day: s.day, exposure: x, gateOn: mk.get(s.day).gate === 'ON', decisionClose: close(s.day), decidedAt: close(s.day), refClose: c });
    markSet(set, { day: s.day, close: c }, P); }
  const S = summarySet(set, P), first = sig[0].coins.find(q => q[0] === 'ETH')[3], second = sig[1].coins.find(q => q[0] === 'ETH')[3], last = sig[sig.length - 1].coins.find(q => q[0] === 'ETH')[3];
  assert.deepEqual([S.signal.from, S.signal.to, S.signal.closes, S.hold.closes, S.gate.closes, S.cash.closes], ['2026-11-28', '2026-12-18', 21, 21, 21, 21], 'one window for all four');
  // cash: nothing; gate alone: the gate was OFF on every one of these closes, so it is cash too
  assert.deepEqual([S.cash.returnPct, S.cash.trades, S.gate.returnPct, S.gate.trades], [0, 0, 0, 0]);
  // buy-and-hold: bought with everything at the second close (the first fill after the account opened), one fee, one slippage
  near(S.hold.returnPct, +((((10000 * 0.999) / (second * 1.0005)) * last) / 10000 * 100 - 100).toFixed(2), 0.011); assert.equal(S.hold.trades, 1);
  // the signal: one purchase of half (the 9 Dec BUY, filled at the 10 Dec close), still held
  const c10 = sig.find(s => s.day === '2026-12-10').coins.find(q => q[0] === 'ETH')[3];
  assert.equal(S.signal.trades, 1); near(S.signal.returnPct, +(((5000 + ((5000 * 0.999) / (c10 * 1.0005)) * last) / 10000 - 1) * 100).toFixed(2), 0.011);
  assert.ok(S.signal.maxDrawdownPct < 0 && S.signal.maxDrawdownPct > S.hold.maxDrawdownPct, 'half size, late entry: a shallower worst drop than holding');
  assert.equal(first > 0, true);
});

/* ───────── the scan keeps the paper record ───────── */
test('scan: orders wait for the scan after the alert went out, fills use that scan\'s price, and a restart repeats nothing', async () => {
  const market = makeMarket({ coins: 45, days: 500 }), END = Date.UTC(2026, 10, 9), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-paper-')), client = fakeClient(market), sent = [];
  const cfg = { ...config, universe: { ...config.universe, size: 30, candidates: 45 }, holdings: ['ETH'], track: ['BTC', 'ETH'], watch: [], signal: { ...config.signal, coins: ['BTC', 'ETH'] }, alerts: { ...config.alerts, heartbeatHourUTC: undefined } };
  const scan = async now => { client.now = now; return runScan({ client, now, dataDir: dir, config: shallowOk(cfg), model, notify: async t => { sent.push(t); } }); };
  const read = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  // sixty days, two scans a day: ten minutes after the close, and an hour later
  for (let d = 60; d >= 0; d--) { const t = END - d * DAY + DAY + 600e3; await scan(t); await scan(t + 3600e3); }
  const paper = read('paper.json'), card = read('scorecard.json');
  for (const sym of ['BTC', 'ETH']) { const A = paper.coins[sym].accounts, S = card.paper[sym];
    assert.deepEqual([S.signal.from, S.gate.from, S.hold.from, S.cash.from], Array(4).fill(paper.coins[sym].openedAt)); assert.equal(S.signal.closes, S.hold.closes); assert.ok(S.signal.closes >= 60);
    assert.deepEqual([S.cash.returnPct, S.cash.trades, S.hold.trades], [0, 0, 1]);
    for (const n of ['signal', 'gate', 'hold']) for (const f of A[n].fills) {
      // never at the decision close: at a later scan, after the alert (or the page) carried it
      assert.ok(Date.parse(f.at) >= Date.parse(f.decisionClose) + 600e3 + 300e3, `${sym} ${n} ${f.day}: filled ${f.at} for the close ${f.decisionClose}`);
      assert.ok(f.latencySeconds >= 900); assert.ok(f.fee > 0 && f.fillPrice !== f.observedPrice); }
    // cash + units × last close is the equity, to the cent
    const m = A.signal.marks.at(-1); near(m.equity, A.signal.cash + A.signal.units * m.close, 1e-9); assert.equal(S.signal.equity, +m.equity.toFixed(2)); }
  const gateFills = paper.coins.ETH.accounts.gate.fills.length; assert.ok(gateFills >= 2, 'the gate turned at least once in sixty days');
  const snap = fs.readFileSync(path.join(dir, 'paper.json'), 'utf8');
  await scan(client.now + 60e3); await scan(client.now + 120e3);
  assert.equal(fs.readFileSync(path.join(dir, 'paper.json'), 'utf8'), snap, 'a re-run of the same close changes nothing in the account');
});
