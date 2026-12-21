#!/usr/bin/env node
// PrecisionTimer — send what is waiting in the outbox.
//
//   node scripts/deliver.js --data-dir data [--published-at 2026-12-20T00:09:41Z]
//
// The Action runs this AFTER it has pushed the data branch, so an alert never reaches you before the record it
// refers to (ledger, board, issued book) is public; --published-at stamps that moment on every alert not stamped yet.
// It can be run any number of times: an alert that was delivered is never sent again, one whose earlier attempt has
// an unknown outcome is re-sent marked "possible duplicate", one that keeps failing is given up on after a fixed
// number of attempts and shown as failed (engine/outbox.js has the rules).
//
// Exit code: 0 when nothing is waiting afterwards; 3 when something is still undelivered (the Action run goes red —
// the data it wrote is pushed regardless).
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deliverOutbox, telegramNotifier } from './scan.js';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
  const dataDir = path.resolve(opt('--data-dir') || path.join(ROOT, 'data')), publishedAt = opt('--published-at');
  const { TELEGRAM_BOT_TOKEN: tok, TELEGRAM_CHAT_ID: chat } = process.env, notify = tok && chat ? telegramNotifier(tok, chat) : null;
  const out = await deliverOutbox({ dataDir, notify, publishedAt: publishedAt && !Number.isNaN(Date.parse(publishedAt)) ? new Date(publishedAt).toISOString() : null, log: m => console.error(m) });
  console.log(JSON.stringify({ ok: true, telegram: !!notify, attempts: out.results, delivery: out.health.status, waiting: out.health.waiting, failed7d: out.health.failed7d }));
  process.exit(out.health.waiting > 0 || out.health.status === 'failing' ? 3 : 0);
}
