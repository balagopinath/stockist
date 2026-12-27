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
      symbol: pick(raw, 'TckrSymb').toUpperCase(),
      scripCode: pick(raw, 'FinInstrmId'),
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

const sum = (a, b) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));

/**
 * @param files      { BSE?: parsed, NSE?: parsed } — same date
 * @param companies  company master
 * @returns {{ quotes, missing, skipped }}
 *   quotes  → one per company, with companyId, companyName and `exchange` (where
 *             the prices come from); volume and tradedValue are BSE + NSE together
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
      const first = chosen[id];
      if (!first) {
        chosen[id] = own[id]; // BSE went first
        return;
      }
      first.volume = sum(first.volume, own[id].volume);
      first.tradedValue = sum(first.tradedValue, own[id].tradedValue);
    });
  });

  return {
    quotes: Object.values(chosen).sort((a, b) => a.companyName.localeCompare(b.companyName)),
    missing: companies.filter((c) => !chosen[c.id]),
    skipped,
  };
}

// ISIN = 7-char issuer + 2-char security type + 2-digit version + check digit.
// A split/consolidation keeps the first 9 and raises the version.
const isNewerIsin = (from, to) =>
  /^INE\w{6}\d{3}$/.test(from) &&
  /^INE\w{6}\d{3}$/.test(to) &&
  from.slice(0, 9) === to.slice(0, 9) &&
  Number(to.slice(9, 11)) > Number(from.slice(9, 11));

/**
 * Companies whose master ISIN is out of date: the ISIN isn't in the file(s) but
 * the company's NSE symbol / BSE code is, under a newer ISIN of the same issuer.
 * Only ever moves forward, so a file from before a split suggests nothing.
 * @param codes { NSE: { [symbol]: companyId }, BSE: { [scripCode]: companyId } }
 * @returns [{ companyId, companyName, from, to, exchange, code, close }]
 */
export function findIsinChanges(files, companies, codes) {
  const loaded = ['BSE', 'NSE'].filter((x) => files[x]);
  const inFile = new Set(loaded.flatMap((x) => files[x].rows.map((r) => r.isin)));
  const isinOf = (c) => (c.ISIN || '').trim().toUpperCase();
  const taken = new Set(companies.map(isinOf));
  const byId = Object.fromEntries(companies.map((c) => [c.id, c]));

  const found = {}; // companyId → change, or null when the exchanges disagree
  loaded.forEach((exchange) => {
    files[exchange].rows.forEach((r) => {
      if (exchange === 'NSE' && r.series === 'BL') return;
      const code = exchange === 'NSE' ? r.symbol : r.scripCode;
      const c = byId[codes[exchange]?.[code]];
      if (!c || inFile.has(isinOf(c)) || taken.has(r.isin) || !isNewerIsin(isinOf(c), r.isin)) return;
      if (c.id in found) {
        if (found[c.id] && found[c.id].to !== r.isin) found[c.id] = null;
        return;
      }
      found[c.id] = {
        companyId: c.id, companyName: c.name, from: isinOf(c), to: r.isin, exchange, code, close: r.close,
      };
    });
  });
  return Object.values(found)
    .filter(Boolean)
    .sort((a, b) => a.companyName.localeCompare(b.companyName));
}
