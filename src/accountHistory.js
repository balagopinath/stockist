import { isBrokerItem, noteOf } from './fundEntry';

const monthOf = (date) => (date || '').slice(0, 7);

// Replays every trade at the price really paid, oldest shares sold first, and returns
//   byMonth:  { 'YYYY-MM': { profit, loss, intraday, charges, broker, pnl,
//               trades: [{ id, companyId, symbol, date, intraday, qty, cost, price, pnl }],
//               brokerItems: [{ id, date, label, amount }] } }
//   at(date): { cash, qty: { companyId: shares } } at the end of that day
//   unsettledShorts: [{ companyId, date, qty }] with no broker item to settle them
//
// Unlike the specific lots, a sale below cost is a loss at once and a buy-back is an
// ordinary buy. Shares held before the first trade are the lots no imported buy opened.
// The exchange settles a delivery sale of shares not held by auction, so its proceeds
// are a broker item, next to the settlement entered in Funds.
export function accountHistory({ books, details, openAllocations, specLots, funds }) {
  const dateOf = Object.fromEntries(books.map((b) => [b.id, b.tradeDate]));
  const byMonth = {};
  const month = (date) =>
    (byMonth[monthOf(date)] = byMonth[monthOf(date)] || {
      profit: 0, loss: 0, intraday: 0, charges: 0, broker: 0, pnl: 0, trades: [], brokerItems: [],
    });
  const book = (date, part, v) => {
    const m = month(date);
    m[part] += v;
    m.pnl += v;
  };

  books.forEach((b) => b.tradeDate && book(b.tradeDate, 'charges', -(b.charges || 0)));
  const brokerItems = funds.filter(isBrokerItem);
  const addBrokerItem = (item) => {
    book(item.date, 'broker', item.amount);
    month(item.date).brokerItems.push(item);
  };
  brokerItems.forEach((f) =>
    addBrokerItem({ id: f.id, date: f.date, label: noteOf(f) || 'Broker item', amount: f.amount || 0 })
  );

  const opened = new Set(openAllocations.map((a) => a.specificLotId));
  const start = specLots
    .filter((l) => !opened.has(l.id))
    .sort((a, b) => (a.buyDate || '').localeCompare(b.buyDate || ''));
  const held = {}; // companyId -> [{ qty, price }], oldest first
  const lotsOf = (id) => (held[id] = held[id] || []);
  start.forEach((l) => lotsOf(l.companyId).push({ qty: l.quantity, price: l.avgPrice }));

  const moves = []; // delivery trades: { date, companyId, qty: signed change in shares }
  const unsettledShorts = [];
  details
    .filter((d) => dateOf[d.tradeBookId])
    .map((d) => ({ ...d, date: dateOf[d.tradeBookId] }))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''))
    .forEach((d) => {
      if (d.tradeType === 'INTRADAY') {
        book(d.date, 'intraday', d.realizedPnl || 0);
        month(d.date).trades.push({
          id: d.id, companyId: d.companyId, symbol: d.symbol, date: d.date, intraday: true,
          qty: d.quantity, cost: d.avgBuy, price: d.avgSell, pnl: d.realizedPnl || 0,
        });
        return;
      }
      const lots = lotsOf(d.companyId);
      if (d.side === 'BUY') {
        lots.push({ qty: d.quantity, price: d.price });
        moves.push({ date: d.date, companyId: d.companyId, qty: d.quantity });
        return;
      }
      let left = d.quantity;
      let cost = 0;
      while (left > 1e-9 && lots.length) {
        const used = Math.min(left, lots[0].qty);
        const gain = (d.price - lots[0].price) * used;
        book(d.date, gain >= 0 ? 'profit' : 'loss', gain);
        cost += lots[0].price * used;
        lots[0].qty -= used;
        left -= used;
        if (lots[0].qty <= 1e-9) lots.shift();
      }
      const sold = d.quantity - left;
      moves.push({ date: d.date, companyId: d.companyId, qty: -sold });
      if (sold > 1e-9) {
        month(d.date).trades.push({
          id: d.id, companyId: d.companyId, symbol: d.symbol, date: d.date, intraday: false,
          qty: sold, cost: cost / sold, price: d.price, pnl: d.price * sold - cost,
        });
      }
      if (left > 1e-9) {
        addBrokerItem({
          id: d.id,
          date: d.date,
          label: `Sale of ${left.toLocaleString('en-IN')} ${d.symbol} shares not held, settled by auction`,
          amount: d.price * left,
        });
        const limit = new Date(new Date(d.date).getTime() + 10 * 864e5).toISOString().slice(0, 10);
        if (!brokerItems.some((f) => f.date >= d.date && f.date <= limit))
          unsettledShorts.push({ companyId: d.companyId, date: d.date, qty: left });
      }
    });

  const at = (date) => {
    const qty = {};
    start.forEach((l) => (qty[l.companyId] = (qty[l.companyId] || 0) + l.quantity));
    moves.forEach((m) => m.date <= date && (qty[m.companyId] = (qty[m.companyId] || 0) + m.qty));
    Object.keys(qty).forEach((id) => qty[id] <= 1e-9 && delete qty[id]);
    const cash = funds.reduce((s, f) => s + (f.date <= date ? f.amount || 0 : 0), 0);
    return { cash, qty };
  };

  Object.values(byMonth).forEach((m) => m.brokerItems.sort((a, b) => a.date.localeCompare(b.date)));
  return { byMonth, at, unsettledShorts };
}

// Cash + shares at the given prices; `missing` counts holdings without a price.
export function accountValue({ cash, qty }, priceOf) {
  let shares = 0;
  let missing = 0;
  Object.entries(qty).forEach(([id, q]) => {
    const p = priceOf(id);
    if (p == null) missing += 1;
    else shares += q * p;
  });
  return { cash, shares, total: cash + shares, missing };
}
