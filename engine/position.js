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

// Everything the page shows for one position (pos = { legs, debt, liq, maxRepay }), as plain numbers:
//   lines    the liquidation line if every market coin falls together, then if each falls alone
//   atLine   what one liquidation takes at the first line, per collateral a liquidator could pick (costliest first)
//   targets  for each health factor in `targets` above today's: the money to repay, or the main coin to sell,
//            and where the line would be afterwards
export function report(pos, { targets = [] } = {}) {
  const { legs, debt, liq } = pos, S = summary(legs, debt);
  const coins = [...new Set(legs.filter(l => l.volatile && valueOf(l) > 0).map(l => l.sym))];
  const wOf = c => weighted(legs.filter(l => l.sym === c));
  coins.sort((a, b) => wOf(b) - wOf(a));
  const main = coins[0] || null, lineOf = (lg, d, who) => liquidationLine(lg, d, who) || { moving: who, drop: null, prices: {} };
  const lines = !(debt > 0) || !coins.length ? [] : [...(coins.length > 1 ? [lineOf(legs, debt, coins)] : []), ...coins.map(c => lineOf(legs, debt, [c]))];
  const first = lines[0] && lines[0].drop !== null ? lines[0] : null;
  const there = first ? shifted(legs, first.moving, first.drop) : null;
  const atLine = there && liq ? legs.filter(l => valueOf(l) > 0).map(l => liquidation(there, debt, l.sym, liq, pos.maxRepay ?? debt)).filter(Boolean).sort((a, b) => b.penalty - a.penalty) : [];
  const rows = !(debt > 0) ? [] : targets.filter(t => t > S.hf).map(t => {
    const repay = repayFor(legs, debt, t), sell = main ? sellFor(legs, debt, t, main) : null;
    return { hf: t, repay, line: coins.length ? lineOf(legs, debt - repay, coins) : null,
      sell: sell && { sym: sell.sym, value: sell.value, amount: sell.amount, line: lineOf(sell.legs, sell.debt, coins) } };
  });
  return { ...S, coins, main, lines, atLine, targets: rows };
}
