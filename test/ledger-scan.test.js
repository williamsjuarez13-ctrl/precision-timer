import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DAY } from '../engine/series.js';
import { scoreDue, scorecard } from '../engine/ledger.js';
import { runScan } from '../scripts/scan.js';
import config from '../pt.config.js';
import model from '../model/model.js';
import { makeMarket, fakeClient, shallowOk } from './helpers.js';

test('ledger: a range forecast is scored once, at maturity, against the frozen levels', async () => {
  const e = { type: 'bands', id: 'bands|2026-01-01|X|7', day: '2026-01-01', due: '2026-01-08', sym: 'X', k: 7, ref: 100, sigma: 0.03, q: { p05: 80, p10: 85, p25: 93, p50: 100, p75: 107, p90: 116, p95: 122 } };
  const closeOn = async () => 118;
  assert.equal((await scoreDue([e], '2026-01-07', closeOn, null)).length, 0);            // not matured yet
  const [s] = await scoreDue([e], '2026-01-08', closeOn, null);
  assert.deepEqual([s.in80, s.in50, s.below05, s.above95], [false, false, false, false]);
  assert.equal((await scoreDue([e, s], '2026-01-09', closeOn, null)).length, 0);         // never twice
  assert.equal((await scoreDue([e], '2026-01-08', async () => null, null)).length, 0);   // no price → stays pending
});

test('ledger: plans are frozen — stop wins a same-day tie, otherwise first touch, otherwise mark at the time limit', async () => {
  const plan = { entry: 100, stop: 95, target: 110, days: 3 }, mk = (id) => ({ type: 'event', id, day: '2026-01-01', due: '2026-01-04', sym: 'X', event: 'IGNITION', tier: 'leader', rank: 3, plan });
  const run = async bars => (await scoreDue([mk('e')], '2026-01-04', null, async () => bars))[0];
  assert.deepEqual([(await run([[0, 100, 111, 94, 100], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]])).outcome, (await run([[0, 100, 111, 94, 100], [0, 0, 0, 0, 0], [0, 0, 0, 0, 0]])).R], ['stop', -1]);
  const t = await run([[0, 100, 104, 99, 103], [0, 103, 111, 102, 109], [0, 109, 109, 90, 91]]); assert.equal(t.outcome, 'target'); assert.equal(t.R, 2);
  const o = await run([[0, 100, 104, 99, 103], [0, 103, 105, 102, 104], [0, 104, 106, 101, 102.5]]); assert.equal(o.outcome, 'time'); assert.equal(o.R, 0.5);
  assert.equal(await run([[0, 100, 104, 99, 103]]), undefined);                           // candles missing → not scored
});

test('scan: forty simulated daily runs build a ledger with no duplicates, score what matures, and keep state', async () => {
  const market = makeMarket({ coins: 45, days: 500 }), END = Date.UTC(2026, 10, 9);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-test-')), client = fakeClient(market), sent = [];
  const cfg = { ...config, universe: { ...config.universe, size: 30, candidates: 45 }, holdings: ['ETH', 'C03'], track: ['BTC', 'ETH', 'C03', 'C04'], watch: [{ sym: 'ETH', level: 1e-6, label: 'far below' }],
    alerts: { ...config.alerts, heartbeatHourUTC: 0 } };
  let out;
  for (let d = 40; d >= 0; d--) { const now = END - d * DAY + DAY + 600e3; client.now = now; out = await runScan({ client, now, dataDir: dir, config: shallowOk(cfg), model, notify: async t => sent.push(t) }); }
  const lines = fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const ids = lines.filter(l => l.id).map(l => l.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate ledger ids');
  assert.equal(lines.filter(l => l.type === 'market').length, 41);
  const card = JSON.parse(fs.readFileSync(path.join(dir, 'scorecard.json'), 'utf8'));
  assert.equal(card.bands[7].n, 4 * 34);                       // 4 tracked coins × the 34 closes whose 7-day forecasts have matured
  assert.equal(card.bands[30].n, 4 * 11); assert.equal(card.rank[7].n, 34); assert.equal(card.gate.days, 40);
  assert.equal(sent.filter(t => t.startsWith('PrecisionTimer daily')).length, 41);   // one heartbeat a day
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(state.lastLedgerDay, '2026-11-09'); assert.equal(state.runs, 41); assert.equal(out.asOf, '2026-11-09');
  // a second run in the same hour adds nothing and sends nothing
  const before = fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').length, n = sent.length;
  await runScan({ client, now: client.now + 60e3, dataDir: dir, config: shallowOk(cfg), model, notify: async t => sent.push(t) });
  assert.equal(fs.readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').length, before); assert.equal(sent.length, n);
  assert.ok(JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8')).levels.some(l => l.kind === 'watch' && l.touch30 < 0.01));
});

test('scan: when the exchange is unreachable from this host it uses the deployed board endpoint and still logs and scores', async () => {
  const market = makeMarket({ coins: 45, days: 500 }), END = Date.UTC(2026, 10, 9), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-test-'));
  const cfg = { ...config, universe: { ...config.universe, size: 30, candidates: 45 }, holdings: ['ETH'], track: ['BTC', 'ETH'], watch: [], alerts: { ...config.alerts, heartbeatHourUTC: undefined } };
  const good = fakeClient(market), { fetchBoard } = await import('../engine/live.js');
  // a client that cannot list tickers (direct access blocked) but can still fetch single candle series (the proxy path)
  const blocked = { ...good, tickers: async () => { throw new Error('HTTP 451'); }, daily: good.daily.bind(good) };
  let out;
  for (let d = 8; d >= 0; d--) { const now = END - d * DAY + DAY + 600e3; good.now = now;
    out = await runScan({ client: blocked, now, dataDir: dir, config: shallowOk(cfg), model, fallbackBoard: async () => (await fetchBoard({ client: good, now, config: shallowOk(cfg), model })).board }); }
  const card = JSON.parse(fs.readFileSync(path.join(dir, 'scorecard.json'), 'utf8')), board = JSON.parse(fs.readFileSync(path.join(dir, 'board.json'), 'utf8'));
  assert.equal(card.daysLogged, 9); assert.equal(card.bands[7].n, 2 * 2); assert.equal(card.rank[7].n, 2);
  assert.match(board.source, /board endpoint/); assert.equal(out.asOf, '2026-11-09');
  await assert.rejects(runScan({ client: blocked, now: END + DAY + 600e3, dataDir: dir, config: shallowOk(cfg), model }), /451/);                       // no fallback configured → loud
  await assert.rejects(runScan({ client: blocked, now: END + DAY + 600e3, dataDir: dir, config: shallowOk(cfg), model, fallbackBoard: async () => ({}) }), /nothing usable/);
});

test('scan: fails loudly when data is incomplete or stale, and leaves the previous board untouched', async () => {
  const market = makeMarket({ coins: 45, days: 500 }), END = Date.UTC(2026, 10, 9), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pt-test-'));
  const cfg = { ...config, universe: { ...config.universe, size: 30, candidates: 45 }, holdings: [], track: ['BTC'], watch: [] };
  const bad = fakeClient(market, { failing: new Set([...market.keys()].filter((_, i) => i % 2 === 1 && i > 1)) }); bad.now = END + DAY + 600e3;
  await assert.rejects(runScan({ client: bad, now: bad.now, dataDir: dir, config: shallowOk(cfg), model }), /data incomplete/);
  const stale = fakeClient(market); stale.now = END + DAY + 600e3;
  await assert.rejects(runScan({ client: { ...stale, tickers: stale.tickers.bind(stale), daily: (s, l) => stale.daily(s, l, END - 3 * DAY) }, now: END + 2 * DAY, dataDir: dir, config: shallowOk(cfg), model }), /stale data/);
  assert.ok(!fs.existsSync(path.join(dir, 'board.json')));
});

/* ───────── forward results by version (audit of 19 Dec 2026, stage 3) ───────── */
import { versionOf } from '../engine/ledger.js';
import { fileURLToPath as _f } from 'node:url';

test('scorecard: forward results are kept apart by the version that made the forecast; untagged history is "unknown"', () => {
  const V1 = '16.0.0|aaaaaaaa|bbbbbbbb', V2 = '16.0.0|aaaaaaaa|cccccccc';   // same engine and rules, a re-measured model
  const band = (day, v, hit) => [{ type: 'bands', id: `bands|${day}|ETH|7`, day, due: day, sym: 'ETH', k: 7, ref: 100, sigma: 0.03, q: { p05: 80, p10: 85, p25: 92, p50: 100, p75: 108, p90: 118, p95: 125 }, ...(v ? { v } : {}) },
    { type: 'score', ref: `bands|${day}|ETH|7`, kind: 'bands', day, sym: 'ETH', horizon: 7, close: hit ? 100 : 70, in80: hit, in50: hit, below05: !hit, above95: false, ret: hit ? 0 : -0.3 }];
  const mkt = (day, eth, v) => ({ type: 'market', id: `market|${day}`, day, trend: 0, gate: 'OFF', btc: 50000, eth, ...(v ? { v } : {}) });
  const sig = (day, x, close, v) => ({ type: 'signal', id: `signal|${day}`, day, coins: [['ETH', x, 'HOLD', close]], ...(v ? { v } : {}) });
  const L = [
    ...band('2026-12-01', null, true), ...band('2026-12-02', null, false),                                  // written before tags existed
    ...band('2026-12-03', V1, true), ...band('2026-12-04', V1, true), ...band('2026-12-05', V1, true), ...band('2026-12-06', V1, false),
    ...band('2026-12-07', V2, false),
    mkt('2026-12-01', 100), mkt('2026-12-02', 110), mkt('2026-12-03', 121, V1), mkt('2026-12-04', 121, V1), mkt('2026-12-05', 133.1, V2),
    sig('2026-12-01', 1, 100), sig('2026-12-02', 1, 110), sig('2026-12-03', 0.5, 121, V1), sig('2026-12-04', 0.5, 121, V1), sig('2026-12-05', 0, 133.1, V2),
  ];
  const card = scorecard(L);
  assert.deepEqual(card.versions.sort(), ['unknown', V1, V2].sort()); assert.equal(versionOf({}), 'unknown');
  // pooled, as before — and the same seven forecasts split three ways
  assert.deepEqual([card.bands[7].n, card.bands[7].in80], [7, 0.571]);
  assert.deepEqual([card.byVersion.unknown.bands[7].n, card.byVersion.unknown.bands[7].in80], [2, 0.5]);
  assert.deepEqual([card.byVersion[V1].bands[7].n, card.byVersion[V1].bands[7].in80, card.byVersion[V1].model], [4, 0.75, 'bbbbbbbb']);
  assert.deepEqual([card.byVersion[V2].bands[7].n, card.byVersion[V2].bands[7].in80, card.byVersion[V2].engine], [1, 0, '16.0.0']);
  // a day's result belongs to the version that issued the close it starts from: the last "unknown" day ends on V1's first close
  assert.deepEqual(card.byVersion.unknown.signal.ETH, { days: 2, holdPct: 21, signalPct: 21, changes: 0 });       // 100 → 110 → 121, fully in
  assert.deepEqual(card.byVersion[V1].signal.ETH, { days: 2, holdPct: 10, signalPct: 5, changes: 0 });            // 121 → 121 → 133.1 at half size
  assert.equal(card.byVersion[V2].signal, null, 'one close is not a result yet');
  assert.deepEqual([card.byVersion.unknown.daysLogged, card.byVersion[V1].daysLogged, card.byVersion[V2].daysLogged, card.daysLogged], [2, 2, 1, 5]);
  // the published record as it stands: every line is from before the tags, and the split reproduces the pooled figures exactly
  const frozen = fs.readFileSync(path.join(path.dirname(_f(import.meta.url)), '../docs/audit/2026-12-19/frozen/ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)), fc = scorecard(frozen);
  assert.deepEqual(fc.versions, ['unknown']); assert.deepEqual(fc.byVersion.unknown.bands, fc.bands); assert.deepEqual(fc.byVersion.unknown.signal, fc.signal); assert.deepEqual(fc.byVersion.unknown.rank, fc.rank);
  assert.deepEqual([fc.bands[7].n, fc.bands[7].in80, fc.bands[30].n, fc.bands[30].in80, fc.signal.ETH.signalPct, fc.signal.ETH.holdPct, fc.signal.BTC.signalPct, fc.signal.BTC.holdPct], [495, 0.721, 150, 0.533, 0.33, -7.99, -4.66, -22.96]);
});
