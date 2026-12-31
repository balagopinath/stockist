// What one company earned and lost, before charges, from its trade history.
// delivery / intraday: rows with `pnl`; swings: RecoverySwing rows; lotById: specific
// lots by id. Shares still held are not part of it.
//
// A sale below cost books no loss on the trade: it opens a swing. While that swing is
// open its loss is `unrecovered`. A buy-back puts the shares back at their original
// cost, so what it leaves is sell price − buy-back price.
export function companyPnl(delivery, intraday, swings, lotById) {
  const parts = {
    delivery: { earned: 0, lost: 0 },
    intraday: { earned: 0, lost: 0 },
    buyback: { earned: 0, lost: 0 },
    unrecovered: { earned: 0, lost: 0 },
  };
  const add = (part, v) => {
    if (v > 0) parts[part].earned += v;
    else if (v < 0) parts[part].lost += v;
  };
  let shortQty = 0; // sold short and still open: no result yet
  delivery.forEach((t) => add('delivery', t.pnl || 0));
  intraday.forEach((t) => add('intraday', t.pnl || 0));
  swings.forEach((s) => {
    if (s.status === 'CLOSED' && s.closeType !== 'MANUAL') {
      add('buyback', s.profit || 0);
      return;
    }
    const lot = lotById[s.specificLotId];
    if (lot) add('unrecovered', (s.sellPrice - lot.avgPrice) * s.qty);
    else if (s.status === 'OPEN' && !s.specificLotId) shortQty += s.qty;
  });
  const total = (key) => Object.values(parts).reduce((sum, p) => sum + p[key], 0);
  const earned = total('earned');
  const lost = total('lost');
  return { parts, earned, lost, net: earned + lost, shortQty };
}
