// DashboardLayout rows are the user's dashboards, plus one row with this
// reserved name holding the widgets of the company dialog (shared by all
// companies). The Dashboard page skips it.
export const COMPANY_LAYOUT_NAME = '__company_dialog__';

// widgets come back as a JSON string or as an array, depending on the client
export const parseWidgets = (w) => {
  let v = w;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      v = null;
    }
  }
  return Array.isArray(v) ? v : [];
};
