import { useEffect, useMemo, useState } from 'react';
import { generateClient } from 'aws-amplify/data';
import { Alert, Modal, Space, Table, Tag, Typography } from 'antd';
import { cashOf } from '../tradingCash';

const client = generateClient();

const CHARGE_LABELS = {
  brokerage: 'Brokerage',
  stt: 'STT',
  exchTxn: 'Exchange charges',
  sebi: 'SEBI fee',
  stamp: 'Stamp duty',
  dp: 'DP charges',
  gst: 'GST',
};

// two decimals always, so the column adds up by eye
const money = (v) => {
  const n = Math.round(Number(v) * 100) / 100 || 0;
  return `${n < 0 ? '−' : ''}₹${Math.abs(n).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
};
const price = (v) => (v == null ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 4 })}`);
const color = (v) => (v >= 0 ? '#3f8600' : '#cf1322');

async function listAll(model, filter) {
  let all = [];
  let nextToken = null;
  do {
    // eslint-disable-next-line no-await-in-loop
    const { data, nextToken: nt, errors } = await model.list({ limit: 1000, nextToken, filter });
    if (errors) throw new Error(errors.map((e) => e.message).join(', '));
    all = all.concat(data);
    nextToken = nt;
  } while (nextToken);
  return all;
}

const kindOf = (d) => (d.tradeType === 'INTRADAY' ? 'INTRADAY' : d.side);

/**
 * The sum behind a day's TRADING fund entry, same as the import:
 * sells − buys + intraday P&L − charges.
 * @param books [{ charges, chargesBreakdown, details }]
 */
export function tradingCalc(books) {
  const details = books.flatMap((b) => b.details);
  const group = (kind) => {
    const list = details.filter((d) => kindOf(d) === kind);
    return { count: list.length, amount: list.reduce((s, d) => s + cashOf(d), 0) };
  };
  const sells = group('SELL');
  const buys = group('BUY');
  const intraday = group('INTRADAY');
  const charges = books.reduce((s, b) => s + (b.charges || 0), 0);
  const parts = {};
  books.forEach((b) => {
    let cb = b.chargesBreakdown;
    try {
      if (typeof cb === 'string') cb = JSON.parse(cb);
    } catch {
      cb = null;
    }
    Object.keys(CHARGE_LABELS).forEach((k) => {
      if (cb?.[k]) parts[k] = (parts[k] || 0) + Number(cb[k]);
    });
  });
  return {
    details,
    sells,
    buys,
    intraday,
    charges,
    chargeParts: parts,
    total: sells.amount + buys.amount + intraday.amount - charges,
  };
}

const matches = (calc, entry) => Math.abs(calc.total - entry.amount) < 0.01;

async function loadCalc(entry) {
  const books = await listAll(client.models.TradeBook, { tradeDate: { eq: entry.date } });
  const full = await Promise.all(
    books.map(async (b) => ({
      ...b,
      details: await listAll(client.models.TradeDetail, { tradeBookId: { eq: b.id } }),
    }))
  );
  // An entry doesn't say which import made it. With several imports on one
  // date, it is the one that adds up to the entry; otherwise show them all.
  const own = full.map((b) => tradingCalc([b])).find((c) => matches(c, entry));
  return { books: books.length, calc: own || tradingCalc(full) };
}

/** Shows how a TRADING fund entry's amount was worked out. */
export default function TradingCalcDialog({ entry, onClose }) {
  const [state, setState] = useState({}); // { id, books, calc, error }

  useEffect(() => {
    if (!entry) return undefined;
    let active = true;
    setState({});
    loadCalc(entry)
      .then((r) => active && setState({ id: entry.id, ...r }))
      .catch((e) => active && setState({ id: entry.id, error: e.message }));
    return () => {
      active = false;
    };
  }, [entry]);

  const { books, calc, error } = state;
  const loading = !!entry && state.id !== entry.id;

  const lines = useMemo(() => {
    if (!calc) return [];
    const trades = (n) => `${n} ${n === 1 ? 'trade' : 'trades'}`;
    const chargeLines = Object.entries(calc.chargeParts).map(([k, v]) => ({
      key: k,
      label: CHARGE_LABELS[k],
      amount: -v,
    }));
    return [
      { key: 'sells', label: 'Delivery sells', note: trades(calc.sells.count), amount: calc.sells.amount },
      { key: 'buys', label: 'Delivery buys', note: trades(calc.buys.count), amount: calc.buys.amount },
      { key: 'intraday', label: 'Intraday profit / loss', note: trades(calc.intraday.count), amount: calc.intraday.amount },
      {
        key: 'charges',
        label: 'Taxes and charges',
        amount: -calc.charges,
        ...(chargeLines.length ? { children: chargeLines } : {}),
      },
    ];
  }, [calc]);

  const details = useMemo(() => {
    const order = { SELL: 0, BUY: 1, INTRADAY: 2 };
    return [...(calc?.details || [])].sort(
      (a, b) => order[kindOf(a)] - order[kindOf(b)] || String(a.symbol || '').localeCompare(String(b.symbol || ''))
    );
  }, [calc]);

  const amountCell = (v) => <span style={{ color: color(v) }}>{money(v)}</span>;

  return (
    <Modal
      title={entry ? `Trading amount for ${entry.date}` : ''}
      open={!!entry}
      onCancel={onClose}
      footer={null}
      width={820}
      destroyOnHidden
    >
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        {error && <Alert type="error" showIcon message={`Could not load the trades: ${error}`} />}
        {calc && entry && books === 0 && (
          <Alert
            type="warning"
            showIcon
            message={`No imported trades found for ${entry.date}, so the amount can't be explained.`}
          />
        )}
        {calc && entry && books > 0 && !matches(calc, entry) && (
          <Alert
            type="warning"
            showIcon
            message={`The saved trades add up to ${money(calc.total)}, but this entry is ${money(entry.amount)}.`}
            description="The trades or the entry may have been changed after the import."
          />
        )}
        {!error && books !== 0 && (
          <>
            <Table
              rowKey="key"
              size="small"
              loading={loading}
              dataSource={lines}
              pagination={false}
              showHeader={false}
              columns={[
                {
                  title: 'Item',
                  dataIndex: 'label',
                  render: (v, r) => (
                    <>
                      {v} {r.note && <Typography.Text type="secondary">({r.note})</Typography.Text>}
                    </>
                  ),
                },
                { title: 'Amount', dataIndex: 'amount', align: 'right', width: 200, render: amountCell },
              ]}
              summary={() =>
                calc && entry && (
                  <Table.Summary.Row>
                    <Table.Summary.Cell index={0}>
                      <strong>{matches(calc, entry) ? 'Amount in Funds' : 'Total of saved trades'}</strong>
                    </Table.Summary.Cell>
                    <Table.Summary.Cell index={1} align="right">
                      <strong>{amountCell(calc.total)}</strong>
                    </Table.Summary.Cell>
                  </Table.Summary.Row>
                )
              }
            />
            <Table
              rowKey="id"
              size="small"
              loading={loading}
              dataSource={details}
              pagination={{ defaultPageSize: 10, hideOnSinglePage: true }}
              columns={[
                {
                  title: 'Type',
                  key: 'kind',
                  width: 100,
                  render: (_, d) => {
                    const k = kindOf(d);
                    return <Tag color={{ SELL: 'green', BUY: 'red', INTRADAY: 'blue' }[k]}>{k}</Tag>;
                  },
                },
                {
                  title: 'Stock',
                  dataIndex: 'symbol',
                  render: (v, d) => (
                    <>
                      {v || '—'} <Typography.Text type="secondary">{d.exchange}</Typography.Text>
                    </>
                  ),
                },
                { title: 'Qty', dataIndex: 'quantity', align: 'right', render: (v) => v?.toLocaleString('en-IN') },
                {
                  title: 'Price',
                  key: 'price',
                  align: 'right',
                  render: (_, d) =>
                    d.tradeType === 'INTRADAY' ? `Buy ${price(d.avgBuy)} · Sell ${price(d.avgSell)}` : price(d.price),
                },
                { title: 'Cash effect', key: 'cash', align: 'right', render: (_, d) => amountCell(cashOf(d)) },
              ]}
            />
          </>
        )}
      </Space>
    </Modal>
  );
}
