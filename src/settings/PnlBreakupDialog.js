import { useEffect, useMemo, useState } from 'react';
import { generateClient } from 'aws-amplify/data';
import { Alert, Modal, Space, Table, Typography } from 'antd';

const client = generateClient();

const money = (v) =>
  v == null ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const signed = (v) =>
  !v ? '—' : <span style={{ color: v > 0 ? '#389e0d' : '#cf1322' }}>{money(v)}</span>;
const qty = (v) => v.toLocaleString('en-IN');

const PARTS = [
  ['profit', 'Shares sold at a profit'],
  ['loss', 'Shares sold at a loss'],
  ['intraday', 'Intraday trades'],
  ['charges', 'Brokerage, taxes and charges'],
  ['broker', 'Broker items (auctions, AMC and so on)'],
];

/**
 * How one month's Trading P&L in the Capital Tracker is made up.
 * `parts` is that month in accountHistory().byMonth.
 */
export default function PnlBreakupDialog({ title, parts, override, onClose }) {
  const [names, setNames] = useState({}); // companyId -> name

  // one row per company, biggest loss first
  const companies = useMemo(() => {
    const m = {};
    (parts?.trades || []).forEach((t) => {
      const c = (m[t.companyId] = m[t.companyId] || {
        companyId: t.companyId, symbol: t.symbol, delivery: 0, intraday: 0, net: 0, trades: [],
      });
      c[t.intraday ? 'intraday' : 'delivery'] += t.pnl;
      c.net += t.pnl;
      c.trades.push(t);
    });
    return Object.values(m).sort((a, b) => a.net - b.net);
  }, [parts]);

  useEffect(() => {
    let stale = false;
    Promise.all(
      companies.map((c) =>
        client.models.Company.get({ id: c.companyId })
          .then(({ data }) => [c.companyId, data?.name])
          .catch(() => [c.companyId, null]) // the symbol is shown instead
      )
    ).then((list) => !stale && setNames(Object.fromEntries(list)));
    return () => {
      stale = true;
    };
  }, [companies]);

  if (!parts) return null;
  const total = (label, v, columns) => (
    <Table.Summary.Row style={{ fontWeight: 600 }}>
      <Table.Summary.Cell index={0} colSpan={columns - 1}>{label}</Table.Summary.Cell>
      <Table.Summary.Cell index={1} align="right">{signed(v) === '—' ? money(0) : signed(v)}</Table.Summary.Cell>
    </Table.Summary.Row>
  );

  return (
    <Modal title={`Trading P&L — ${title}`} open onCancel={onClose} footer={null} width={860}>
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        {override != null && (
          <Alert
            type="info"
            showIcon
            message={`You entered ${money(override)} for this month, so the Capital Tracker shows that. This is the calculated figure.`}
          />
        )}
        <Table
          rowKey="key"
          size="small"
          pagination={false}
          dataSource={PARTS.map(([key, label]) => ({ key, label, amount: parts[key] }))}
          columns={[
            { title: 'Total', dataIndex: 'label' },
            { title: 'Amount', dataIndex: 'amount', align: 'right', render: signed },
          ]}
          summary={() => total('Trading P&L', parts.pnl, 2)}
        />

        <div>
          <Typography.Text strong>By company, before charges</Typography.Text>
          <Table
            rowKey="companyId"
            size="small"
            style={{ marginTop: 6 }}
            dataSource={companies}
            pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
            locale={{ emptyText: 'No completed trades this month.' }}
            columns={[
              { title: 'Company', key: 'name', render: (_, c) => names[c.companyId] || c.symbol },
              { title: 'Delivery', dataIndex: 'delivery', align: 'right', render: signed },
              { title: 'Intraday', dataIndex: 'intraday', align: 'right', render: signed },
              { title: 'Net', dataIndex: 'net', align: 'right', render: signed, sorter: (a, b) => a.net - b.net },
            ]}
            expandable={{
              expandedRowRender: (c) => (
                <Table
                  rowKey="id"
                  size="small"
                  pagination={false}
                  dataSource={c.trades}
                  columns={[
                    { title: 'Date', dataIndex: 'date' },
                    { title: 'Type', key: 'type', render: (_, t) => (t.intraday ? 'Intraday' : 'Delivery') },
                    { title: 'Qty', dataIndex: 'qty', align: 'right', render: qty },
                    { title: 'Avg cost', dataIndex: 'cost', align: 'right', render: money },
                    { title: 'Sold at', dataIndex: 'price', align: 'right', render: money },
                    { title: 'P&L', dataIndex: 'pnl', align: 'right', render: signed },
                  ]}
                />
              ),
            }}
            summary={() => total('Total', parts.profit + parts.loss + parts.intraday, 5)}
          />
        </div>

        {parts.brokerItems.length > 0 && (
          <div>
            <Typography.Text strong>Broker items</Typography.Text>
            <Table
              rowKey="id"
              size="small"
              style={{ marginTop: 6 }}
              pagination={false}
              dataSource={parts.brokerItems}
              columns={[
                { title: 'Date', dataIndex: 'date', width: 110 },
                { title: 'Item', dataIndex: 'label' },
                { title: 'Amount', dataIndex: 'amount', align: 'right', render: signed },
              ]}
              summary={() => total('Total', parts.broker, 3)}
            />
          </div>
        )}

        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          The oldest shares are sold first, at the price you really paid. Charges are recorded per
          day, so they can&apos;t be split by company.
        </Typography.Text>
      </Space>
    </Modal>
  );
}
