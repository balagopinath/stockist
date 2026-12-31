// What is still to buy back, per company: { companyId: { sales, profitQty, lastSold } }.
// `sales` are the shares sold and not bought back, latest sale first: { price, qty }.
// `profitQty` is how many shares sold at a profit are not bought back. `lastSold` is
// the date of the latest sale.
//
// A sale's profitable part is its REDUCE allocations; the part sold below cost is a
// RecoverySwing instead. A buy first closes recovery swings, and only what is left
// opens a new lot (its OPEN allocation), so only that part lowers `profitQty`.
export function unboughtSales(books, details, allocations) {
  const dateOf = Object.fromEntries(books.map((b) => [b.id, b.tradeDate]));
  const qtyOf = {}; // tradeDetailId -> { REDUCE, OPEN }
  allocations.forEach((a) => {
    const q = (qtyOf[a.tradeDetailId] = qtyOf[a.tradeDetailId] || { REDUCE: 0, OPEN: 0 });
    q[a.kind] += a.quantity;
  });
  const byCompany = {};
  details
    .filter((d) => d.tradeType === 'DELIVERY' && dateOf[d.tradeBookId])
    .map((d) => ({ ...d, date: dateOf[d.tradeBookId] }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || '')
    )
    .forEach((d) => {
      const c = (byCompany[d.companyId] = byCompany[d.companyId] || {
        sales: [],
        profitQty: 0,
        lastSold: null,
      });
      const q = qtyOf[d.id] || { REDUCE: 0, OPEN: 0 };
      if (d.side === 'SELL') {
        c.sales.unshift({ price: d.price, qty: d.quantity });
        c.profitQty += q.REDUCE;
        c.lastSold = d.date;
        return;
      }
      c.profitQty = Math.max(0, c.profitQty - q.OPEN);
      // a buy replaces the latest sale first
      let left = d.quantity;
      while (left > 1e-9 && c.sales.length) {
        const used = Math.min(left, c.sales[0].qty);
        c.sales[0].qty -= used;
        left -= used;
        if (c.sales[0].qty <= 1e-9) c.sales.shift();
      }
    });
  return byCompany;
}

// The buy-backs worth making: `ops` are the companies below benchmark
// ({ companyId, shortfall, price, … }). A company counts only when shares sold at a
// profit are not bought back; the quantity and avg sold price then cover all its
// sales not bought back, up to the shortfall. Only where the price is at least
// `minDrop` % below the avg sold price.
export function profitBuyBacks(ops, unbought, minDrop) {
  return ops
    .map((op) => {
      const c = unbought[op.companyId];
      if (!c || c.profitQty <= 1e-9 || op.price == null) return null;
      let qty = 0;
      let value = 0;
      c.sales.forEach((s) => {
        const take = Math.min(op.shortfall - qty, s.qty);
        if (take <= 0) return;
        qty += take;
        value += take * s.price;
      });
      if (!(qty > 0)) return null;
      const avgSold = value / qty;
      return {
        ...op,
        qty,
        avgSold,
        lastSold: c.lastSold,
        dropPct: ((avgSold - op.price) / avgSold) * 100,
        cost: qty * op.price,
        saving: value - qty * op.price,
      };
    })
    .filter((r) => r && r.dropPct > 0 && r.dropPct >= minDrop)
    .sort((a, b) => b.dropPct - a.dropPct);
}
