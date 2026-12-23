import { useEffect, useMemo, useState } from 'react';
import { generateClient } from 'aws-amplify/data';
import Papa from 'papaparse';
import {
  Typography,
  Button,
  Space,
  Upload,
  Alert,
  Progress,
  Statistic,
  Card,
  Table,
  Tag,
  Segmented,
  message,
} from 'antd';
import { parseBhavRows, mergeBhav } from './bhavcopy';

const client = generateClient();

async function listAll(model) {
  let all = [];
  let nextToken = null;
  do {
    const { data, nextToken: nt, errors } =
      await model.list({ limit: 1000, nextToken });
    if (errors) throw new Error(errors.map((e) => e.message).join(', '));
    all = all.concat(data);
    nextToken = nt;
  } while (nextToken);
  return all;
}

// run async fn over items with limited concurrency
async function inBatches(items, size, fn, onTick) {
  let done = 0;
  for (let i = 0; i < items.length; i += size) {
    const slice = items.slice(i, i + size);
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(slice.map((it) => fn(it)));
    done += slice.length;
    onTick?.(done);
  }
}

export default function DailyPrices() {
  const [companies, setCompanies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [latest, setLatest] = useState(null); // most recent asOfDate seen
  const [uploads, setUploads] = useState([]); // upload history
  const [files, setFiles] = useState({}); // { BSE?, NSE? } parsed bhavcopies, same date
  const [view, setView] = useState('BSE'); // preview: BSE | NSE | missing
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);

  async function load() {
    setLoading(true);
    try {
      if (!client.models.DailyQuote) {
        message.error('DailyQuote model not deployed yet. Run "npm run sandbox:once".');
        return;
      }
      const [co, cur, ups] = await Promise.all([
        listAll(client.models.Company),
        listAll(client.models.CurrentQuote),
        client.models.PriceUpload ? listAll(client.models.PriceUpload) : [],
      ]);
      setCompanies(co);
      const maxDate = cur.reduce(
        (m, q) => (q.asOfDate > m ? q.asOfDate : m),
        ''
      );
      setLatest(maxDate || null);
      setUploads(
        [...ups].sort((a, b) =>
          String(b.createdAt || '').localeCompare(String(a.createdAt || ''))
        )
      );
    } catch (e) {
      message.error(`Failed to load: ${e.message}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const fileDate = files.BSE?.date || files.NSE?.date || null;
  const hasFiles = !!fileDate;
  const { quotes, missing, skipped } = useMemo(() => mergeBhav(files, companies), [files, companies]);
  const fromBse = quotes.filter((r) => r.exchange === 'BSE');
  const fromNse = quotes.filter((r) => r.exchange === 'NSE');

  // Load the selected file(s): one per exchange, all for the same date. A file
  // for the date already loaded is added to it; a different date starts over.
  async function handleFiles(list) {
    try {
      const parsed = await Promise.all(
        list.map(
          (file) =>
            new Promise((resolve, reject) => {
              Papa.parse(file, {
                header: true,
                skipEmptyLines: true,
                complete: ({ data }) => {
                  try {
                    resolve({ ...parseBhavRows(data), fileName: file.name });
                  } catch (e) {
                    reject(new Error(`${file.name}: ${e.message}`));
                  }
                },
                error: (e) => reject(new Error(`${file.name}: ${e.message}`)),
              });
            })
        )
      );
      if (new Set(parsed.map((p) => p.date)).size > 1) {
        throw new Error('the files are for different dates — choose one day at a time');
      }
      if (new Set(parsed.map((p) => p.exchange)).size < parsed.length) {
        throw new Error('choose one BSE file and one NSE file');
      }
      const picked = Object.fromEntries(parsed.map((p) => [p.exchange, p]));
      setFiles((cur) => {
        const curDate = cur.BSE?.date || cur.NSE?.date;
        return curDate === parsed[0].date ? { ...cur, ...picked } : picked;
      });
      setView(picked.BSE ? 'BSE' : 'NSE');
    } catch (e) {
      message.error(`Could not read file: ${e.message}`);
    }
  }

  async function runImport() {
    if (quotes.length === 0) return message.info('No matching companies in file.');
    setImporting(true);
    setProgress(0);

    // existing current quotes → decide create vs update + newer-date rule
    const existingCurrent = {};
    (await listAll(client.models.CurrentQuote)).forEach((q) => {
      existingCurrent[q.companyId] = q.asOfDate;
    });

    let failed = 0;
    let kept = 0; // NSE rows where the day already had a price
    await inBatches(
      quotes,
      25,
      async (r) => {
        // DailyQuote: upsert by (companyId, date)
        const dq = {
          companyId: r.companyId,
          date: r.date,
          open: r.open,
          high: r.high,
          low: r.low,
          close: r.close,
          ltp: r.ltp,
          prevClose: r.prevClose,
          volume: r.volume,
          tradedValue: r.tradedValue,
        };
        let res = await client.models.DailyQuote.create(dq);
        if (res.errors && r.exchange === 'NSE') {
          // NSE only fills gaps: never replace a price already saved for the day
          const { data: existing } = await client.models.DailyQuote.get({
            companyId: r.companyId,
            date: r.date,
          });
          if (existing) {
            kept += 1;
            return;
          }
        } else if (res.errors) {
          res = await client.models.DailyQuote.update(dq);
        }
        if (res.errors) {
          failed += 1;
          return;
        }

        // CurrentQuote: only refresh if this file's date is newer (or equal)
        const prevAsOf = existingCurrent[r.companyId];
        if (prevAsOf && prevAsOf > r.date) return; // stale file, keep newer
        const cq = {
          companyId: r.companyId,
          asOfDate: r.date,
          ltp: r.ltp,
          close: r.close,
          prevClose: r.prevClose,
          volume: r.volume,
        };
        let cres = prevAsOf
          ? await client.models.CurrentQuote.update(cq)
          : await client.models.CurrentQuote.create(cq);
        if (cres.errors) await client.models.CurrentQuote.update(cq);
      },
      (done) => setProgress(Math.round((done / quotes.length) * 100))
    );

    // log this upload
    try {
      await client.models.PriceUpload.create({
        date: fileDate,
        quotes: quotes.length - failed - kept,
        skipped,
      });
    } catch {
      // non-fatal
    }

    setImporting(false);
    setFiles({});
    const keptText = kept ? ` ${kept} already had a price for the day and were kept.` : '';
    if (failed) message.warning(`Imported with ${failed} failures.${keptText}`);
    else message.success(`Imported ${quotes.length - kept} quotes for ${fileDate}.${keptText}`);
    load();
  }

  const previewColumns = [
    { title: 'Company', dataIndex: 'companyName', ellipsis: true },
    { title: 'ISIN', dataIndex: 'isin', width: 140 },
    { title: 'Series', dataIndex: 'series', width: 80 },
    { title: 'Close', dataIndex: 'close', align: 'right' },
    { title: 'LTP', dataIndex: 'ltp', align: 'right' },
    { title: 'Prev close', dataIndex: 'prevClose', align: 'right' },
    {
      title: 'Volume',
      dataIndex: 'volume',
      align: 'right',
      render: (v) => v?.toLocaleString('en-IN'),
    },
  ];

  return (
    <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <div>
        <Typography.Title level={4} style={{ margin: 0 }}>
          Daily Prices
        </Typography.Title>
        <Typography.Text type="secondary">
          Upload the day&apos;s BSE and NSE bhavcopies together. BSE prices are used
          first; NSE fills the companies BSE has no price for.
        </Typography.Text>
      </div>

      <Card size="small">
        <Space size="large" wrap>
          <Statistic title="Companies" value={companies.length} loading={loading} />
          <Statistic title="Latest priced day" value={latest || '—'} />
        </Space>
      </Card>

      <div style={{ display: 'flex', gap: 8 }}>
        <Upload
          accept=".csv,.CSV"
          multiple
          showUploadList={false}
          disabled={loading || importing}
          // antd calls this once per file; handle the whole selection on the first
          beforeUpload={(f, list) => {
            if (f === list[0]) handleFiles(list);
            return false;
          }}
        >
          <Button disabled={loading || importing}>
            {hasFiles ? 'Add or change files' : 'Choose bhavcopy CSVs (BSE + NSE)'}
          </Button>
        </Upload>
        <Button
          type="primary"
          loading={importing}
          disabled={quotes.length === 0}
          onClick={runImport}
        >
          Import {quotes.length || ''}
        </Button>
      </div>

      {hasFiles && (
        <Alert
          type={files.BSE && files.NSE ? 'info' : 'warning'}
          showIcon
          message={`${fileDate} · ${fromBse.length} from BSE · ${fromNse.length} from NSE · ${missing.length} companies with no price`}
          description={
            <>
              <Space size={4} wrap>
                {['BSE', 'NSE'].map((x) => (
                  <Tag key={x} color={files[x] ? 'green' : 'default'}>
                    {x}: {files[x]?.fileName || 'not loaded'}
                  </Tag>
                ))}
              </Space>
              <div style={{ marginTop: 4 }}>
                {!files.NSE && 'Without the NSE file, companies listed only on NSE get no price. '}
                {!files.BSE && 'Without the BSE file, NSE prices are saved only where the day has no price yet. '}
                {skipped.toLocaleString('en-IN')} file rows skipped (ISIN not in the company master).
              </div>
            </>
          }
        />
      )}
      {importing && <Progress percent={progress} />}

      {hasFiles && (
        <>
          <Segmented
            value={view}
            onChange={setView}
            options={[
              { value: 'BSE', label: `From BSE (${fromBse.length})` },
              { value: 'NSE', label: `From NSE (${fromNse.length})` },
              { value: 'missing', label: `No price (${missing.length})` },
            ]}
          />
          <Table
            key={view}
            rowKey={view === 'missing' ? 'id' : 'companyId'}
            size="small"
            columns={
              view === 'missing'
                ? [
                    { title: 'Company', dataIndex: 'name', ellipsis: true },
                    { title: 'ISIN', dataIndex: 'ISIN', width: 160 },
                  ]
                : previewColumns
            }
            dataSource={view === 'missing' ? missing : view === 'NSE' ? fromNse : fromBse}
            pagination={{ defaultPageSize: 10, showSizeChanger: true }}
            scroll={{ y: 320 }}
          />
        </>
      )}

      <Typography.Title level={5} style={{ marginBottom: 0 }}>
        Upload history
      </Typography.Title>
      <Table
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={uploads}
        pagination={{ pageSize: 15, hideOnSinglePage: true }}
        columns={[
          { title: 'Price date', dataIndex: 'date', width: 140 },
          {
            title: 'Quotes',
            dataIndex: 'quotes',
            align: 'right',
            render: (v) => v?.toLocaleString('en-IN'),
          },
          { title: 'Skipped', dataIndex: 'skipped', align: 'right' },
          {
            title: 'Uploaded at',
            dataIndex: 'createdAt',
            render: (v) => (v ? new Date(v).toLocaleString('en-IN') : '—'),
          },
        ]}
        locale={{ emptyText: 'No uploads yet.' }}
      />
    </Space>
  );
}
