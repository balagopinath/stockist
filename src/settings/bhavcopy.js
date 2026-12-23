// Bhavcopy parsing + BSE/NSE merge for Daily Prices. BSE and NSE publish the
// same (UDiFF) CSV layout; the `Src` column says which exchange a file is from.
//
// One price is kept per company per day. BSE is the main source; NSE only fills
// companies BSE has no price for (NSE-only listings, or not traded on BSE).
// Pure (no Amplify), so it can be unit-tested.

function pick(row, key) {
  const found = Object.keys(row).find((k) => k.trim().toLowerCase() === key.toLowerCase());
  return found ? String(row[found] ?? '').trim() : '';
}
const num = (v) => {
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

// CSV rows of ONE file → { exchange, date, rows }. Throws if it isn't usable.
export function parseBhavRows(csvRows) {
  const rows = csvRows
    .map((raw) => ({
      exchange: pick(raw, 'Src').toUpperCase(),
      isin: pick(raw, 'ISIN').toUpperCase(),
      symbol: pick(raw, 'TckrSymb'),
      series: pick(raw, 'SctySrs').toUpperCase(),
      date: pick(raw, 'TradDt'),
      open: num(pick(raw, 'OpnPric')),
      high: num(pick(raw, 'HghPric')),
      low: num(pick(raw, 'LwPric')),
      close: num(pick(raw, 'ClsPric')),
      ltp: num(pick(raw, 'LastPric')),
      prevClose: num(pick(raw, 'PrvsClsgPric')),
      volume: num(pick(raw, 'TtlTradgVol')),
      tradedValue: num(pick(raw, 'TtlTrfVal')),
    }))
    .filter((r) => r.date); // ignore blank lines
  if (rows.length === 0) throw new Error('no price rows found');
  const exchanges = [...new Set(rows.map((r) => r.exchange))];
  if (exchanges.length !== 1 || !['BSE', 'NSE'].includes(exchanges[0])) {
    throw new Error('not a BSE or NSE bhavcopy');
  }
  const dates = [...new Set(rows.map((r) => r.date))];
  if (dates.length !== 1) throw new Error('contains more than one date');
  return { exchange: exchanges[0], date: dates[0], rows };
}

// The same ISIN can appear in several series. Prefer the normal market (EQ),
// then the most traded.
function better(a, b) {
  const eq = (r) => (r.series === 'EQ' ? 1 : 0);
  if (eq(a) !== eq(b)) return eq(a) > eq(b);
  return (a.volume ?? 0) > (b.volume ?? 0);
}

/**
 * @param files      { BSE?: parsed, NSE?: parsed } — same date
 * @param companies  company master
 * @returns {{ quotes, missing, skipped }}
 *   quotes  → one per company, with companyId, companyName and `exchange`
 *   missing → companies with no price in the loaded file(s)
 *   skipped → file rows whose ISIN isn't in the company master
 */
export function mergeBhav(files, companies) {
  const byIsin = {};
  companies.forEach((c) => {
    if (c.ISIN) byIsin[c.ISIN.trim().toUpperCase()] = c;
  });

  const chosen = {}; // companyId → row
  let skipped = 0;
  ['BSE', 'NSE'].forEach((exchange) => {
    const own = {};
    (files[exchange]?.rows || []).forEach((r) => {
      const c = byIsin[r.isin];
      if (!c) {
        skipped += 1;
        return;
      }
      // NSE block-deal window: negotiated price, not the market close
      if (exchange === 'NSE' && r.series === 'BL') return;
      if (r.close == null) return;
      if (!own[c.id] || better(r, own[c.id])) {
        own[c.id] = { ...r, companyId: c.id, companyName: c.name };
      }
    });
    Object.keys(own).forEach((id) => {
      if (!chosen[id]) chosen[id] = own[id]; // BSE went first
    });
  });

  return {
    quotes: Object.values(chosen).sort((a, b) => a.companyName.localeCompare(b.companyName)),
    missing: companies.filter((c) => !chosen[c.id]),
    skipped,
  };
}
