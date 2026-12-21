// PrecisionTimer engine — the PAPER ACCOUNT: what following the issued signals would have done to money, with fills a
// person could actually have had.
//
// Why it exists (audit of 19 Dec 2026, docs/EVIDENCE.md section 12): the scorecard's "signal" line multiplied each
// day's return by the exposure in force (1 + x·r). That prices every change at the very close it was computed from —
// before anyone could have been told — charges nothing, and treats 50% as a weight that is restored for free every
// day. It is a replay figure, not a result. This file keeps a second, executable record beside it.
//
// The definitions, one of each:
//   • An account holds CASH and UNITS of one coin. It never borrows.
//   • A change of target is an ORDER. It is filled at the first price OBSERVED at or after `notBefore` — when the
//     alert for it was delivered, plus a reaction time — never at the close the signal was computed from. The time
//     from that close to the fill is recorded with every fill.
//   • Costs: a buy fills at price × (1 + slippage), a sell at price × (1 − slippage); the fee is feeRate × notional.
//   • HALF means FIXED UNITS. On a move to 50% the account spends half of what it has at the fill and then holds
//     those units untouched: 50% is the size of the purchase, not a weight that is kept. Nothing is rebalanced while
//     the target stays where it is, so a tranche costs two trades — one in, one out. (The other definition — restore
//     the weight every day — is available as half: 'rebalance-daily' so its cost can be measured; it is not used.)
//       up, to 100%     the rest of the cash buys units
//       up, a → b       a fraction (b − a) / (1 − a) of the cash buys units
//       down, a → b     a fraction 1 − b / a of the units is sold (to 0: every unit)
//   • Equity is marked once per issued close: cash + units × close. Drawdown is measured on those marks.
//   • The same close opens four accounts with the same money — the issued SIGNAL, the GATE alone (100% when ON, else
//     cash; no tranche), BUY-AND-HOLD and CASH — and they are filled by the same rule, so the windows always match.
//
// Pure functions over plain objects; scripts/scan.js persists them (paper.json) and supplies observed prices.
export const PAPER_SCHEMA = 1;
export const PAPER_DEFAULTS = { start: 10000, feeRate: 0.001, slippage: 0.0005, latencySeconds: 300, half: 'fixed-units' };
const iso = t => new Date(t).toISOString();

export const openAccount = ({ name, start = PAPER_DEFAULTS.start, day }) => ({ name, start, openedAt: day, cash: start, units: 0, target: 0, held: 0, fees: 0, slippage: 0, orders: [], fills: [], marks: [], peak: start, maxDrawdown: 0 });

// Ask for a new target. One order per decision close and account; a second call for the same close changes nothing.
// `target` is what the account has been asked to hold, `held` what its fills have actually brought it to. A newer
// order replaces an older one that was never filled — that older target was never held, so the new order starts from
// what is held, and if that is already the new target there is nothing to do.
export function placeOrder(acct, { day, to, decisionClose, decidedAt, refClose = null, why = null, alertId = null }) {
  if (acct.orders.some(o => o.day === day) || acct.fills.some(f => f.day === day && !f.rebalance) || (acct.skipped || []).some(o => o.day === day)) return null;
  if (Math.abs(to - acct.target) < 1e-9) return null;
  const dropped = acct.orders.splice(0).map(o => ({ ...o, superseded: day })); if (dropped.length) acct.skipped = (acct.skipped || []).concat(dropped).slice(-50);
  acct.target = to; if (Math.abs(to - acct.held) < 1e-9) return null;
  const order = { day, from: acct.held, to, decisionClose, decidedAt, refClose, why, alertId }; acct.orders.push(order);
  return order;
}

// Fill whatever is due at an observed price. notBefore(order) → ms: the earliest moment the order may fill.
export function fillDue(acct, { price, at, notBefore = o => Date.parse(o.decidedAt) }, P = PAPER_DEFAULTS) {
  const done = [];
  for (const o of [...acct.orders]) {
    if (!(price > 0) || at < notBefore(o)) continue;
    const up = o.to > o.from, px = price * (up ? 1 + P.slippage : 1 - P.slippage); let units = 0, notional = 0, fee = 0;
    if (up) { const spend = acct.cash * (o.to >= 1 - 1e-9 ? 1 : (o.to - o.from) / (1 - o.from)); fee = spend * P.feeRate; units = (spend - fee) / px; notional = spend; acct.cash -= spend; acct.units += units; }
    else { units = acct.units * (o.to <= 1e-9 ? 1 : 1 - o.to / o.from); notional = units * px; fee = notional * P.feeRate; acct.cash += notional - fee; acct.units -= units; if (o.to <= 1e-9) acct.units = 0; }
    const slip = Math.abs(px - price) * units; acct.fees += fee; acct.slippage += slip;
    const fill = { day: o.day, side: up ? 'buy' : 'sell', from: o.from, to: o.to, units, observedPrice: price, fillPrice: px, notional, fee, slippageCost: slip, at: iso(at),
      decisionClose: o.decisionClose, decidedAt: o.decidedAt, latencySeconds: o.decisionClose ? Math.round((at - Date.parse(o.decisionClose)) / 1e3) : null,
      refClose: o.refClose, vsClosePct: o.refClose > 0 ? (px / o.refClose - 1) * 100 : null, why: o.why, alertId: o.alertId || null };
    acct.fills.push(fill); acct.orders.splice(acct.orders.indexOf(o), 1); acct.held = o.to; done.push(fill);
  }
  return done;
}

// Mark the account at a daily close (once per day). With half: 'rebalance-daily' a part-size target is first restored
// to its weight at this close, and pays for it.
export function mark(acct, { day, close }, P = PAPER_DEFAULTS) {
  if (!(close > 0) || acct.marks.some(m => m.day === day)) return null;
  if (P.half === 'rebalance-daily' && !acct.orders.length && acct.target > 1e-9 && acct.target < 1 - 1e-9 && acct.units > 0) {
    const eq = acct.cash + acct.units * close, want = eq * acct.target, have = acct.units * close, d = want - have, at = Date.parse(day + 'T00:00:00Z') + 864e5;
    if (Math.abs(d) > eq * 1e-6) { const up = d > 0, px = close * (up ? 1 + P.slippage : 1 - P.slippage), units = Math.abs(d) / px, fee = Math.abs(d) * P.feeRate;
      acct.cash += up ? -Math.abs(d) - fee : Math.abs(d) - fee; acct.units += up ? units : -units; acct.fees += fee; acct.slippage += Math.abs(px - close) * units;
      acct.fills.push({ day, side: up ? 'buy' : 'sell', from: acct.target, to: acct.target, units, observedPrice: close, fillPrice: px, notional: Math.abs(d), fee, slippageCost: Math.abs(px - close) * units, at: iso(at), rebalance: true, latencySeconds: 0, refClose: close, vsClosePct: (px / close - 1) * 100 }); }
  }
  const equity = acct.cash + acct.units * close; acct.peak = Math.max(acct.peak, equity); acct.maxDrawdown = Math.min(acct.maxDrawdown, equity / acct.peak - 1);
  const m = { day, close, cash: acct.cash, units: acct.units, equity, target: acct.target, pending: acct.orders.length }; acct.marks.push(m); if (acct.marks.length > 800) acct.marks.splice(0, acct.marks.length - 800);
  return m;
}

const r2 = x => (x === null || x === undefined || Number.isNaN(x) ? null : +x.toFixed(2));
// What the account amounts to, in the terms every result must name: what was followed, over which closes, on what
// fills, at what cost.
export function summary(acct, P = PAPER_DEFAULTS) {
  const M = acct.marks, last = M[M.length - 1] || null, lat = acct.fills.filter(f => !f.rebalance && f.latencySeconds !== null).map(f => f.latencySeconds).sort((a, b) => a - b);
  return { name: acct.name, from: acct.openedAt, to: last ? last.day : acct.openedAt, closes: M.length, start: acct.start, equity: last ? r2(last.equity) : acct.start,
    returnPct: last ? r2((last.equity / acct.start - 1) * 100) : 0, maxDrawdownPct: r2(acct.maxDrawdown * 100), cash: r2(acct.cash), units: acct.units, target: acct.target,
    trades: acct.fills.length, fees: r2(acct.fees), slippage: r2(acct.slippage), costPct: r2((acct.fees + acct.slippage) / acct.start * 100),
    inMarket: M.length ? +(M.filter(m => m.units > 0).length / M.length).toFixed(3) : 0, pendingOrders: acct.orders.length, medianLatencySeconds: lat.length ? lat[Math.floor(lat.length / 2)] : null,
    basis: `paper account: fills at the first price observed at least ${P.latencySeconds} s after the alert was delivered; ${(P.feeRate * 100).toFixed(2)}% fee and ${(P.slippage * 100).toFixed(2)}% slippage per trade; HALF = ${P.half === 'rebalance-daily' ? 'weight restored at every close' : 'fixed units, never rebalanced'}; marked at daily closes` };
}

// The four accounts of one coin, opened together.
export const NAMES = ['signal', 'gate', 'hold', 'cash'];
export function openSet({ sym, day, start = PAPER_DEFAULTS.start }) { return { sym, openedAt: day, accounts: Object.fromEntries(NAMES.map(n => [n, openAccount({ name: n, start, day })])) }; }
// Targets for one issued close: signal = the issued exposure, gate = 1 while the gate is ON, hold = 1, cash = 0.
export function targetsFor({ exposure, gateOn }) { return { signal: exposure, gate: gateOn === true ? 1 : 0, hold: 1, cash: 0 }; }
// alertOf(name) → the id of the alert that tells a reader about this account's change at this close (or null)
export function orderSet(set, { day, exposure, gateOn, decisionClose, decidedAt, refClose, alertOf = () => null }) {
  const t = targetsFor({ exposure, gateOn }), placed = [];
  for (const n of NAMES) { const o = placeOrder(set.accounts[n], { day, to: t[n], decisionClose, decidedAt, refClose, alertId: alertOf(n) }); if (o) placed.push({ account: n, ...o }); }
  return placed;
}
export function fillSet(set, fill, P = PAPER_DEFAULTS) { const out = []; for (const n of NAMES) for (const f of fillDue(set.accounts[n], fill, P)) out.push({ account: n, ...f }); return out; }
// When a reader could first have known about an order: its alert's delivery (or, with no channel, the moment it was on
// the page; or, if the alert failed, the moment it was given up on — they find it on the page), else when it was decided.
// Infinity while the alert is still waiting to be sent.
export function noticeTime(order, records) {
  const r = order.alertId ? (records || []).find(x => x.id === order.alertId) : null, decided = Date.parse(order.decidedAt);
  if (!r) return decided;
  if (r.state === 'delivered') return Math.max(decided, Date.parse(r.times.deliveredAt));
  if (r.state === 'page-only') return decided;
  if (r.state === 'failed') return Math.max(decided, Date.parse(r.failedAt || r.times.decidedAt));
  return Infinity;
}
export function markSet(set, m, P = PAPER_DEFAULTS) { for (const n of NAMES) mark(set.accounts[n], m, P); }
export const summarySet = (set, P = PAPER_DEFAULTS) => ({ sym: set.sym, from: set.openedAt, ...Object.fromEntries(NAMES.map(n => [n, summary(set.accounts[n], P)])) });
