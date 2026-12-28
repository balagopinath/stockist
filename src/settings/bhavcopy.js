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

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
// '2026-12-22', '01-APR-2016' or '01-Apr-20' → '2016-04-01'; '' if none of these
function isoDate(v) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const [, d, mon, y] = /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec(v) || [];
  const m = MONTHS.indexOf((mon || '').toUpperCase()) + 1;
  if (!m) return '';
  return `${y.length === 2 ? `20${y}` : y}-${String(m).padStart(2, '0')}-${d.padStart(2, '0')}`;
}

// Date in a file name: 20260601.csv, BhavCopy_BSE_CM_0_0_0_20260601_F_0000.CSV
export function dateFromName(name) {
  const [, y, m, d] = /(?:^|[^0-9])(20\d{2})(0[1-9]|1[0-2])([0-3]\d)(?![0-9])/.exec(name) || [];
  return y ? `${y}-${m}-${d}` : '';
}

// The current (UDiFF) layout, and the two layouts used before July 2024. The
// oldest BSE files have neither a date (taken from the file name) nor ISINs
// (matched by BSE code instead).
const LAYOUTS = [
  {
    key: 'TradDt', exchange: 'Src', isin: 'ISIN', symbol: 'TckrSymb', scripCode: 'FinInstrmId', series: 'SctySrs',
    date: 'TradDt', open: 'OpnPric', high: 'HghPric', low: 'LwPric', close: 'ClsPric', ltp: 'LastPric',
    prevClose: 'PrvsClsgPric', volume: 'TtlTradgVol', tradedValue: 'TtlTrfVal',
  },
  {
    key: 'SC_CODE', fixedExchange: 'BSE', isin: 'ISIN_CODE', symbol: '', scripCode: 'SC_CODE', series: 'SC_GROUP',
    date: 'TRADING_DATE', open: 'OPEN', high: 'HIGH', low: 'LOW', close: 'CLOSE', ltp: 'LAST',
    prevClose: 'PREVCLOSE', volume: 'NO_OF_SHRS', tradedValue: 'NET_TURNOV',
  },
  {
    key: 'TOTTRDQTY', fixedExchange: 'NSE', isin: 'ISIN', symbol: 'SYMBOL', scripCode: '', series: 'SERIES',
    date: 'TIMESTAMP', open: 'OPEN', high: 'HIGH', low: 'LOW', close: 'CLOSE', ltp: 'LAST',
    prevClose: 'PREVCLOSE', volume: 'TOTTRDQTY', tradedValue: 'TOTTRDVAL',
  },
];

// CSV rows of ONE file → { exchange, date, rows }. Throws if it isn't usable.
export function parseBhavRows(csvRows, fileName = '') {
  const columns = Object.keys(csvRows[0] || {}).map((k) => k.trim().toLowerCase());
  const f = LAYOUTS.find((l) => columns.includes(l.key.toLowerCase()));
  if (!f) throw new Error('not a BSE or NSE bhavcopy');
  const nameDate = dateFromName(fileName);
  const rows = csvRows
    .filter((raw) => pick(raw, f.key)) // ignore blank lines
    .map((raw) => ({
      exchange: f.fixedExchange || pick(raw, f.exchange).toUpperCase(),
      isin: pick(raw, f.isin).toUpperCase(),
      symbol: pick(raw, f.symbol).toUpperCase(),
      scripCode: pick(raw, f.scripCode),
      series: pick(raw, f.series).toUpperCase(),
      date: isoDate(pick(raw, f.date)) || nameDate,
      open: num(pick(raw, f.open)),
      high: num(pick(raw, f.high)),
      low: num(pick(raw, f.low)),
      close: num(pick(raw, f.close)),
      ltp: num(pick(raw, f.ltp)),
      prevClose: num(pick(raw, f.prevClose)),
      volume: num(pick(raw, f.volume)),
      tradedValue: num(pick(raw, f.tradedValue)),
    }));
  if (rows.length === 0) throw new Error('no price rows found');
  if (rows.some((r) => !r.date)) throw new Error('has no date — name the file by its date, e.g. 20160401.csv');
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
 * Files of a folder → [{ date, BSE?, NSE? }], newest first. The exchange comes
 * from the folder (BSE/20260601.csv) or from the exchange's own file name.
 */
export function groupBhavFiles(files) {
  const days = {};
  [...files].forEach((file) => {
    const parts = (file.webkitRelativePath || file.name).split('/');
    const name = parts.pop();
    const date = dateFromName(name);
    if (!date || !/\.csv$/i.test(name)) return;
    const folder = (parts.pop() || '').toUpperCase();
    const inFolder = folder === 'BSE' || folder === 'NSE';
    const exchange = inFolder ? folder : (/(?:^|_)(BSE|NSE)(?=_)/i.exec(name)?.[1] || '').toUpperCase();
    if (!exchange) return;
    const day = (days[date] = days[date] || { date });
    if (!day[exchange] || inFolder) day[exchange] = file;
  });
  return Object.values(days).sort((a, b) => b.date.localeCompare(a.date));
}

const sum = (a, b) => (a == null && b == null ? null : (a ?? 0) + (b ?? 0));

/**
 * @param files      { BSE?: parsed, NSE?: parsed } — same date
 * @param companies  company master
 * @param codes      { BSE: { [scripCode]: companyId }, NSE: { [symbol]: companyId } } —
 *                   matches older files: rows without an ISIN, or with the ISIN
 *                   the company had before a split
 * @returns {{ quotes, missing, skipped }}
 *   quotes  → one per company, with companyId, companyName and `exchange` (where
 *             the prices come from); volume and tradedValue are BSE + NSE together
 *   missing → companies with no price in the loaded file(s)
 *   skipped → file rows whose ISIN isn't in the company master
 */
export function mergeBhav(files, companies, codes = {}) {
  const byIsin = {};
  companies.forEach((c) => {
    if (c.ISIN) byIsin[c.ISIN.trim().toUpperCase()] = c;
  });

  const byId = Object.fromEntries(companies.map((c) => [c.id, c]));
  const companyOf = (r) => {
    if (byIsin[r.isin]) return byIsin[r.isin];
    const c = byId[codes[r.exchange]?.[r.exchange === 'NSE' ? r.symbol : r.scripCode]];
    return c && (!r.isin || isNewerIsin(r.isin, (c.ISIN || '').trim().toUpperCase())) ? c : null;
  };

  const chosen = {}; // companyId → row
  let skipped = 0;
  ['BSE', 'NSE'].forEach((exchange) => {
    const own = {};
    (files[exchange]?.rows || []).forEach((r) => {
      const c = companyOf(r);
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
