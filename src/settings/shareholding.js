// Parse an exchange shareholding-pattern (SHP) export into one flat row per
// ISIN. Input shape (BSE): { exchange, qtrId, scripts: [{ ISIN, Table,
// Table1, Table3, ... }] } where
//   Table[0]  = filing header (quarter name, filed date, PSU flag)
//   Table1    = summary rows by category code:
//                 STA1A2 promoter · STB1B2B3 public · STC1C2 non-promoter
//                 non-public · STABC grand total
//   Table3[0] = scrip code + quarter start/end dates
// Pure (no Amplify), so it can be unit-tested.

const MONTHS = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

// "30 Sep 2026" -> "2026-09-30"
function dmyToIso(s) {
  const m = /^(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4})$/.exec(String(s || '').trim());
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  return `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
}

// "Sep-26" -> last day of that month, "2026-09-30"
function qtrNameToIso(s) {
  const m = /^([A-Za-z]{3})-(\d{2})$/.exec(String(s || '').trim());
  if (!m || !MONTHS[m[1].toLowerCase()]) return null;
  const y = 2000 + Number(m[2]);
  const mo = Number(MONTHS[m[1].toLowerCase()]);
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return `${y}-${String(mo).padStart(2, '0')}-${last}`;
}

// BSE timestamps are IST without a zone: "2026-10-13T13:05:08.97"
function istToIso(s) {
  if (!s) return null;
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));

/**
 * @returns {{ exchange, qtrId, rows: Array }} — each row has `status`:
 *   'ok'    → usable filing
 *   'empty' → no filing for the quarter (all zeros; ETFs/funds, non-filers)
 */
export function parseShareholding(json) {
  if (!json || !Array.isArray(json.scripts)) {
    throw new Error('Not a shareholding file: expected { exchange, qtrId, scripts: [...] }');
  }
  const exchange = String(json.exchange || '').toLowerCase() || null;
  const fileQtrId = num(json.qtrId);

  const rows = json.scripts.map((s) => {
    const ISIN = String(s.ISIN || '').trim().toUpperCase();
    const head = (s.Table || [])[0] || {};
    const meta = (s.Table3 || [])[0] || {};
    const byCode = {};
    (s.Table1 || []).forEach((r) => (byCode[r.Fld_Code] = r));
    const A = byCode.STA1A2 || {};
    const B = byCode.STB1B2B3 || {};
    const T = byCode.STABC || {};

    const totalShares = num(T.Fld_TotalNoOfShares);
    const base = { ISIN, name: head.slongname || meta.slongname || '' };
    if (!ISIN || !totalShares) return { ...base, status: 'empty' };

    const promoterShares = num(A.Fld_TotalNoOfShares) || 0;
    const publicShares = num(B.Fld_TotalNoOfShares) || 0;
    const otherShares = Math.max(0, totalShares - promoterShares - publicShares);

    return {
      ...base,
      status: 'ok',
      exchange,
      qtrId: num(head.Qtr_Id) ?? num(meta.fld_quarterid) ?? fileQtrId,
      quarterName: head.Fld_qtrname || null,
      quarterEnd: dmyToIso(meta.fld_enddate) || qtrNameToIso(head.Fld_qtrname),
      scripCode: meta.nscripcode != null ? String(meta.nscripcode) : null,
      filedAt: istToIso(head.Fld_AuthoriseDate),
      totalShares,
      dilutedShares: num(T.Fld_TotaldilutedShares),
      promoterShares,
      promoterPct: num(A.Fld_TotalPercentageOf_A_B_C2) ?? 0,
      promoterHolders: num(A.Fld_NoOfShareHolders),
      publicShares,
      publicPct: num(B.Fld_TotalPercentageOf_A_B_C2) ?? 0,
      publicHolders: num(B.Fld_NoOfShareHolders),
      otherShares,
      otherPct: Math.round((otherShares / totalShares) * 1e6) / 1e4,
      promoterPledgedShares: num(A.Fld_PledgeEncumberedNoOfShares),
      promoterPledgedPct: num(A.Fld_PledgeEncumberedPercentage),
      promoterLockedInShares: num(A.Fld_NoOfLockedInShares),
      isPSU: !!head.Fld_IsPSU,
    };
  });

  return { exchange, qtrId: fileQtrId, rows };
}

// Fields written to the ShareholdingPattern model (besides companyId).
export const SHP_FIELDS = [
  'quarterEnd', 'qtrId', 'quarterName', 'ISIN', 'exchange', 'scripCode', 'filedAt',
  'totalShares', 'dilutedShares',
  'promoterShares', 'promoterPct', 'promoterHolders',
  'publicShares', 'publicPct', 'publicHolders',
  'otherShares', 'otherPct',
  'promoterPledgedShares', 'promoterPledgedPct', 'promoterLockedInShares',
  'isPSU',
];

// Market cap in ₹ crore from shares × price (null if either is missing).
export function marketCapCr(shares, price) {
  if (!shares || !price) return null;
  return (shares * price) / 1e7;
}
