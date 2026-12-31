import { useEffect, useMemo, useState } from 'react';
import { generateClient } from 'aws-amplify/data';
import dayjs from 'dayjs';
import {
  Typography,
  Space,
  Table,
  Button,
  Card,
  Statistic,
  Modal,
  InputNumber,
  Input,
  Tag,
  Tooltip,
  Alert,
  message,
  Row,
  Col,
} from 'antd';
import { accountHistory, accountValue } from '../accountHistory';
import { isBrokerItem } from '../fundEntry';
import { loadMonthEndPrices, monthEnd } from './monthEndPrices';
import PnlBreakupDialog from './PnlBreakupDialog';

const client = generateClient();

const money = (v) =>
  v == null || Number.isNaN(v)
    ? '—'
    : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// two decimals, and no "-0.00%"
const percent = (v) => (v == null ? '—' : `${(Math.round(v * 100) / 100 || 0).toFixed(2)}%`);

// green: reached the monthly rate · amber: a profit, but below it · red: a loss
const returnColor = (v, target) => {
  if (v == null) return undefined;
  if (v < 0) return '#cf1322';
  return v >= target ? '#389e0d' : '#d48806';
};

const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

const previousMonth = (mo) => dayjs(`${mo}-01`).subtract(1, 'month').format('YYYY-MM');

const monthLabel = (mo) => (mo ? dayjs(`${mo}-01`).format('MMMM YYYY') : '—');

// inclusive list of 'YYYY-MM' from start to end
function monthsBetween(start, end) {
  const res = [];
  let [y, m] = start.split('-').map(Number);
  const [ey, em] = end.split('-').map(Number);
  let guard = 0;
  while ((y < ey || (y === ey && m <= em)) && guard < 600) {
    res.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    guard += 1;
  }
  return res;
}

async function listAll(model, filter) {
  let all = [];
  let nextToken = null;
  do {
    const { data, nextToken: nt, errors } = await model.list({ limit: 1000, nextToken, ...(filter ? { filter } : {}) });
    if (errors) throw new Error(errors.map((e) => e.message).join(', '));
    all = all.concat(data);
    nextToken = nt;
  } while (nextToken);
  return all;
}

export default function CapitalTracker() {
  const [config, setConfig] = useState(null);
  const [months, setMonths] = useState([]); // CapitalMonth rows
  const [trades, setTrades] = useState(null); // { books, details, openAllocations, specLots }
  const [currentPrice, setCurrentPrice] = useState({}); // companyId -> latest price
  const [heldNow, setHeldNow] = useState({}); // companyId -> shares in holdings, to compare
  const [pastPrices, setPastPrices] = useState(null); // 'companyId|month' -> month-end price
  const [oldPriceMonths, setOldPriceMonths] = useState([]); // valued partly at older prices
  const [funds, setFunds] = useState([]); // FundEntry rows
  const [loading, setLoading] = useState(true);
  const [deployed, setDeployed] = useState(true);

  // setup / settings dialog
  const [setupOpen, setSetupOpen] = useState(false);
  const [fCapital, setFCapital] = useState(100000);
  const [fRate, setFRate] = useState(2);
  const [fStart, setFStart] = useState(thisMonth());
  const [savingCfg, setSavingCfg] = useState(false);

  // per-month edit dialog (trading P&L override + note only — cash comes from Funds)
  const [editRow, setEditRow] = useState(null);
  const [breakupRow, setBreakupRow] = useState(null); // month whose P&L is explained
  const [eOverride, setEOverride] = useState(null);
  const [eNote, setENote] = useState('');
  const [savingRow, setSavingRow] = useState(false);

  async function load() {
    setLoading(true);
    try {
      if (!client.models.CapitalConfig || !client.models.CapitalMonth) {
        setDeployed(false);
        return;
      }
      const [cfgs, ms, books, fes, details, openAllocations, specLots, fifoLots, quotes] = await Promise.all([
        listAll(client.models.CapitalConfig),
        listAll(client.models.CapitalMonth),
        listAll(client.models.TradeBook),
        client.models.FundEntry ? listAll(client.models.FundEntry) : [],
        listAll(client.models.TradeDetail),
        listAll(client.models.TradeLotAllocation, { kind: { eq: 'OPEN' } }),
        listAll(client.models.HoldingSpecificLot),
        listAll(client.models.HoldingFIFO, { soldOut: { ne: true } }),
        listAll(client.models.CurrentQuote),
      ]);
      const cfg = cfgs[0] || null;
      setConfig(cfg);
      setMonths(ms);
      setTrades({ books, details, openAllocations, specLots });
      setCurrentPrice(Object.fromEntries(quotes.map((q) => [q.companyId, q.close ?? q.ltp])));
      const held = {};
      fifoLots.forEach((l) => {
        held[l.companyId] = (held[l.companyId] || 0) + (l.balanceQty ?? l.quantity);
      });
      setHeldNow(held);
      setFunds(fes);
      if (cfg) {
        setFCapital(cfg.initialCapital);
        setFRate(cfg.monthlyRatePct);
        setFStart(cfg.startMonth);
      }
    } catch (e) {
      message.error(`Failed to load: ${e.message}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  // every trade replayed at the price really paid (see accountHistory)
  const history = useMemo(
    () => (trades ? accountHistory({ ...trades, funds }) : null),
    [trades, funds]
  );
  const partsByMonth = history?.byMonth || {};

  // holdings at the end of each finished month, from the one before the start
  const pastHoldings = useMemo(() => {
    if (!history || !config) return null;
    const res = {};
    monthsBetween(previousMonth(config.startMonth), previousMonth(thisMonth())).forEach((mo) => {
      res[mo] = history.at(monthEnd(mo));
    });
    return res;
  }, [history, config]);

  useEffect(() => {
    if (!pastHoldings) return undefined;
    let stale = false;
    const wanted = Object.entries(pastHoldings).flatMap(([month, h]) =>
      Object.keys(h.qty).map((companyId) => ({ companyId, month }))
    );
    loadMonthEndPrices(client.models.DailyQuote, wanted)
      .then(({ prices, oldMonths }) => {
        if (stale) return;
        setPastPrices(prices);
        setOldPriceMonths(oldMonths);
      })
      .catch((e) => !stale && message.error(`Couldn't load month-end prices: ${e.message}`));
    return () => {
      stale = true;
    };
  }, [pastHoldings]);

  // deposits / withdrawals per month, straight from the Funds ledger.
  // (Withdrawals are stored negative in FundEntry.)
  const fundsByMonth = useMemo(() => {
    const m = {};
    funds.forEach((f) => {
      if (f.type !== 'DEPOSIT' && f.type !== 'WITHDRAWAL') return;
      if (isBrokerItem(f)) return; // broker charges and settlements aren't capital
      const mo = (f.date || '').slice(0, 7);
      if (!mo) return;
      const g = (m[mo] = m[mo] || { deposit: 0, withdrawal: 0 });
      if (f.type === 'DEPOSIT') g.deposit += f.amount || 0;
      else g.withdrawal += Math.abs(f.amount || 0);
    });
    return m;
  }, [funds]);

  const monthByKey = useMemo(
    () => Object.fromEntries(months.map((r) => [r.month, r])),
    [months]
  );

  // build the running chain start → current month
  const rows = useMemo(() => {
    if (!config) return [];
    const rate = (config.monthlyRatePct || 0) / 100;
    const end = thisMonth();
    const keys = monthsBetween(
      config.startMonth,
      end < config.startMonth ? config.startMonth : end
    );
    // cash + shares at the end of a month; now, for the current one
    const valueOf = (mo) => {
      if (!history) return null;
      if (mo >= end) return accountValue(history.at('9999'), (id) => currentPrice[id]);
      if (!pastPrices || !pastHoldings?.[mo]) return null;
      return accountValue(pastHoldings[mo], (id) => pastPrices[`${id}|${mo}`]);
    };
    let opening = config.initialCapital || 0;
    let started = valueOf(previousMonth(config.startMonth))?.total ?? null;
    return keys.map((mo) => {
      const rec = monthByKey[mo];
      const fm = fundsByMonth[mo] || { deposit: 0, withdrawal: 0 };
      const interest = opening * rate;
      const parts = history?.byMonth[mo];
      const autoPnl = parts?.pnl;
      const tradePnl = rec && rec.profitOverride != null ? rec.profitOverride : autoPnl;
      const overridden = !!(rec && rec.profitOverride != null);
      const deposit = fm.deposit;
      const withdrawal = fm.withdrawal;
      const closing = opening * (1 + rate) + deposit - withdrawal;
      const actual = valueOf(mo);
      const row = {
        key: mo,
        month: mo,
        opening,
        interest,
        rate,
        tradePnl,
        overridden,
        parts,
        started, // actual value the month started with
        // what trading earned on it
        returnPct: tradePnl != null && started > 0 ? (tradePnl / started) * 100 : null,
        actual,
        toRecover: actual ? closing - actual.total : null,
        deposit,
        withdrawal,
        closing,
        note: rec?.note || '',
      };
      opening = closing;
      started = actual?.total ?? null;
      return row;
    });
  }, [config, monthByKey, fundsByMonth, history, pastHoldings, pastPrices, currentPrice]);

  const latest = rows[rows.length - 1];
  const goal = latest ? latest.closing : config?.initialCapital || 0;
  const missingPrices = rows.reduce((s, r) => s + (r.actual?.missing || 0), 0);
  // the trades should add up to today's holdings; if not, actual value is off
  const heldByTrades = history ? history.at('9999').qty : {};
  const mismatched = history
    ? [...new Set([...Object.keys(heldByTrades), ...Object.keys(heldNow)])].filter(
        (id) => Math.abs((heldByTrades[id] || 0) - (heldNow[id] || 0)) > 1e-6
      ).length
    : 0;
  const totalWithdrawn = rows.reduce((s, r) => s + (r.withdrawal || 0), 0);
  const totalDeposited = rows.reduce((s, r) => s + (r.deposit || 0), 0);
  const totalTradePnl = rows.reduce((s, r) => s + (r.tradePnl || 0), 0);
  // average per month, weighted by the actual value each month started with
  const measured = rows.filter((r) => r.returnPct != null);
  const avgReturn = measured.length
    ? (measured.reduce((s, r) => s + r.tradePnl, 0) / measured.reduce((s, r) => s + r.started, 0)) * 100
    : null;

  async function saveConfig() {
    if (!(fCapital > 0)) return message.error('Enter a starting capital.');
    if (!(fRate > 0)) return message.error('Enter a monthly rate.');
    if (!/^\d{4}-\d{2}$/.test(fStart)) return message.error('Pick a valid start month.');
    setSavingCfg(true);
    try {
      if (config) {
        const { errors } = await client.models.CapitalConfig.update({
          id: config.id,
          initialCapital: fCapital,
          monthlyRatePct: fRate,
          startMonth: fStart,
        });
        if (errors) throw new Error(errors.map((e) => e.message).join(', '));
      } else {
        const { errors } = await client.models.CapitalConfig.create({
          initialCapital: fCapital,
          monthlyRatePct: fRate,
          startMonth: fStart,
        });
        if (errors) throw new Error(errors.map((e) => e.message).join(', '));
      }
      message.success('Saved');
      setSetupOpen(false);
      load();
    } catch (e) {
      message.error(`Failed: ${e.message}`);
    } finally {
      setSavingCfg(false);
    }
  }

  function openEdit(row) {
    setEditRow(row);
    setEOverride(row.overridden ? row.tradePnl : null);
    setENote(row.note || '');
  }

  async function saveRow() {
    setSavingRow(true);
    try {
      const rec = monthByKey[editRow.month];
      const payload = {
        month: editRow.month,
        profitOverride: eOverride,
        note: eNote || null,
      };
      if (rec) {
        const { errors } = await client.models.CapitalMonth.update({ id: rec.id, ...payload });
        if (errors) throw new Error(errors.map((e) => e.message).join(', '));
      } else {
        const { errors } = await client.models.CapitalMonth.create(payload);
        if (errors) throw new Error(errors.map((e) => e.message).join(', '));
      }
      message.success('Saved');
      setEditRow(null);
      load();
    } catch (e) {
      message.error(`Failed: ${e.message}`);
    } finally {
      setSavingRow(false);
    }
  }

  const ratePct = config ? config.monthlyRatePct : fRate;

  const columns = [
    {
      title: 'Month',
      dataIndex: 'month',
      render: (mo) => monthLabel(mo),
    },
    {
      title: 'Goal at start',
      dataIndex: 'opening',
      align: 'right',
      render: (v) => money(v),
    },
    {
      title: `Interest (${ratePct}%)`,
      dataIndex: 'interest',
      align: 'right',
      render: (v) => <span style={{ color: '#389e0d' }}>{money(v)}</span>,
    },
    {
      title: 'Trading P&L',
      dataIndex: 'tradePnl',
      align: 'right',
      render: (v, r) =>
        v == null ? (
          '—'
        ) : (
          <Space size={4}>
            <Tooltip
              title={
                r.parts && !r.overridden ? (
                  <>
                    {[
                      ['Shares sold at a profit', r.parts.profit],
                      ['Shares sold at a loss', r.parts.loss],
                      ['Intraday', r.parts.intraday],
                      ['Charges', r.parts.charges],
                      ['Broker items', r.parts.broker],
                    ]
                      .filter(([, x]) => x)
                      .map(([label, x]) => (
                        <div key={label}>
                          {label}: {money(x)}
                        </div>
                      ))}
                  </>
                ) : null
              }
            >
              <span style={{ color: v >= 0 ? '#389e0d' : '#cf1322' }}>{money(v)}</span>
            </Tooltip>
            {r.overridden && <Tag color="gold">manual</Tag>}
          </Space>
        ),
    },
    {
      title: (
        <Tooltip title={`Trading P&L ÷ the actual value the month started with. Green: ${ratePct}% or more · amber: a profit below ${ratePct}% · red: a loss.`}>
          <span style={{ borderBottom: '1px dotted', cursor: 'help' }}>Return %</span>
        </Tooltip>
      ),
      dataIndex: 'returnPct',
      align: 'right',
      render: (v) => <span style={{ color: returnColor(v, ratePct) }}>{percent(v)}</span>,
    },
    {
      title: 'Deposited',
      dataIndex: 'deposit',
      align: 'right',
      render: (v) => (v ? <span style={{ color: '#389e0d' }}>+{money(v)}</span> : '—'),
    },
    {
      title: 'Withdrawn',
      dataIndex: 'withdrawal',
      align: 'right',
      render: (v) => (v ? <span style={{ color: '#cf1322' }}>−{money(v)}</span> : '—'),
    },
    {
      title: 'Goal',
      dataIndex: 'closing',
      align: 'right',
      render: (v) => <strong>{money(v)}</strong>,
    },
    {
      title: 'Actual value',
      dataIndex: 'actual',
      align: 'right',
      render: (v) =>
        v == null ? (
          '—'
        ) : (
          <Tooltip title={`Cash ${money(v.cash)} + shares ${money(v.shares)}`}>
            <strong style={{ color: '#0958d9' }}>{money(v.total)}</strong>
          </Tooltip>
        ),
    },
    {
      title: 'Still to recover',
      dataIndex: 'toRecover',
      align: 'right',
      render: (v) => {
        if (v == null) return '—';
        return v > 0 ? (
          <span style={{ color: '#cf1322' }}>{money(v)}</span>
        ) : (
          <span style={{ color: '#389e0d' }}>Ahead by {money(-v)}</span>
        );
      },
    },
    {
      title: '',
      key: 'actions',
      width: 140,
      render: (_, r) => (
        <Space size={0}>
          <Button size="small" type="link" disabled={!r.parts} onClick={() => setBreakupRow(r)}>
            Break up
          </Button>
          <Button size="small" type="link" onClick={() => openEdit(r)}>
            Edit
          </Button>
        </Space>
      ),
    },
  ];

  if (!deployed) {
    return (
      <Alert
        type="warning"
        showIcon
        message="Capital tracker not deployed yet"
        description='Run "npm run sandbox:once" to create the CapitalConfig and CapitalMonth tables, then reload.'
      />
    );
  }

  return (
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <Typography.Title level={4} style={{ margin: 0 }}>
            Capital Tracker
          </Typography.Title>
          <Typography.Text type="secondary">
            Your goal is the starting capital growing by {ratePct || 2}% each month, plus
            deposits and minus withdrawals from the Funds page. Actual value is your cash
            plus the shares you hold.
          </Typography.Text>
        </div>
        <Button onClick={() => setSetupOpen(true)}>
          {config ? 'Edit settings' : 'Set up'}
        </Button>
      </div>

      {!config ? (
        <Alert
          type="info"
          showIcon
          message="Set up your capital tracker"
          description="Enter your starting capital, the monthly rate (e.g. 2%), and the month you started. Each month afterwards is tracked automatically, pulling deposits/withdrawals from your Funds ledger."
          action={
            <Button type="primary" onClick={() => setSetupOpen(true)}>
              Set up
            </Button>
          }
        />
      ) : (
        <>
          <Card size="small">
            <Row gutter={[16, 16]}>
              <Col xs={12} md={8} lg={4}>
                <Statistic title="Goal" value={money(goal)} />
              </Col>
              <Col xs={12} md={8} lg={4}>
                <Statistic
                  title="Actual value"
                  value={money(latest?.actual?.total)}
                  valueStyle={{ color: '#0958d9' }}
                />
              </Col>
              <Col xs={12} md={8} lg={4}>
                <Statistic
                  title={latest?.toRecover < 0 ? 'Ahead of goal' : 'Still to recover'}
                  value={money(latest?.toRecover == null ? null : Math.abs(latest.toRecover))}
                  valueStyle={{ color: latest?.toRecover < 0 ? '#389e0d' : '#cf1322' }}
                />
              </Col>
              <Col xs={12} md={8} lg={4}>
                <Statistic
                  title="Deposited"
                  value={money(totalDeposited)}
                  valueStyle={{ color: '#389e0d' }}
                />
              </Col>
              <Col xs={12} md={8} lg={4}>
                <Statistic
                  title="Withdrawn"
                  value={money(totalWithdrawn)}
                  valueStyle={{ color: '#cf1322' }}
                />
              </Col>
              <Col xs={12} md={8} lg={4}>
                <Statistic
                  title="Trading P&L (net)"
                  value={money(totalTradePnl)}
                  valueStyle={{ color: totalTradePnl >= 0 ? '#389e0d' : '#cf1322' }}
                />
              </Col>
              <Col xs={12} md={8} lg={4}>
                <Statistic
                  title="Avg monthly return"
                  value={percent(avgReturn)}
                  valueStyle={{ color: returnColor(avgReturn, ratePct) }}
                />
              </Col>
            </Row>
          </Card>

          {history?.unsettledShorts.map((s) => (
            <Alert
              key={`${s.companyId}${s.date}`}
              type="warning"
              showIcon
              message={`${s.qty.toLocaleString('en-IN')} shares sold on ${s.date} were not in your holdings. Enter the auction settlement in Funds as a broker item, or Trading P&L is too high.`}
            />
          ))}
          {mismatched > 0 && (
            <Alert
              type="warning"
              showIcon
              message={`Your trades don't add up to your FIFO holdings for ${mismatched} ${mismatched === 1 ? 'company' : 'companies'}, so Actual value and Trading P&L may be off.`}
            />
          )}
          {oldPriceMonths.length > 0 && (
            <Alert
              type="info"
              showIcon
              message={`Some shares have no price near the end of ${oldPriceMonths
                .map(monthLabel)
                .join(', ')}, so an older price was used in Actual value. Importing the BSE and NSE prices for those days corrects it.`}
            />
          )}
          {missingPrices > 0 && (
            <Alert
              type="warning"
              showIcon
              message="Some shares have no price for a month end, so that month's Actual value is too low."
            />
          )}

          <Table
            rowKey="key"
            size="small"
            loading={loading}
            columns={columns}
            dataSource={rows}
            pagination={{ pageSize: 24, hideOnSinglePage: true }}
            locale={{ emptyText: 'No months to show yet.' }}
          />

          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            Goal = Goal at start × (1 + {ratePct}%) + Deposited − Withdrawn. Trading P&L is
            what completed trades made at the prices you really paid, oldest shares sold
            first, after charges and broker items; selling below cost is a loss, and buying
            back is not a profit. It doesn&apos;t change the goal. Shares you still hold count
            only in Actual value, at month-end prices.
          </Typography.Text>
        </>
      )}

      {breakupRow && (
        <PnlBreakupDialog
          title={monthLabel(breakupRow.month)}
          parts={breakupRow.parts}
          override={breakupRow.overridden ? breakupRow.tradePnl : null}
          onClose={() => setBreakupRow(null)}
        />
      )}

      {/* Setup / settings */}
      <Modal
        title={config ? 'Capital settings' : 'Set up capital tracker'}
        open={setupOpen}
        onCancel={() => setSetupOpen(false)}
        onOk={saveConfig}
        okText="Save"
        okButtonProps={{ loading: savingCfg }}
        destroyOnClose
      >
        <Space direction="vertical" style={{ width: '100%' }} size="middle">
          <div>
            <Typography.Text>Starting capital</Typography.Text>
            <InputNumber
              style={{ width: '100%' }}
              min={0}
              step={1000}
              value={fCapital}
              onChange={setFCapital}
              addonBefore="₹"
            />
          </div>
          <div>
            <Typography.Text>Monthly rate</Typography.Text>
            <InputNumber
              style={{ width: '100%' }}
              min={0}
              max={100}
              step={0.25}
              value={fRate}
              onChange={setFRate}
              addonAfter="% / month"
            />
          </div>
          <div>
            <Typography.Text>Start month</Typography.Text>
            <Input
              style={{ width: '100%' }}
              placeholder="YYYY-MM"
              value={fStart}
              onChange={(e) => setFStart(e.target.value)}
            />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              Format: YYYY-MM, e.g. {thisMonth()}
            </Typography.Text>
          </div>
        </Space>
      </Modal>

      {/* Per-month edit — trading P&L override + note */}
      <Modal
        title={editRow ? `${monthLabel(editRow.month)}` : ''}
        open={!!editRow}
        onCancel={() => setEditRow(null)}
        onOk={saveRow}
        okText="Save"
        okButtonProps={{ loading: savingRow }}
        destroyOnClose
      >
        {editRow && (
          <Space direction="vertical" style={{ width: '100%' }} size="middle">
            <Typography.Text type="secondary">
              Goal at start {money(editRow.opening)} · interest {money(editRow.interest)} ·
              deposited {money(editRow.deposit)} · withdrawn {money(editRow.withdrawal)}.
              Deposits and withdrawals are managed on the Funds page.
            </Typography.Text>
            <div>
              <Typography.Text>Trading P&L override (optional)</Typography.Text>
              <InputNumber
                style={{ width: '100%' }}
                value={eOverride}
                onChange={setEOverride}
                addonBefore="₹"
                placeholder={
                  partsByMonth[editRow.month] != null
                    ? `Auto: ${money(partsByMonth[editRow.month].pnl)}`
                    : 'No trades recorded'
                }
              />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                Leave blank to use the figure from your daily trades.
              </Typography.Text>
            </div>
            <div>
              <Typography.Text>Note</Typography.Text>
              <Input value={eNote} onChange={(e) => setENote(e.target.value)} />
            </div>
          </Space>
        )}
      </Modal>
    </Space>
  );
}
