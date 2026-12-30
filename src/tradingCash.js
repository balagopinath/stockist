// The cash effect of imported trades, from the stored TradeBook + TradeDetail
// rows. Pure (no Amplify), so it can be unit-tested.

// One trade: a delivery sell adds its value, a delivery buy takes it out, and an
// intraday trade only leaves its profit or loss.
export function cashOf(d) {
  if (d.tradeType === 'INTRADAY') return d.realizedPnl ?? 0;
  return (d.side === 'SELL' ? 1 : -1) * d.quantity * (d.price ?? 0);
}

// Amount of the TRADING fund entry an import creates: sells − buys + intraday
// P&L − charges.
export const importCash = (book, details) =>
  details.reduce((s, d) => s + cashOf(d), 0) - (book.charges || 0);

/**
 * Which of a day's fund and recovery entries belong to one import. Entries don't
 * record the import that made them, so when the day has other imports they are
 * told apart by amount — at most one each, leaving the others' entries alone.
 *
 * @param book          the import (TradeBook) and
 * @param details       its trades
 * @param hasOthers     whether the same day has other imports
 * @param funds         the day's TRADING fund entries
 * @param recoveries    the day's RecoveryEntry rows (intraday losses)
 * @returns {{ funds, recoveries, unmatched }} unmatched: this import should have
 *          a fund or recovery entry, but none fits, so it is left for the user
 */
export function entriesOfImport({ book, details, hasOthers, funds, recoveries }) {
  if (!hasOthers) return { funds, recoveries, unmatched: false };
  const near = (a, b) => Math.abs((a || 0) - b) < 0.01;
  let unmatched = false;

  const cash = importCash(book, details);
  const fund = funds.find((f) => near(f.amount, cash));
  if (!fund && funds.length && Math.abs(cash) > 1e-6) unmatched = true;

  const intraday = {}; // companyId → net intraday P&L
  details
    .filter((d) => d.tradeType === 'INTRADAY')
    .forEach((d) => {
      intraday[d.companyId] = (intraday[d.companyId] || 0) + (d.realizedPnl || 0);
    });
  const own = [];
  Object.entries(intraday)
    .filter(([, pnl]) => pnl < 0)
    .forEach(([companyId, pnl]) => {
      const same = recoveries.filter((r) => r.companyId === companyId);
      const hit = same.find((r) => near(r.amount, -pnl));
      if (hit) own.push(hit);
      else if (same.length) unmatched = true;
    });

  return { funds: fund ? [fund] : [], recoveries: own, unmatched };
}
