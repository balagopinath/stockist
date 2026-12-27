import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { generateClient } from 'aws-amplify/data';
import GridLayout from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { Alert, Button, Card, Dropdown, Empty, Space, Spin, Statistic, Table, Tag, message } from 'antd';
import { COMPANY_LAYOUT_NAME, parseWidgets } from './widgetLayout';

const client = generateClient();

// loaded on demand: keeps ECharts out of the main bundle
const PriceVolumeChart = lazy(() => import('./PriceVolumeChart'));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const green = '#3f8600';
const red = '#cf1322';
const money = (v) =>
  v == null ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const qty = (v) => (v == null ? '—' : Number(v).toLocaleString('en-IN'));
const pct = (v) => (v == null ? '—' : `${Number(v).toFixed(2)}%`);
const signed = (v) => (v == null ? undefined : { color: v >= 0 ? green : red });
const pnl = (v) => (v == null ? '—' : <span style={signed(v)}>{money(v)}</span>);

async function listAll(model, args) {
  let all = [];
  let nextToken = null;
  do {
    const { data, nextToken: nt, errors } = await model.list({ limit: 1000, nextToken, ...args });
    if (errors) throw new Error(errors.map((e) => e.message).join(', '));
    all = all.concat(data);
    nextToken = nt;
  } while (nextToken);
  return all;
}

// Runs `load` for each company → { data, error }; both empty while loading.
function useCompanyData(companyId, load) {
  const [state, setState] = useState({});
  const loadRef = useRef(load);
  useEffect(() => {
    let active = true;
    setState({});
    loadRef.current(companyId).then(
      (data) => active && setState({ data }),
      (e) => active && setState({ error: e.message })
    );
    return () => {
      active = false;
    };
  }, [companyId]);
  return state;
}

// Width of an element, ignoring 0: the tab is hidden while Trading is open, and
// react-grid-layout's own WidthProvider would collapse the widgets then.
function useWidth() {
  const [node, ref] = useState(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!node) return undefined;
    const measure = () => {
      const w = node.clientWidth; // not affected by the dialog's zoom-in animation
      if (w > 0) setWidth(w);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return [ref, width];
}

const Loading = () => (
  <div style={{ height: '100%', minHeight: 80, display: 'grid', placeItems: 'center' }}>
    <Spin />
  </div>
);
const Nothing = ({ children }) => (
  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={children} />
);
const LoadError = ({ children }) => <Alert type="error" showIcon message={`Couldn't load: ${children}`} />;

function PriceVolume({ quotes }) {
  if (quotes.error) return <LoadError>{quotes.error}</LoadError>;
  if (!quotes.data) return <Loading />;
  if (!quotes.data.length) return <Nothing>No daily prices for this company yet</Nothing>;
  return (
    <Suspense fallback={<Loading />}>
      <PriceVolumeChart rows={quotes.data} />
    </Suspense>
  );
}

function PriceSummary({ quotes }) {
  if (quotes.error) return <LoadError>{quotes.error}</LoadError>;
  if (!quotes.data) return <Loading />;
  const rows = quotes.data;
  if (!rows.length) return <Nothing>No daily prices for this company yet</Nothing>;
  const last = rows[rows.length - 1];
  const change = last.prevClose ? last.price - last.prevClose : null;
  const since = `since ${Number(rows[0].date.slice(8))} ${MONTHS[Number(rows[0].date.slice(5, 7)) - 1]}`;
  const vols = rows.slice(-20).map((r) => r.volume).filter((v) => v != null);
  return (
    <Space size={[24, 4]} wrap>
      <Statistic title="Close" value={money(last.price)} />
      <Statistic
        title="Day change"
        value={change == null ? '—' : `${money(change)} (${pct((change / last.prevClose) * 100)})`}
        valueStyle={signed(change)}
      />
      <Statistic title={`High ${since}`} value={money(Math.max(...rows.map((r) => r.price)))} />
      <Statistic title={`Low ${since}`} value={money(Math.min(...rows.map((r) => r.price)))} />
      <Statistic title="Volume" value={qty(last.volume)} />
      <Statistic
        title="Avg volume (20 days)"
        value={vols.length ? qty(Math.round(vols.reduce((a, b) => a + b, 0) / vols.length)) : '—'}
      />
    </Space>
  );
}

const balanceOf = (l) => l.balanceQty ?? l.quantity ?? 0;

// Specific-lot figures: the app's source of truth for holdings.
function Position({ loading, price, specLots, realized }) {
  if (loading) return <Loading />;
  const open = specLots.filter((l) => balanceOf(l) > 0);
  const held = open.reduce((s, l) => s + balanceOf(l), 0);
  const invested = open.reduce((s, l) => s + balanceOf(l) * l.avgPrice, 0);
  const value = price != null ? held * price : null;
  const unrealized = held && value != null ? value - invested : null;
  return (
    <Space size={[24, 4]} wrap>
      <Statistic title="Held" value={qty(held)} />
      <Statistic title="Average cost" value={held ? money(invested / held) : '—'} />
      <Statistic title="Invested" value={money(invested)} />
      <Statistic title="Current value" value={money(value)} />
      <Statistic
        title="Unrealized P&L"
        value={
          unrealized == null
            ? '—'
            : `${money(unrealized)}${invested ? ` (${pct((unrealized / invested) * 100)})` : ''}`
        }
        valueStyle={signed(unrealized)}
      />
      <Statistic title="Realized P&L" value={money(realized)} valueStyle={signed(realized)} />
    </Space>
  );
}

function Shareholding({ companyId }) {
  const { data, error } = useCompanyData(companyId, async (id) => {
    const rows = await listAll(client.models.ShareholdingPattern, { companyId: id });
    return rows.sort((a, b) => b.quarterEnd.localeCompare(a.quarterEnd));
  });
  if (error) return <LoadError>{error}</LoadError>;
  if (!data) return <Loading />;
  if (!data.length) return <Nothing>No shareholding imported for this company yet</Nothing>;
  return (
    <Table
      rowKey="quarterEnd"
      size="small"
      pagination={false}
      dataSource={data}
      columns={[
        { title: 'Quarter', dataIndex: 'quarterName', render: (v, r) => v || r.quarterEnd },
        { title: 'Promoter', dataIndex: 'promoterPct', align: 'right', render: pct },
        { title: 'Public', dataIndex: 'publicPct', align: 'right', render: pct },
        { title: 'Pledged', dataIndex: 'promoterPledgedPct', align: 'right', render: pct },
        { title: 'Total shares', dataIndex: 'totalShares', align: 'right', render: qty },
      ]}
    />
  );
}

function RecentTrades({ loading, timeline }) {
  if (loading) return <Loading />;
  if (!timeline.length) return <Nothing>No delivery trades for this stock</Nothing>;
  return (
    <Table
      rowKey="key"
      size="small"
      pagination={false}
      dataSource={timeline.slice(0, 10)}
      columns={[
        { title: 'Date', dataIndex: 'date' },
        {
          title: 'Action',
          dataIndex: 'side',
          render: (v) => (v === 'BUY' ? <Tag color="geekblue">Buy</Tag> : <Tag color="gold">Sell</Tag>),
        },
        { title: 'Qty', dataIndex: 'qty', align: 'right', render: qty },
        { title: 'Price', dataIndex: 'price', align: 'right', render: money },
        { title: 'Realized P&L', dataIndex: 'pnl', align: 'right', render: pnl },
      ]}
    />
  );
}

function OpenLots({ loading, price, specLots }) {
  if (loading) return <Loading />;
  const rows = specLots.filter((l) => balanceOf(l) > 0);
  if (!rows.length) return <Nothing>No open lots</Nothing>;
  return (
    <Table
      rowKey="id"
      size="small"
      pagination={false}
      dataSource={rows}
      columns={[
        { title: 'Buy date', dataIndex: 'buyDate' },
        { title: 'Balance', key: 'balance', align: 'right', render: (_, l) => qty(balanceOf(l)) },
        { title: 'Buy ₹', dataIndex: 'avgPrice', align: 'right', render: money },
        {
          title: 'Unrealized P&L',
          key: 'pnl',
          align: 'right',
          render: (_, l) => pnl(price == null ? null : (price - l.avgPrice) * balanceOf(l)),
        },
      ]}
    />
  );
}

// Every widget the user can add. `size` is in grid units (12 columns wide).
const WIDGETS = {
  priceVolume: { title: 'Price and volume', size: { w: 12, h: 5 }, Body: PriceVolume },
  position: { title: 'My position', size: { w: 6, h: 3 }, Body: Position },
  priceSummary: { title: 'Price summary', size: { w: 6, h: 3 }, Body: PriceSummary },
  shareholding: { title: 'Shareholding', size: { w: 6, h: 4 }, Body: Shareholding, model: 'ShareholdingPattern' },
  recentTrades: { title: 'Recent trades', size: { w: 6, h: 4 }, Body: RecentTrades },
  openLots: { title: 'Open lots', size: { w: 6, h: 4 }, Body: OpenLots },
};
const DEFAULT_WIDGETS = [{ i: 'w1', type: 'priceVolume', x: 0, y: 0, w: 12, h: 5 }];
const available = (type) =>
  WIDGETS[type] && (!WIDGETS[type].model || !!client.models[WIDGETS[type].model]);

/**
 * Dashboard tab of the company dialog. The user picks, moves and resizes the
 * widgets; one layout per user, used for every company.
 */
export default function CompanyDashboard({ companyId, loading, price, specLots, timeline, realized }) {
  // undefined = loading · null = nothing saved yet · otherwise the row's id
  const [layoutId, setLayoutId] = useState(undefined);
  const [layoutError, setLayoutError] = useState(null);
  const [saved, setSaved] = useState(DEFAULT_WIDGETS);
  const [draft, setDraft] = useState(null); // widgets while customizing
  const [saving, setSaving] = useState(false);
  const [gridRef, gridWidth] = useWidth();

  const quotes = useCompanyData(companyId, async (id) => {
    if (!client.models.DailyQuote) return [];
    // companyId is the table key, so this reads only this company's days
    const rows = await listAll(client.models.DailyQuote, { companyId: id });
    return rows
      .map((q) => ({ date: q.date, price: q.close ?? q.ltp, prevClose: q.prevClose, volume: q.volume }))
      .filter((r) => r.price != null)
      .sort((a, b) => a.date.localeCompare(b.date));
  });

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const rows = await listAll(client.models.DashboardLayout);
        if (!active) return;
        const row = rows.find((r) => r.name === COMPANY_LAYOUT_NAME);
        if (row) setSaved(parseWidgets(row.widgets));
        setLayoutId(row ? row.id : null);
      } catch (e) {
        if (active) setLayoutError(e.message); // default widgets, can't customize
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const editing = draft != null;
  const widgets = (draft ?? saved).filter((w) => available(w.type));
  const unused = Object.keys(WIDGETS).filter(
    (type) => available(type) && !widgets.some((w) => w.type === type)
  );

  function addWidget(type) {
    const y = widgets.reduce((m, w) => Math.max(m, w.y + w.h), 0);
    setDraft([...widgets, { i: `w${Date.now()}`, type, x: 0, y, ...WIDGETS[type].size }]);
  }

  function onLayoutChange(layout) {
    setDraft((cur) =>
      cur &&
      cur.map((w) => {
        const l = layout.find((x) => x.i === w.i);
        return l ? { ...w, x: l.x, y: l.y, w: l.w, h: l.h } : w;
      })
    );
  }

  async function save() {
    setSaving(true);
    try {
      const row = { name: COMPANY_LAYOUT_NAME, widgets: JSON.stringify(draft) };
      const { data, errors } = layoutId
        ? await client.models.DashboardLayout.update({ id: layoutId, ...row })
        : await client.models.DashboardLayout.create(row);
      if (errors) throw new Error(errors.map((e) => e.message).join(', '));
      setLayoutId(data.id);
      setSaved(draft);
      setDraft(null);
    } catch (e) {
      message.error(`Couldn't save the layout: ${e.message}`);
    } finally {
      setSaving(false);
    }
  }

  if (layoutId === undefined && !layoutError) return <Loading />;

  const props = { companyId, loading, price, specLots, timeline, realized, quotes };
  return (
    <div ref={gridRef}>
      <div className="company-dashboard-bar">
        {editing ? (
          <Space>
            <Dropdown
              trigger={['click']}
              disabled={!unused.length}
              menu={{
                items: unused.map((type) => ({ key: type, label: WIDGETS[type].title })),
                onClick: ({ key }) => addWidget(key),
              }}
            >
              <Button size="small">+ Add widget</Button>
            </Dropdown>
            <Button size="small" disabled={saving} onClick={() => setDraft(null)}>
              Cancel
            </Button>
            <Button size="small" type="primary" loading={saving} onClick={save}>
              Done
            </Button>
          </Space>
        ) : (
          <Button
            size="small"
            disabled={!!layoutError}
            title={layoutError ? `Couldn't load your layout: ${layoutError}` : undefined}
            onClick={() => setDraft(saved)}
          >
            Customize
          </Button>
        )}
      </div>
      {widgets.length === 0 ? (
        <Empty description="No widgets. Click Customize → Add widget." />
      ) : (
        <GridLayout
          width={gridWidth || 1200}
          layout={widgets.map(({ i, x, y, w, h }) => ({ i, x, y, w, h, minW: 3, minH: 2 }))}
          cols={12}
          rowHeight={60}
          margin={[16, 16]}
          containerPadding={[0, 0]}
          isDraggable={editing}
          isResizable={editing}
          draggableHandle=".ant-card-head"
          draggableCancel=".ant-btn"
          onLayoutChange={onLayoutChange}
        >
          {widgets.map((w) => {
            const { title, Body } = WIDGETS[w.type];
            return (
              <div key={w.i}>
                <Card
                  size="small"
                  title={title}
                  style={{ height: '100%' }}
                  styles={{
                    header: { cursor: editing ? 'move' : undefined },
                    body: { height: 'calc(100% - 38px)', overflow: 'auto' },
                  }}
                  extra={
                    editing ? (
                      <Button
                        size="small"
                        danger
                        type="text"
                        onClick={() => setDraft(widgets.filter((x) => x.i !== w.i))}
                      >
                        Remove
                      </Button>
                    ) : null
                  }
                >
                  <Body {...props} />
                </Card>
              </div>
            );
          })}
        </GridLayout>
      )}
    </div>
  );
}
