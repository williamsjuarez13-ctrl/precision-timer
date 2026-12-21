// The system must be able to say "insufficient evidence" and "no supported edge" (audit of 19 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { verdict, paperVerdict, PAPER_REGISTRATION, VERDICTS } from '../engine/verdict.js';
import { rng } from './helpers.js';

test('verdict: too few periods says nothing at all — not even which way it points', () => {
  const v = verdict([0.2, 0.3, 0.25], { minPeriods: 12 });
  assert.deepEqual(v, { verdict: 'insufficient evidence', periods: 3, minPeriods: 12, mean: null, ci95: [null, null] });
  assert.throws(() => verdict([0.1, 0.2]), /minPeriods must be registered before the comparison is run/);
  assert.deepEqual(VERDICTS, ['insufficient evidence', 'no supported edge', 'supported']);
});

test('verdict: an edge has to be shown — noise around zero, and a consistent loss, are both "no supported edge"', () => {
  const r = rng(7), noise = Array.from({ length: 60 }, () => (r() - 0.5) * 0.2);
  const a = verdict(noise, { minPeriods: 12, block: 3 }); assert.equal(a.verdict, 'no supported edge'); assert.ok(a.ci95[0] < 0 && a.ci95[1] > 0);
  const worse = verdict(noise.map(x => x - 0.08), { minPeriods: 12, block: 3 }); assert.equal(worse.verdict, 'no supported edge'); assert.ok(worse.ci95[1] < 0);
  // a large average carried by ONE period is not support: the interval still reaches zero
  const lucky = verdict([...Array(23).fill(-0.005), 0.9], { minPeriods: 12 }); assert.ok(lucky.mean > 0.03); assert.equal(lucky.verdict, 'no supported edge');
});

test('verdict: a real edge is called supported — and the same numbers always give the same answer', () => {
  const r = rng(11), d = Array.from({ length: 60 }, () => 0.03 + (r() - 0.5) * 0.06), v = verdict(d, { minPeriods: 12, block: 3 });
  assert.equal(v.verdict, 'supported'); assert.ok(v.ci95[0] > 0 && v.ci95[0] < v.mean && v.mean < v.ci95[1]);
  assert.deepEqual(verdict(d, { minPeriods: 12, block: 3 }), v);
});

test('paper account: signal against holding is not judged before a year of closes', () => {
  const day = k => new Date(Date.UTC(2026, 0, 1) + k * 864e5).toISOString().slice(0, 10), marks = (n, f) => Array.from({ length: n }, (_, k) => ({ day: day(k), equity: 10000 * f(k) }));
  assert.deepEqual(PAPER_REGISTRATION, { periodDays: 30, minPeriods: 12, block: 2 });
  const short = paperVerdict(marks(29, k => 1 + k * 0.001), marks(29, k => 1 - k * 0.01));   // 29 closes: the signal 22 points ahead of holding
  assert.deepEqual([short.verdict, short.periods, short.mean], ['insufficient evidence', 0, null], 'the published record on 18 Dec 2026 is here');
  const year = paperVerdict(marks(400, k => Math.pow(1.002, k)), marks(400, k => Math.pow(1.001, k) * (1 + 0.02 * Math.sin(k / 9))));
  assert.equal(year.periods, 13); assert.ok(VERDICTS.slice(1).includes(year.verdict));
  assert.equal(paperVerdict(marks(400, k => 1 + k * 0.001), marks(400, k => 1 + k * 0.001)).verdict, 'no supported edge', 'identical accounts: no edge');
});
