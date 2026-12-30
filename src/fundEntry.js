// Broker items: deposits / withdrawals in Funds that aren't the user's own money
// — auction settlements, margin reversals, AMC, call & trade charges. They change
// the cash balance but not the capital put in or taken out. Marked by a prefix on
// the entry's note, so the entry keeps its type and no schema change is needed.
const PREFIX = '[Broker]';

export const isBrokerItem = (e) =>
  (e.type === 'DEPOSIT' || e.type === 'WITHDRAWAL') && (e.note || '').startsWith(PREFIX);

// The note without the mark
export const noteOf = (e) =>
  isBrokerItem(e) ? e.note.slice(PREFIX.length).trim() : e.note || '';

// The note to save for a broker item, or for the user's own money
export const markedNote = (note, broker) => {
  const text = (note || '').trim();
  return broker ? `${PREFIX} ${text}`.trim() : text || null;
};
