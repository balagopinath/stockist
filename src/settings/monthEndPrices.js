import dayjs from 'dayjs';

// Month-end closing prices for valuing past holdings. A finished month's prices don't
// change, so they are kept in localStorage and read from the server only once.
const KEY = 'stockist.monthEndPrices';
const AT_ONCE = 10;

export const monthEnd = (month) => dayjs(`${month}-01`).endOf('month').format('YYYY-MM-DD');

// the newest closing price in the `days` up to `end`, or null
async function lastPrice(model, companyId, end, days) {
  const from = dayjs(end).subtract(days, 'day').format('YYYY-MM-DD');
  const { data, errors } = await model.list({
    companyId, date: { between: [from, end] }, limit: 1000,
  });
  if (errors) throw new Error(errors.map((e) => e.message).join(', '));
  const last = data
    .filter((q) => (q.close ?? q.ltp) != null)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  return last ? last.close ?? last.ltp : null;
}

// wanted: [{ companyId, month }] → { prices: { 'companyId|month': price or null },
// oldMonths: months where a share had no recent price and an older one was used }
export async function loadMonthEndPrices(model, wanted) {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY)) || {};
  } catch {
    /* unreadable: load again */
  }
  const prices = {};
  const oldMonths = new Set();
  const todo = [];
  wanted.forEach((w) => {
    const k = `${w.companyId}|${w.month}`;
    if (saved[k] != null) prices[k] = saved[k];
    else todo.push({ ...w, k });
  });
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const { companyId, month, k } = todo[next++];
      const end = monthEnd(month);
      prices[k] = await lastPrice(model, companyId, end, 14);
      if (prices[k] == null) {
        // not saved: importing the missing days later should correct it
        prices[k] = await lastPrice(model, companyId, end, 120);
        if (prices[k] != null) oldMonths.add(month);
      } else if (dayjs().diff(end, 'day') > 7) {
        // a late import can still add the last days of a month that just ended
        saved[k] = prices[k];
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  if (todo.length) {
    try {
      localStorage.setItem(KEY, JSON.stringify(saved));
    } catch {
      /* storage full: load again next time */
    }
  }
  return { prices, oldMonths: [...oldMonths].sort() };
}
