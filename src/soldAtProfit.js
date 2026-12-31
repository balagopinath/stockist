// Shares sold at a profit and not bought back yet, per company, latest sale first:
// { companyId: [{ date, price, qty }] }.
//
// A sale's profitable part is its REDUCE allocations; the part sold below cost is a
// RecoverySwing instead. A buy first closes recovery swings, and only what is left
// opens a new lot (its OPEN allocation), so only that part buys these shares back.
export function soldAtProfit(books, details, allocations) {
  const dateOf = Object.fromEntries(books.map((b) => [b.id, b.tradeDate]));
  const qtyOf = {}; // tradeDetailId -> { REDUCE, OPEN }
  allocations.forEach((a) => {
    const q = (qtyOf[a.tradeDetailId] = qtyOf[a.tradeDetailId] || { REDUCE: 0, OPEN: 0 });
    q[a.kind] += a.quantity;
  });
  const sales = {};
  details
    .filter((d) => d.tradeType === 'DELIVERY' && dateOf[d.tradeBookId])
    .map((d) => ({ ...d, date: dateOf[d.tradeBookId] }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || '')
    )
    .forEach((d) => {
      const list = (sales[d.companyId] = sales[d.companyId] || []);
      const q = qtyOf[d.id];
      if (!q) return;
      if (d.side === 'SELL') {
        if (q.REDUCE > 0) list.unshift({ date: d.date, price: d.price, qty: q.REDUCE });
        return;
      }
      let left = q.OPEN;
      while (left > 1e-9 && list.length) {
        const used = Math.min(left, list[0].qty);
        list[0].qty -= used;
        left -= used;
        if (list[0].qty <= 1e-9) list.shift();
      }
    });
  return sales;
}

// The buy-backs worth making: `ops` are the companies below benchmark
// ({ companyId, shortfall, price, … }). Never more than the shortfall, and only
// where the price is at least `minDrop` % below the average sold price.
export function profitBuyBacks(ops, sales, minDrop) {
  return ops
    .map((op) => {
      let qty = 0;
      let value = 0;
      const list = sales[op.companyId] || [];
      list.forEach((s) => {
        const take = Math.min(op.shortfall - qty, s.qty);
        if (take <= 0) return;
        qty += take;
        value += take * s.price;
      });
      if (!(qty > 0) || op.price == null) return null;
      const avgSold = value / qty;
      return {
        ...op,
        qty,
        avgSold,
        lastSold: list[0].date,
        dropPct: ((avgSold - op.price) / avgSold) * 100,
        cost: qty * op.price,
        saving: value - qty * op.price,
      };
    })
    .filter((r) => r && r.dropPct > 0 && r.dropPct >= minDrop)
    .sort((a, b) => b.dropPct - a.dropPct);
}
