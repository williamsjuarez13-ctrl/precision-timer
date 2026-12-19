// Vercel Serverless Function — /api/board
// Builds the measured board on demand with the same engine the hourly scan uses. The page falls
// back to this when the scan's data branch is missing or stale, so the board works the moment the
// files are deployed — before (or without) the GitHub Action. It keeps no state: the ledger,
// scorecard and alerts exist only where the scan writes them.
//
// What it builds is a REPLAY under today's rules. What was issued is the record (engine/issued.js), so the published
// book (issued.json on the data branch) is read and laid over the board: the board then shows the issued signals, or —
// for a close the scan has not issued yet — that close applied to the book and marked provisional. If the book cannot
// be read the board says so (board.issued = null) and the page labels it a replay. Nothing is written from here.
import config from '../pt.config.js';
import model from '../model/model.js';
import { makeClient } from '../engine/data.js';
import { fetchBoard } from '../engine/live.js';
import { overlayBook } from '../engine/issued.js';

async function readIssued() {
  try { const r = await fetch(`https://raw.githubusercontent.com/${config.repo}/${config.dataBranch}/issued.json?t=${Math.floor(Date.now() / 300e3)}`, { signal: AbortSignal.timeout(4000) }); return r.ok ? await r.json() : null; } catch { return null; }
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  try {
    // this function runs in Frankfurt (vercel.json regions), where api.binance.com is reachable;
    // the proxy fallback would call this same deployment, so it is switched off here
    const file = await readIssued(), freeze = file && file.decision ? { day: file.decision.day, candidates: file.decision.candidates } : null;
    const { board, seriesList } = await fetchBoard({ client: makeClient({ ...config.data, proxy: null }), config, model, freeze });
    const coins = Object.fromEntries(Object.keys(board.signals || {}).map(sym => [sym, seriesList.find(S => S.sym === sym) || null]));
    overlayBook(board, file, { coins, btc: seriesList.find(S => S.sym === 'BTC') || null, C: config.signal.capitulation, R: config.regime });
    board.mode = 'on-demand';
    res.setHeader('Cache-Control', 's-maxage=600, stale-while-revalidate=1800');
    return res.status(200).json(board);
  } catch (e) {
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: 'board unavailable', detail: String(e && e.message || e) });
  }
}
