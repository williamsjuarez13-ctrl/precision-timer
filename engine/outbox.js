// PrecisionTimer engine — the notification OUTBOX: every alert is written down before anything is sent, and each
// attempt to send it is written down before and after.
//
// Why it exists (audit of 19 Dec 2026, docs/EVIDENCE.md section 12): the scan used to add an alert's id to a "sent"
// list BEFORE trying to deliver it and swallowed delivery errors, so an alert whose delivery failed was never tried
// again, and no record said whether any alert had arrived (none of the 39 published alerts carries a delivery field).
//
// The rules:
//   • an alert has a STABLE id (signal|2026-12-09, gate|…): enqueueing it twice is a no-op, so a re-run of the same
//     close can never produce a second copy, and an alert that was delivered is never sent again;
//   • the record is persisted (a) when the alert is decided, (b) when an attempt begins, (c) when it ends. A process
//     that dies anywhere in between leaves a record that says how far it got;
//   • an attempt ends as  accepted  (the provider confirmed),  rejected  (the provider refused — nothing was sent) or
//     unknown  (timeout, connection lost, or the process died mid-attempt: it may or may not have arrived);
//   • rejected → tried again later, a bounded number of times, then FAILED and shown as failed;
//   • unknown → tried again and marked "possible duplicate": for a signal, two copies are better than none;
//   • an alert that is still undelivered when it is too old to act on is FAILED as expired, not delivered days late;
//   • four times are kept apart: the close the alert is about (decisionClose), when the scan decided it (decidedAt),
//     when the data branch carrying it was pushed (publishedAt) and when the provider accepted it (deliveredAt).
//     When anything was DONE about it is a fifth time and belongs to whoever acted — the paper account records its
//     own fills (engine/paper.js); the timer places no trades.
//
// Pure functions over a plain object; scripts/scan.js and scripts/deliver.js do the file work and the sending.
export const OUTBOX_SCHEMA = 1;
export const POLICY = {
  maxAttempts: 6,                                  // then FAILED
  backoffMinutes: [0, 5, 30, 60, 120, 240],        // wait before attempt n+1 (the scan itself runs hourly)
  ttlHours: { signal: 48, gate: 48, event: 36, tier: 72, level: 6, heartbeat: 18, failure: 12 },   // too old to act on
  keep: 400,                                       // records kept in the file (newest)
  partChars: 3900,                                 // provider message size: a long alert goes out in parts
};
const iso = t => new Date(t).toISOString();
export const emptyOutbox = () => ({ schema: OUTBOX_SCHEMA, records: [] });
const find = (box, id) => box.records.find(r => r.id === id) || null;
export const partsOf = (text, n = POLICY.partChars) => { const out = []; for (let i = 0; i < text.length; i += n) out.push(text.slice(i, i + n)); return out.length ? out : ['']; };

// Decide an alert. → the new record, or null when the id is already on record (in any state).
export function enqueue(box, { id, kind, title, text, decisionClose = null }, now, { channel = 'telegram' } = {}) {
  if (find(box, id)) return null;
  const rec = { id, kind, title, text, parts: partsOf(text).length, partsAccepted: 0, channel,
    state: channel === 'none' ? 'page-only' : 'queued', attempts: [], nextAttemptAt: channel === 'none' ? null : iso(now),
    times: { decisionClose, decidedAt: iso(now), publishedAt: null, firstAttemptAt: null, deliveredAt: null } };
  box.records.push(rec); if (box.records.length > POLICY.keep) box.records.splice(0, box.records.length - POLICY.keep);
  return rec;
}

// At start-up: an attempt that began and never ended means the process died mid-send. Whether the provider got it is
// unknown, and the record says so. Also expire what is too old to act on.
export function recover(box, now) {
  const out = [];
  for (const r of box.records) {
    if (r.state === 'sending') { const a = r.attempts[r.attempts.length - 1]; if (a && !a.endedAt) Object.assign(a, { endedAt: iso(now), outcome: 'unknown', detail: 'the process stopped during this attempt' });
      r.state = 'uncertain'; r.nextAttemptAt = iso(now); out.push({ id: r.id, what: 'interrupted' }); }
    if ((r.state === 'queued' || r.state === 'uncertain') && expired(r, now)) { r.state = 'failed'; r.failedAt = iso(now); r.failure = `expired: still undelivered ${POLICY.ttlHours[r.kind] ?? 24} h after it was decided`; r.nextAttemptAt = null; out.push({ id: r.id, what: 'expired' }); }
  }
  return out;
}
const expired = (r, now) => now - Date.parse(r.times.decidedAt) > (POLICY.ttlHours[r.kind] ?? 24) * 3600e3;

// Stamp when the data branch carrying these alerts was pushed (the deliver step runs after the push).
export function markPublished(box, at) { for (const r of box.records) if (!r.times.publishedAt && r.state !== 'page-only') r.times.publishedAt = at; }

// Records whose next attempt is due, oldest decision first.
export const due = (box, now) => box.records.filter(r => (r.state === 'queued' || r.state === 'uncertain') && r.nextAttemptAt && Date.parse(r.nextAttemptAt) <= now)
  .sort((a, b) => (a.times.decidedAt < b.times.decidedAt ? -1 : 1));

// Begin an attempt (persist the outbox after this, BEFORE calling the provider). → the texts to send: only the parts
// the provider has not confirmed yet, the first one headed with what the reader needs to know about this delivery.
export function begin(rec, now) {
  const n = rec.attempts.length + 1, dup = rec.state === 'uncertain' || rec.attempts.some(a => a.outcome === 'unknown');
  rec.attempts.push({ n, startedAt: iso(now), endedAt: null, outcome: null, detail: null, providerId: null });
  rec.state = 'sending'; if (!rec.times.firstAttemptAt) rec.times.firstAttemptAt = iso(now);
  const lagH = (now - Date.parse(rec.times.decidedAt)) / 3600e3, head = [];
  if (dup) head.push('POSSIBLE DUPLICATE — an earlier attempt to send this may already have reached you.');
  if (lagH >= 1) head.push(`DELAYED — decided ${rec.times.decidedAt.slice(0, 16).replace('T', ' ')} UTC, sent ${lagH.toFixed(1)} h later (attempt ${n}).`);
  const parts = partsOf(rec.text).slice(rec.partsAccepted);
  if (head.length && parts.length) parts[0] = head.join('\n') + '\n\n' + parts[0];
  return { parts, attempt: n, duplicateRisk: dup };
}
// One part was confirmed by the provider (persisting after each part lets a retry resume instead of starting over).
export function partAccepted(rec, providerId = null) { rec.partsAccepted++; const a = rec.attempts[rec.attempts.length - 1]; if (a && providerId !== null && providerId !== undefined) a.providerId = String(providerId); }

// End an attempt. outcome: 'accepted' | 'rejected' | 'unknown'.
export function finish(rec, outcome, now, detail = null) {
  const a = rec.attempts[rec.attempts.length - 1]; Object.assign(a, { endedAt: iso(now), outcome, detail: detail ? String(detail).slice(0, 300) : null });
  if (outcome === 'accepted') { rec.state = 'delivered'; rec.times.deliveredAt = iso(now); rec.nextAttemptAt = null; return rec; }
  if (rec.attempts.length >= POLICY.maxAttempts) { rec.state = 'failed'; rec.failedAt = iso(now); rec.failure = `gave up after ${rec.attempts.length} attempts: ${a.detail || outcome}`; rec.nextAttemptAt = null; return rec; }
  rec.state = outcome === 'unknown' ? 'uncertain' : 'queued';
  rec.nextAttemptAt = iso(now + (POLICY.backoffMinutes[Math.min(rec.attempts.length, POLICY.backoffMinutes.length - 1)] || 0) * 60e3);
  return rec;
}

// Send whatever is due. send(text, { id, attempt, part }) resolves ({ providerId }? or anything) when the provider
// CONFIRMED the message, and throws otherwise; an error with .definite === true means the provider refused it and
// nothing was delivered — any other error leaves the outcome unknown. persist() is called before every provider call
// and after every result. → [{ id, outcome }]
export async function deliver(box, { send, persist = () => {}, now = () => Date.now(), log = () => {} }) {
  const results = [];
  for (const rec of due(box, now())) {
    const { parts, attempt } = begin(rec, now()); persist();
    let outcome = 'accepted', detail = null;
    for (let k = 0; k < parts.length; k++) {
      try { const res = await send(parts[k], { id: rec.id, attempt, part: rec.partsAccepted + 1, parts: rec.parts }); partAccepted(rec, res && res.providerId); persist(); }
      catch (e) { outcome = e && e.definite === true ? 'rejected' : 'unknown'; detail = `${rec.partsAccepted} of ${rec.parts} part(s) confirmed; then: ${e && e.message || e}`; log(`delivery ${outcome}: ${rec.id} — ${e && e.message || e}`); break; }
    }
    finish(rec, outcome, now(), detail); persist(); results.push({ id: rec.id, outcome });
  }
  return results;
}

// The state of delivery, for the page and the scan's summary.
//   status  'ok' | 'degraded' (something is waiting or was retried) | 'failing' (an alert failed, or is overdue) |
//           'no-channel' (nothing is configured to send alerts: they exist on the page only)
export function health(box, now, { channel = 'telegram' } = {}) {
  const R = box.records, week = now - 7 * 864e5, recent = R.filter(r => Date.parse(r.times.decidedAt) >= week);
  const waiting = R.filter(r => r.state === 'queued' || r.state === 'uncertain' || r.state === 'sending');
  const failed = recent.filter(r => r.state === 'failed'), delivered = recent.filter(r => r.state === 'delivered');
  const lag = delivered.map(r => (Date.parse(r.times.deliveredAt) - Date.parse(r.times.decidedAt)) / 1e3).sort((a, b) => a - b);
  const closeLag = delivered.filter(r => r.times.decisionClose).map(r => (Date.parse(r.times.deliveredAt) - Date.parse(r.times.decisionClose)) / 1e3).sort((a, b) => a - b);
  const oldest = waiting.length ? Math.max(...waiting.map(r => now - Date.parse(r.times.decidedAt))) / 1e3 : 0;
  const attempts = R.flatMap(r => r.attempts.filter(a => a.endedAt).map(a => ({ ...a, id: r.id }))).sort((a, b) => (a.endedAt < b.endedAt ? -1 : 1));
  const last = attempts[attempts.length - 1] || null, lastBad = [...attempts].reverse().find(a => a.outcome !== 'accepted') || null;
  const lastDelivered = R.filter(r => r.times.deliveredAt).map(r => r.times.deliveredAt).sort().pop() || null;
  const status = channel === 'none' ? 'no-channel' : failed.some(r => now - Date.parse(r.failedAt || r.times.decidedAt) < 48 * 3600e3) || oldest > 2 * 3600 ? 'failing' : waiting.length || delivered.some(r => r.attempts.length > 1) && lastBad && now - Date.parse(lastBad.endedAt) < 24 * 3600e3 ? 'degraded' : 'ok';
  const med = a => (a.length ? Math.round(a[Math.floor(a.length / 2)]) : null);
  return { status, channel, checkedAt: iso(now), waiting: waiting.length, uncertain: R.filter(r => r.state === 'uncertain').length, failed7d: failed.length, delivered7d: delivered.length,
    pageOnly7d: recent.filter(r => r.state === 'page-only').length, oldestWaitingSeconds: Math.round(oldest), lastDeliveredAt: lastDelivered, lastAttemptAt: last ? last.endedAt : null,
    lastError: lastBad ? { at: lastBad.endedAt, id: lastBad.id, outcome: lastBad.outcome, detail: lastBad.detail } : null,
    medianDecisionToDeliverySeconds: med(lag), medianCloseToDeliverySeconds: med(closeLag) };
}

// The page's alert feed: the outbox, without the machinery. `delivered` is true / false / null (null = page only).
export const feedOf = box => box.records.map(r => ({ id: r.id, at: r.times.decidedAt, kind: r.kind, title: r.title, text: r.text,
  delivered: r.state === 'delivered' ? true : r.state === 'page-only' ? null : false, state: r.state, attempts: r.attempts.length,
  decisionClose: r.times.decisionClose, publishedAt: r.times.publishedAt, deliveredAt: r.times.deliveredAt, ...(r.failure ? { failure: r.failure } : {}),
  ...(r.attempts.some(a => a.outcome === 'unknown') ? { possibleDuplicate: true } : {}) }));
