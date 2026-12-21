// PrecisionTimer engine — a leveraged lending position in numbers (the page's "position guard").
//
// A position is what the lending market itself reports for one wallet:
//   legs  [{ sym, amount, price, cf, maxBonus, volatile }]
//         collateral: units held, the market's own oracle price, the share of its value that counts (collateral
//         factor, 0.83 = 83%), the largest bonus a liquidator can be paid for taking it (1.0555 = 5.55%), and
//         whether its price moves with the market (false = a stablecoin, treated as flat)
//   debt  USD owed
// Health factor = Σ amount · price · cf ÷ debt. The market liquidates below 1.
//
// The liquidation maths is Aave v4's own (LiquidationLogic.sol, verified source): the bonus runs from
// 1 + (maxBonus − 1) · bonusFactor at a health factor of 1 up to maxBonus at hfForMaxBonus, and one liquidation
// repays the debt that brings the health factor back to targetHf — or as much as the collateral it takes pays
// for. Checked against a real liquidation on the Avalanche market: the debt repaid and the collateral taken came
// out to within a dollar (docs/EVIDENCE.md, section 11).
//
// Pure functions, no network and no opinions: engine/aave4.js reads the inputs, the page prints the outputs.

const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
export const valueOf = l => l.amount * l.price;
export const weighted = legs => sum(legs, l => valueOf(l) * l.cf);
export const healthFactor = (legs, debt) => (debt > 0 ? weighted(legs) / debt : Infinity);

// The headline numbers. leverage = collateral ÷ your own money in it (null when the debt exceeds the collateral).
export function summary(legs, debt) {
  const collateral = sum(legs, valueOf), w = weighted(legs), net = collateral - debt;
  return { collateral, weighted: w, debt, net, leverage: net > 0 ? collateral / net : null, hf: healthFactor(legs, debt), avgCf: collateral > 0 ? w / collateral : null };
}

// How far the coins in `moving` must fall — all by the same share, everything else flat — for the health factor to
// reach 1, and the prices where that happens. null = cannot be reached that way (the rest of the collateral covers
// the debt even with those coins at zero, or none of them is collateral). drop 0 = already at or under the line.
export function liquidationLine(legs, debt, moving) {
  const mv = legs.filter(l => moving.includes(l.sym)), wm = weighted(mv);
  if (!(debt > 0) || !(wm > 0)) return null;
  const drop = Math.max(0, (weighted(legs) - debt) / wm);
  if (drop >= 1) return null;
  return { moving: moving.filter(c => mv.some(l => l.sym === c)), drop, prices: Object.fromEntries(mv.map(l => [l.sym, l.price * (1 - drop)])) };
}
// The same legs with the `moving` coins `drop` lower.
export const shifted = (legs, moving, drop) => legs.map(l => (moving.includes(l.sym) ? { ...l, price: l.price * (1 - drop) } : l));

// New money to repay for the health factor to be `target` (0 if it already is).
export const repayFor = (legs, debt, target) => Math.max(0, debt - weighted(legs) / target);

// The other way to get there: sell some of the collateral `sym` and repay with the proceeds (no swap cost counted).
// Selling x of value takes x · cf off the top and x off the bottom: (W − x·cf) / (debt − x) = target.
// null = that coin alone is not enough.
export function sellFor(legs, debt, target, sym) {
  const leg = legs.find(l => l.sym === sym); if (!leg || !(target > leg.cf)) return null;
  const value = Math.max(0, (target * debt - weighted(legs)) / (target - leg.cf));
  if (value > valueOf(leg) || value > debt) return null;
  return { sym, value, amount: value / leg.price, legs: legs.map(l => (l === leg ? { ...l, amount: l.amount - value / l.price } : l)), debt: debt - value };
}

// Liquidation bonus at a health factor, as a multiplier (1.0499 = the liquidator is paid 4.99% on top), rounded
// down to basis points the way the contract does. L = { targetHf, hfForMaxBonus, bonusFactor }.
export function liquidationBonus(hf, maxBonus, L) {
  const max = Math.round(maxBonus * 1e4); if (hf <= L.hfForMaxBonus) return max / 1e4;
  const min = Math.floor((max - 1e4) * Math.round(L.bonusFactor * 1e4) / 1e4) + 1e4;
  return (min + Math.floor((max - min) * Math.max(0, 1 - hf) / (1 - L.hfForMaxBonus) + 1e-9)) / 1e4;
}

// The market never leaves less than this (USD) of the debt, or of the collateral it takes, behind.
export const DUST = 1000;

// What ONE liquidation takes at these prices if the liquidator picks collateral `sym` and repays as much as the
// market allows: the debt that restores targetHf, never more than the largest single loan (`maxRepay`), and never
// more than that collateral pays for. penalty = collateral taken − debt repaid, in USD: what it costs the owner.
export function liquidation(legs, debt, sym, L, maxRepay = debt) {
  const leg = legs.find(l => l.sym === sym), hf = healthFactor(legs, debt);
  if (!leg || !(debt > 0) || !(valueOf(leg) > 0)) return null;
  const bonus = liquidationBonus(hf, leg.maxBonus, L), have = valueOf(leg), cap = Math.min(debt, maxRepay);
  let repaid = Math.min(cap, Math.max(0, debt * (L.targetHf - hf) / (L.targetHf - bonus * leg.cf)));
  if (cap - repaid < DUST) repaid = cap;                                                    // no dust left of that loan
  let taken = repaid * bonus;
  if (taken > have || (have - taken < DUST && repaid < cap)) { repaid = Math.min(cap, have / bonus); taken = Math.min(have, repaid * bonus); }   // all of that collateral
  const after = legs.map(l => (l === leg ? { ...l, amount: Math.max(0, l.amount - taken / l.price) } : l));
  return { sym, hf, bonus, repaid, taken, amount: taken / leg.price, all: taken >= have * (1 - 1e-12), penalty: taken - repaid,
    debtAfter: debt - repaid, hfAfter: healthFactor(after, debt - repaid) };
}

/* ───────── both sides of the balance sheet ─────────
   A loan taken in a market coin (borrowed ETH) is repriced with that coin exactly as collateral in it is; only a
   loan in a listed stablecoin is a fixed number of dollars. debts: [{ sym, volatile, value, price }]. */
export const debtsOf = pos => (Array.isArray(pos.debts) && pos.debts.length
  ? pos.debts.map(d => ({ token: d.token ?? d.sym ?? null, sym: d.sym ?? d.token ?? null, kind: d.kind, volatile: !!d.volatile, value: d.value ?? d.amount * d.price, price: d.price ?? null, oracleAt: d.oracleAt ?? null }))
  : (pos.debt > 0 ? [{ token: null, sym: null, kind: undefined, volatile: false, value: pos.debt, price: null, oracleAt: null }] : []));

// Health factor with the market coins in `factors` repriced on BOTH sides ({ ETH: 0.8 } = ETH 20% lower).
export function stressedHf(legs, debts, factors = {}) {
  const f = x => (x.volatile && Object.prototype.hasOwnProperty.call(factors, x.sym) ? factors[x.sym] : 1);
  const w = sum(legs, l => valueOf(l) * l.cf * f(l)), d = sum(debts, x => x.value * f(x));
  return d > 0 ? w / d : Infinity;
}

// DETERMINISTIC BOUNDARY — arithmetic, not a probability. The one multiplier k applied to every coin in `moving`
// (everything else unchanged, quantities unchanged, no interest) at which the health factor is exactly 1:
//   HF(k) = (A_m·k + A_r) / (D_m·k + D_r)   →   k = (D_r − A_r) / (A_m − D_m)
// A = collateral value that counts, D = debt, _m in the moving coins, _r the rest.
//   dir 'down'  the line is below today's prices (drop = 1 − k)          — the usual long position
//   dir 'up'    the line is ABOVE (rise = k − 1): more is owed in those coins than counts as collateral in them
//   dir 'now'   already at or under 1
//   null        no price of those coins reaches it (they cancel out, or the rest covers the debt with them at zero)
export function boundary(legs, debts, moving) {
  const inM = x => !!x.volatile && moving.includes(x.sym);
  const Am = sum(legs.filter(inM), l => valueOf(l) * l.cf), Ar = sum(legs.filter(l => !inM(l)), l => valueOf(l) * l.cf);
  const Dm = sum(debts.filter(inM), d => d.value), Dr = sum(debts.filter(d => !inM(d)), d => d.value), D = Dm + Dr;
  if (!(D > 0) || !(Am > 0 || Dm > 0)) return null;
  const who = moving.filter(c => legs.some(l => inM(l) && l.sym === c && valueOf(l) > 0) || debts.some(d => inM(d) && d.sym === c && d.value > 0));
  const priceOf = c => { const l = legs.find(x => x.sym === c && x.price > 0); if (l) return l.price; const d = debts.find(x => x.sym === c && x.price > 0); return d ? d.price : null; };
  const at = k => ({ moving: who, k, dir: k < 1 ? 'down' : k > 1 ? 'up' : 'now', drop: k <= 1 ? 1 - k : null, rise: k > 1 ? k - 1 : null,
    prices: Object.fromEntries(who.map(c => [c, priceOf(c)]).filter(([, p]) => p !== null).map(([c, p]) => [c, p * k])) });
  if (Am + Ar <= D) return at(1);
  const net = Am - Dm; if (Math.abs(net) < 1e-12) return null;
  const k = (Dr - Ar) / net;
  if (net > 0) return k > 0 ? at(k) : null;
  return at(k);
}
// Debts after `amount` dollars are repaid, largest loan first.
export function payDown(debts, amount) {
  let left = Math.max(0, amount); const order = debts.map((d, i) => i).sort((a, b) => debts[b].value - debts[a].value), out = debts.map(d => ({ ...d }));
  for (const i of order) { const x = Math.min(left, out[i].value); out[i].value -= x; left -= x; if (left <= 0) break; }
  return out;
}

// Everything the page shows for one position (pos = { legs, debts | debt, liq, maxRepay }), as plain numbers:
//   lines      deterministic boundaries: every market coin moving together, then each alone (both sides repriced)
//   atLine     what one liquidation takes at the first boundary, per collateral a liquidator could pick (costliest first)
//   targets    for each health factor in `targets` above today's, two DIFFERENT operations and where each leaves
//              the boundary: `repay` with outside money (line), and `sell` the main collateral and repay (sell.line)
//   conditions the collateral settings this wallet is held to against the market's latest (legs[].latest): a borrow
//              or a withdrawal moves the wallet to the latest ones, so `sell` is worked out under them
//              (sell.basis 'latest'); when they could not be read it is hypothetical arithmetic ('stored-unverified')
//   gaps       what the scenarios do NOT cover; complete = none. "No boundary within reach" on an incomplete
//              assessment is not a statement of safety.
export function report(pos, { targets = [] } = {}) {
  const { legs, liq } = pos, debts = debtsOf(pos), debt = pos.debt ?? sum(debts, d => d.value), S = summary(legs, debt);
  const cOnly = [...new Set(legs.filter(l => l.volatile && valueOf(l) > 0).map(l => l.sym))];
  const wOf = c => weighted(legs.filter(l => l.sym === c)), dOf = c => sum(debts.filter(d => d.volatile && d.sym === c), d => d.value);
  cOnly.sort((a, b) => wOf(b) - wOf(a));
  const coins = [...cOnly, ...[...new Set(debts.filter(d => d.volatile && d.value > 0).map(d => d.sym))].filter(c => !cOnly.includes(c)).sort((a, b) => dOf(b) - dOf(a))];
  const main = cOnly[0] || null, lineOf = (lg, ds, who) => boundary(lg, ds, who) || { moving: who, k: null, dir: null, drop: null, rise: null, prices: {} };
  const lines = !(debt > 0) || !coins.length ? [] : [...(coins.length > 1 ? [lineOf(legs, debts, coins)] : []), ...coins.map(c => lineOf(legs, debts, [c]))];
  const first = lines[0] && lines[0].k !== null ? lines[0] : null;
  const scale = (x, k, who) => (x.volatile && who.includes(x.sym) ? k : 1);
  const there = first ? legs.map(l => ({ ...l, price: l.price * scale(l, first.k, first.moving) })) : null;
  const debtsThere = first ? debts.map(d => ({ ...d, value: d.value * scale(d, first.k, first.moving) })) : null, debtThere = first ? sum(debtsThere, d => d.value) : null;
  const atLine = there && liq ? legs.filter(l => valueOf(l) > 0).map(l => liquidation(there, debtThere, l.sym, liq, debtsThere.reduce((m, d) => Math.max(m, d.value), 0) || debtThere)).filter(Boolean).sort((a, b) => b.penalty - a.penalty) : [];

  // stored against latest collateral settings
  const known = legs.length > 0 && legs.every(l => l.latest && l.latest.cf >= 0);
  const latestLegs = known ? legs.map(l => ({ ...l, cf: l.latest.cf, maxBonus: l.latest.maxBonus ?? l.maxBonus })) : null;
  const changed = known ? legs.filter(l => Math.abs(l.latest.cf - l.cf) > 1e-9 || Math.abs((l.latest.maxBonus ?? l.maxBonus) - l.maxBonus) > 1e-9)
    .map(l => ({ sym: l.sym, token: l.token ?? l.sym, stored: { key: l.key ?? null, cf: l.cf, maxBonus: l.maxBonus }, latest: { ...l.latest } })) : [];
  const conditions = { known, changed, hfLatest: known && debt > 0 ? weighted(latestLegs) / debt : null };

  const rows = !(debt > 0) ? [] : targets.filter(t => t > S.hf).map(t => {
    const repay = repayFor(legs, debt, t), basisLegs = latestLegs || legs, sell = main ? sellFor(basisLegs, debt, t, main) : null;
    return { hf: t, repay, line: coins.length ? lineOf(legs, payDown(debts, repay), coins) : null,
      sell: sell && { sym: sell.sym, value: sell.value, amount: sell.amount, basis: known ? 'latest' : 'stored-unverified', line: lineOf(sell.legs, payDown(debts, sell.value), coins) } };
  });

  // what the scenarios do not cover
  const gaps = [], big = v => v >= 1;
  const uns = [...legs.filter(l => l.kind === 'unsupported' && big(valueOf(l))).map(l => ({ side: 'collateral', token: l.token ?? l.sym, value: valueOf(l) })),
    ...debts.filter(d => d.kind === 'unsupported' && big(d.value)).map(d => ({ side: 'debt', token: d.token ?? d.sym, value: d.value }))];
  if (uns.length) gaps.push({ code: 'unsupported-asset', assets: uns, text: `${uns.map(u => `${u.token} (${u.side})`).join(', ')} is neither a market coin on the board nor a listed stablecoin, so no scenario reprices it` });
  if (debt > 0 && !coins.length) gaps.push({ code: 'no-market-coin', text: 'nothing in this position is priced off a coin on the board, so no price boundary can be drawn — that is not the same as no risk' });
  const stableW = sum(legs.filter(l => l.kind === 'stable' || (l.kind === undefined && l.volatile === false)), l => valueOf(l) * l.cf);
  if (debt > 0 && stableW > 0 && S.weighted - stableW < debt && legs.some(l => l.kind === 'stable')) gaps.push({ code: 'stable-collateral', text: 'the debt is only covered if the stablecoin collateral holds its peg, which no scenario here tests' });
  return { ...S, debts, coins, main, lines, atLine, targets: rows, conditions, gaps, complete: gaps.length === 0 };
}

// MAY ANYTHING BE SAID ABOUT SAFETY FROM THIS SNAPSHOT? Fail closed: every reason returned blocks the reassuring
// state, and a `stale` one means the numbers are not current at all (they may be shown only as "as of …").
// It runs before every conclusion — "no debt" included: a debt-free snapshot that can no longer be refreshed
// proves nothing about now.
//   pos      readPosition() result;  R = report(pos)
//   now      ms;  maxReadAgeS: oldest acceptable last successful read;  maxBlockAgeS: oldest acceptable newest block
//            at the moment it was read;  maxOracleAgeS: oldest acceptable feed update (per-feed heartbeats differ —
//            the default allows the longest standard one);  oracleTol: largest acceptable gap between the market's
//            oracle price and an independent price in `prices` ({ ETH: 1550 });  chainId: the market's chain.
// A market coin's oracle price counts as checked if its feed timestamp is recent OR it agrees with `prices`;
// with neither, it is unverified and the assessment is incomplete.
export function assess(pos, R, { now = Date.now(), maxReadAgeS = 180, maxBlockAgeS = 120, maxOracleAgeS = 93600, oracleTol = 0.025, chainId = null, prices = {} } = {}) {
  if (!pos) return { ok: false, stale: true, why: [{ code: 'no-read', stale: true, text: 'no successful read of the chain yet' }] };
  const why = [], secs = s => (s < 120 ? Math.round(s) + ' s' : s < 7200 ? Math.round(s / 60) + ' min' : (s / 3600).toFixed(1) + ' h');
  if (chainId !== null && chainId !== undefined && pos.chainId !== undefined && Number(pos.chainId) !== Number(chainId)) why.push({ code: 'wrong-chain', stale: true, text: `read from chain ${pos.chainId}, the market is on ${chainId}` });
  if (!(pos.blockTime > 0)) why.push({ code: 'no-block-time', stale: true, text: 'the block this was read at carries no timestamp' });
  else if (pos.at / 1000 - pos.blockTime > maxBlockAgeS) why.push({ code: 'stale-block', stale: true, text: `the endpoint's newest block was already ${secs(pos.at / 1000 - pos.blockTime)} old when it was read (limit ${secs(maxBlockAgeS)})` });
  if (now - pos.at > maxReadAgeS * 1000) why.push({ code: 'stale-read', stale: true, text: `the last successful read was ${secs((now - pos.at) / 1000)} ago (limit ${secs(maxReadAgeS)})` });
  if (pos.check && !(pos.check.diff < 0.002)) why.push({ code: 'hf-mismatch', text: 'collateral and debt read from the chain do not add up to the market\'s own health factor' });
  const seen = new Set();
  for (const x of [...(pos.legs || []), ...debtsOf(pos)]) {
    if (!x.volatile || seen.has(x.sym) || !((x.value ?? valueOf(x)) > 0)) continue; seen.add(x.sym);
    const ref = prices[x.sym], dev = ref > 0 && x.price > 0 ? Math.abs(x.price / ref - 1) : null, age = x.oracleAt > 0 && pos.blockTime > 0 ? pos.blockTime - x.oracleAt : null;
    if (dev !== null && dev > oracleTol) why.push({ code: 'oracle-deviation', sym: x.sym, text: `${x.sym}: the market's oracle price is ${(dev * 100).toFixed(1)}% away from the exchange price (limit ${(oracleTol * 100).toFixed(1)}%)` });
    else if (age !== null && age > maxOracleAgeS) why.push({ code: 'stale-oracle', sym: x.sym, text: `${x.sym}: the price feed last updated ${secs(age)} before this block (limit ${secs(maxOracleAgeS)})` });
    else if (dev === null && age === null) why.push({ code: 'oracle-unverified', sym: x.sym, text: `${x.sym}: no feed timestamp and no exchange price to check the oracle price against` });
  }
  for (const g of (R && R.gaps) || []) why.push(g);
  return { ok: why.length === 0, stale: why.some(w => w.stale), why };
}
