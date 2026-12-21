// Delivery: the outbox (audit of 19 Dec 2026, stage 2). Every case the brief asks for is here with the provider
// simulated: failure then success on a rescan of the same close, interruption before sending, interruption after the
// provider accepted but before that was recorded, a timeout with unknown acceptance, and dedupe after acknowledgement.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DAY } from '../engine/series.js';
import { emptyOutbox, enqueue, recover, due, begin, finish, deliver, health, feedOf, markPublished, POLICY } from '../engine/outbox.js';
import { runScan, deliverOutbox, telegramNotifier, writeAtomic } from '../scripts/scan.js';
import config from '../pt.config.js';
import model from '../model/model.js';
import { makeMarket, fakeClient, shallowOk } from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const END = Date.UTC(2026, 10, 9), T0 = END + DAY + 600e3;   // 00:10 UTC on 10 Nov: ten minutes after the 9 Nov close
const refuse = msg => Object.assign(new Error(msg), { definite: true });
// one alert per day is enough to exercise delivery: the daily summary
const setup = () => { const market = makeMarket({ coins: 45, days: 500 }), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-outbox-')), client = fakeClient(market);
  const cfg = { ...config, universe: { ...config.universe, size: 20, candidates: 24 }, holdings: ['ETH'], track: ['BTC', 'ETH'], watch: [], signal: { ...config.signal, coins: ['BTC', 'ETH'] }, alerts: { ...config.alerts, heartbeatHourUTC: 0 } };
  const scan = async (now, extra = {}) => { client.now = now; return runScan({ client, now, dataDir: dir, config: shallowOk(cfg), model, ...extra }); };
  const read = f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')), rec = id => read('outbox.json').records.find(r => r.id === id);
  return { dir, scan, read, rec, id: 'heartbeat|2026-11-10' }; };

test('before: the published alert record cannot say whether anything arrived, and shows how late the scan was', () => {
  const A = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/audit/2026-12-19/frozen/alerts.json'), 'utf8'));
  assert.equal(A.length, 39); assert.equal(A.filter(a => 'delivered' in a).length, 0, 'not one of them carries a delivery field');
  const lagH = id => { const a = A.find(x => x.id === id); return (Date.parse(a.at) - (Date.parse(id.split('|')[1] + 'T00:00:00Z') + DAY)) / 3600e3; };
  assert.equal(lagH('signal|2026-12-09').toFixed(2), '6.70', 'BTC BUY, ETH BUY: recorded 6 h 42 min after the close it was about');
  assert.equal(lagH('signal|2026-12-04').toFixed(2), '4.18');
});

test('provider failure, then success on a rescan of the same close: delivered once, and the record shows both attempts', async () => {
  const T = setup(), sent = []; let up = false; const notify = async t => { if (!up) throw refuse('Telegram HTTP 403: bot was blocked'); sent.push(t); return { providerId: 501 }; };
  const a = await T.scan(T0, { notify });
  assert.deepEqual([a.alerts, a.delivered, a.delivery, a.waiting], [1, 0, 'degraded', 1]);
  let r = T.rec(T.id); assert.deepEqual([r.state, r.attempts.length, r.attempts[0].outcome], ['queued', 1, 'rejected']); assert.match(r.attempts[0].detail, /0 of 1 part\(s\) confirmed; then: Telegram HTTP 403/);
  assert.deepEqual(T.read('alerts.json').filter(x => x.id === T.id).map(x => [x.delivered, x.state, x.attempts]), [[false, 'queued', 1]], 'the page shows it as not delivered');
  // (the scan this replaces had already filed the id as sent at this point: it was never tried again)
  up = true; const b = await T.scan(T0 + 10 * 60e3, { notify });   // same close, ten minutes later
  assert.deepEqual([b.alerts, b.delivered, b.waiting], [0, 1, 0]); assert.equal(sent.length, 1); assert.ok(!/POSSIBLE DUPLICATE/.test(sent[0]), 'a refusal is not a possible duplicate');
  r = T.rec(T.id); assert.deepEqual([r.state, r.attempts.map(x => x.outcome), r.attempts[1].providerId], ['delivered', ['rejected', 'accepted'], '501']);
  const c = await T.scan(T0 + 70 * 60e3, { notify }); assert.deepEqual([c.alerts, c.delivered, sent.length], [0, 0, 1], 'and never again');
  assert.equal(T.read('alerts.json').find(x => x.id === T.id).delivered, true);
});

test('a retry waits its turn: a refused alert is not hammered on every pass', async () => {
  const T = setup(); let calls = 0; const notify = async () => { calls++; throw refuse('Telegram HTTP 429'); };
  await T.scan(T0, { notify }); assert.equal(calls, 1);
  await T.scan(T0 + 2 * 60e3, { notify }); assert.equal(calls, 1, 'two minutes later: the back-off (5 min) has not passed');
  await T.scan(T0 + 6 * 60e3, { notify }); assert.equal(calls, 2);
});

test('interrupted before sending: the alert was on record first, so the next run sends it — once', async () => {
  const T = setup(), sent = [], notify = async t => { sent.push(t); };
  // the deciding run writes everything and stops before any delivery (the Action's --no-deliver phase, or a crash there)
  const a = await T.scan(T0, { deliverNow: false, channel: 'telegram' });
  assert.deepEqual([a.alerts, a.delivered, a.waiting], [1, 0, 1]); assert.deepEqual([T.rec(T.id).state, T.rec(T.id).attempts.length], ['queued', 0]); assert.equal(sent.length, 0);
  assert.ok(fs.existsSync(path.join(T.dir, 'issued.json')) && fs.existsSync(path.join(T.dir, 'board.json')), 'the record it refers to is written');
  const d1 = await deliverOutbox({ dataDir: T.dir, notify, now: () => T0 + 95e3, publishedAt: new Date(T0 + 90e3).toISOString() });
  assert.deepEqual(d1.results, [{ id: T.id, outcome: 'accepted' }]); assert.equal(sent.length, 1);
  const d2 = await deliverOutbox({ dataDir: T.dir, notify, now: () => T0 + 200e3 }); assert.deepEqual(d2.results, []); assert.equal(sent.length, 1);
  // four different moments, kept apart
  const t = T.rec(T.id).times; assert.deepEqual([t.decisionClose, t.decidedAt, t.publishedAt, t.deliveredAt], [null, '2026-11-10T00:10:00.000Z', '2026-11-10T00:11:30.000Z', '2026-11-10T00:11:35.000Z']);
});

test('interrupted after the provider accepted but before that was recorded: re-sent, marked as a possible duplicate', async () => {
  const T = setup(), sent = [], notify = async t => { sent.push(t); return { providerId: sent.length }; };
  await T.scan(T0, { deliverNow: false, channel: 'telegram' });
  // the process begins the attempt, records that it began, the provider takes the message … and the process dies
  const f = path.join(T.dir, 'outbox.json'), box = JSON.parse(fs.readFileSync(f, 'utf8')), rec = box.records.find(r => r.id === T.id);
  const { parts } = begin(rec, T0 + 60e3); writeAtomic(f, JSON.stringify(box)); await notify(parts[0]);
  assert.equal(T.rec(T.id).state, 'sending'); assert.equal(T.rec(T.id).attempts[0].endedAt, null);
  // restart: the unfinished attempt is closed as "unknown", and the alert goes out again saying it may be a repeat
  const d = await deliverOutbox({ dataDir: T.dir, notify, now: () => T0 + 5 * 60e3 });
  assert.deepEqual(d.results, [{ id: T.id, outcome: 'accepted' }]); assert.equal(sent.length, 2);
  assert.ok(!/POSSIBLE DUPLICATE/.test(sent[0])); assert.match(sent[1], /^POSSIBLE DUPLICATE — an earlier attempt to send this may already have reached you\./);
  const r = T.rec(T.id); assert.deepEqual(r.attempts.map(a => [a.outcome, a.detail]), [['unknown', 'the process stopped during this attempt'], ['accepted', null]]);
  assert.equal(T.read('alerts.json').find(x => x.id === T.id).possibleDuplicate, true);
  assert.equal((await deliverOutbox({ dataDir: T.dir, notify, now: () => T0 + 9 * 60e3 })).results.length, 0);
});

test('timeout with unknown acceptance: neither assumed delivered nor assumed lost', async () => {
  const T = setup(), sent = []; let mode = 'timeout'; const notify = async t => { if (mode === 'timeout') throw new Error('Telegram: no answer (timed out after 15 s)'); sent.push(t); };
  const a = await T.scan(T0, { notify }); assert.equal(a.delivered, 0);
  let r = T.rec(T.id); assert.deepEqual([r.state, r.attempts[0].outcome], ['uncertain', 'unknown']);
  assert.equal(T.read('alerts.json').find(x => x.id === T.id).delivered, false, 'unknown is shown as not delivered');
  mode = 'ok'; await T.scan(T0 + 10 * 60e3, { notify });
  assert.equal(sent.length, 1); assert.match(sent[0], /^POSSIBLE DUPLICATE/); assert.equal(T.rec(T.id).state, 'delivered');
});

test('dedupe: an acknowledged alert is never sent again, and ids the old scan had filed as sent are honoured', async () => {
  const box = emptyOutbox(), sent = [], A = { id: 'signal|2026-12-09', kind: 'signal', title: 'BTC BUY, ETH BUY', text: 'SIGNAL CHANGE at the 2026-12-09 close', decisionClose: '2026-12-10T00:00:00.000Z' };
  assert.ok(enqueue(box, A, T0)); assert.equal(enqueue(box, A, T0 + 1), null, 'the same id twice is one alert');
  await deliver(box, { send: async t => { sent.push(t); }, now: () => T0 + 5e3 });
  assert.equal(enqueue(box, { ...A, text: 'a re-run words it differently' }, T0 + 3600e3), null); assert.equal(due(box, T0 + 7200e3).length, 0);
  await deliver(box, { send: async t => { sent.push(t); }, now: () => T0 + 7200e3 }); assert.equal(sent.length, 1);
  // migration: state.sent from the old scan lists today's summary as sent — it is not sent a second time
  const T = setup(); fs.writeFileSync(path.join(T.dir, 'state.json'), JSON.stringify({ runs: 7, sent: [T.id], tiers: {}, touchAlerted: {}, lastPrice: {} }));
  const out = await T.scan(T0, { notify: async t => { sent.push(t); } }); assert.equal(out.alerts, 0); assert.equal(sent.length, 1); assert.deepEqual(T.read('state.json').sent, [T.id], 'kept, and no longer added to');
});

test('bounded retries, expiry, and a health figure that says so', async () => {
  const box = emptyOutbox(); let t = T0; enqueue(box, { id: 'gate|2026-11-09', kind: 'gate', title: 'Exposure gate ON', text: 'x' }, t);
  for (let k = 0; k < 20; k++) { await deliver(box, { send: async () => { throw refuse('HTTP 403'); }, now: () => t }); t += 6 * 3600e3 / 5; }
  const r = box.records[0]; assert.deepEqual([r.state, r.attempts.length], ['failed', POLICY.maxAttempts]); assert.match(r.failure, /gave up after 6 attempts/);
  assert.equal(due(box, t + 30 * DAY).length, 0, 'a failed alert is not retried for ever');
  let h = health(box, t); assert.deepEqual([h.status, h.failed7d, h.waiting, h.lastError.outcome], ['failing', 1, 0, 'rejected']);
  // an alert still undelivered when it is too old to act on is failed as expired — not delivered days late
  const b2 = emptyOutbox(); enqueue(b2, { id: 'signal|2026-11-09', kind: 'signal', title: 'ETH BUY', text: 'x' }, T0); recover(b2, T0 + 47 * 3600e3); assert.equal(b2.records[0].state, 'queued');
  recover(b2, T0 + 49 * 3600e3); assert.equal(b2.records[0].state, 'failed'); assert.match(b2.records[0].failure, /expired: still undelivered 48 h/);
  // waiting more than two hours counts as failing even before the attempts run out
  const b3 = emptyOutbox(); enqueue(b3, { id: 'signal|2026-11-08', kind: 'signal', title: 'ETH BUY', text: 'x' }, T0);
  assert.equal(health(b3, T0 + 60e3).status, 'degraded'); assert.equal(health(b3, T0 + 3 * 3600e3).status, 'failing');
  // healthy: delivered first time
  const b4 = emptyOutbox(); enqueue(b4, { id: 'signal|2026-11-07', kind: 'signal', title: 'ETH BUY', text: 'x', decisionClose: new Date(T0 - 600e3).toISOString() }, T0);
  await deliver(b4, { send: async () => ({ providerId: 9 }), now: () => T0 + 20e3 }); h = health(b4, T0 + 60e3);
  assert.deepEqual([h.status, h.delivered7d, h.medianDecisionToDeliverySeconds, h.medianCloseToDeliverySeconds], ['ok', 1, 20, 620]);
});

test('no channel configured: alerts exist on the page only, and the health figure says exactly that', async () => {
  const T = setup(), out = await T.scan(T0);   // no notify
  assert.deepEqual([out.alerts, out.delivered, out.delivery], [1, 0, 'no-channel']);
  assert.deepEqual([T.rec(T.id).state, T.read('alerts.json').find(x => x.id === T.id).delivered, T.read('delivery.json').status], ['page-only', null, 'no-channel']);
  // a channel added later does not replay old page-only alerts
  const sent = []; await deliverOutbox({ dataDir: T.dir, notify: async t => { sent.push(t); }, now: () => T0 + 3600e3 }); assert.equal(sent.length, 0);
});

test('a long alert goes out in parts and a retry resumes after the last confirmed part', async () => {
  const box = emptyOutbox(), text = 'A'.repeat(3900) + 'B'.repeat(3900) + 'C'.repeat(200), got = []; let fail = 2;
  enqueue(box, { id: 'events|2026-11-09', kind: 'event', title: 'events', text }, T0);
  const send = async (t, meta) => { if (meta.part === fail) throw new Error('socket hang up'); got.push([meta.part, t]); };
  await deliver(box, { send, now: () => T0 + 1e3 });
  assert.deepEqual([box.records[0].state, box.records[0].partsAccepted, got.map(x => x[0])], ['uncertain', 1, [1]]);
  fail = 0; await deliver(box, { send, now: () => T0 + 10 * 60e3 });
  assert.deepEqual([box.records[0].state, got.map(x => x[0])], ['delivered', [1, 2, 3]], 'part 1 is not sent twice');
  assert.match(got[1][1], /^POSSIBLE DUPLICATE/); assert.ok(got[1][1].endsWith('B'.repeat(3900))); assert.equal(got[2][1], 'C'.repeat(200));
});

test('the times of an alert about a close: close, decision, publication, delivery', async () => {
  const box = emptyOutbox(); enqueue(box, { id: 'signal|2026-12-09', kind: 'signal', title: 'BTC BUY, ETH BUY', text: 'x', decisionClose: '2026-12-10T00:00:00.000Z' }, Date.parse('2026-12-10T00:07:12Z'));
  markPublished(box, '2026-12-10T00:07:55.000Z'); await deliver(box, { send: async () => ({ providerId: 77 }), now: () => Date.parse('2026-12-10T00:08:03Z') });
  markPublished(box, '2026-12-10T01:07:00.000Z');   // a later push does not move the first publication
  assert.deepEqual(box.records[0].times, { decisionClose: '2026-12-10T00:00:00.000Z', decidedAt: '2026-12-10T00:07:12.000Z', publishedAt: '2026-12-10T00:07:55.000Z', firstAttemptAt: '2026-12-10T00:08:03.000Z', deliveredAt: '2026-12-10T00:08:03.000Z' });
  const f = feedOf(box)[0]; assert.deepEqual([f.delivered, f.state, f.decisionClose, f.publishedAt, f.deliveredAt], [true, 'delivered', '2026-12-10T00:00:00.000Z', '2026-12-10T00:07:55.000Z', '2026-12-10T00:08:03.000Z']);
  // a delivery that happens hours after the decision says so at the top of the message
  const late = emptyOutbox(), got = []; enqueue(late, { id: 'signal|2026-12-08', kind: 'signal', title: 't', text: 'body' }, T0); await deliver(late, { send: async t => { got.push(t); }, now: () => T0 + 6.7 * 3600e3 });
  assert.match(got[0], /^DELAYED — decided 2026-11-10 00:10 UTC, sent 6\.7 h later \(attempt 1\)\.\n\nbody$/);
});

test('Telegram: only a confirmed message counts; a refusal is definite, anything else is unknown', async () => {
  const mk = (status, body, boom = null) => telegramNotifier('TOKEN', 'CHAT', { fetchImpl: async (url, init) => { if (boom) throw boom; assert.match(url, /\/botTOKEN\/sendMessage$/); assert.equal(JSON.parse(init.body).chat_id, 'CHAT'); return { ok: status >= 200 && status < 300, status, json: async () => body }; } });
  assert.deepEqual(await mk(200, { ok: true, result: { message_id: 4242 } })('hi'), { providerId: 4242 });
  const err = async p => { try { await p; return null; } catch (e) { return e; } };
  let e = await err(mk(403, { ok: false, description: 'Forbidden: bot was blocked by the user' })('hi')); assert.equal(e.definite, true); assert.match(e.message, /Telegram HTTP 403: Forbidden/);
  e = await err(mk(502, null)('hi')); assert.equal(e.definite, undefined, '5xx: it may have gone out');
  e = await err(mk(200, { ok: false })('hi')); assert.equal(e.definite, undefined, 'HTTP 200 without ok:true is not a confirmation');
  e = await err(mk(0, null, Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }))('hi')); assert.equal(e.definite, undefined); assert.match(e.message, /no answer \(timed out after 15 s\)/);
});

test('the alert list keeps what was published before the outbox existed, untouched', async () => {
  const T = setup(), old = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/audit/2026-12-19/frozen/alerts.json'), 'utf8')).slice(-5);
  fs.writeFileSync(path.join(T.dir, 'alerts.json'), JSON.stringify(old));
  await T.scan(T0, { notify: async () => ({ providerId: 1 }) }); await T.scan(T0 + 3600e3, { notify: async () => ({ providerId: 2 }) });
  const feed = T.read('alerts.json'); assert.deepEqual(feed.slice(0, 5), old, 'the old records are byte-for-byte what they were: no delivery state is invented for them');
  assert.deepEqual(feed.slice(5).map(a => [a.id, a.delivered]), [[T.id, true]]);
});
