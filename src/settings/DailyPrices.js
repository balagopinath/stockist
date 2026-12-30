import { useEffect, useMemo, useRef, useState } from 'react';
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
  Popconfirm,
  message,
} from 'antd';
import { parseBhavRows, mergeBhav, findIsinChanges } from './bhavcopy';
import ImportMultiple from './ImportMultiple';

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

// run async fn over items, `size` at a time; stops at the first error thrown
async function inBatches(items, size, fn, onTick) {
  let next = 0;
  let done = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < items.length) {
      const item = items[next];
      next += 1;
      try {
        // eslint-disable-next-line no-await-in-loop
        await fn(item);
      } catch (e) {
        stopped = true;
        throw e;
      }
      done += 1;
      onTick?.(done);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

// Try again after a short wait, for a dropped connection or a busy server.
async function withRetry(fn, tries = 4) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await fn();
    } catch (e) {
      if (attempt >= tries) throw e;
      // eslint-disable-next-line no-await-in-loop, no-loop-func
      await new Promise((r) => { setTimeout(r, 500 * 2 ** (attempt - 1)); });
    }
  }
}

// Amplify returns errors instead of throwing them
const check = ({ errors, data }) => {
  if (errors) throw new Error(errors.map((e) => e.message).join(', '));
  return data;
};

// This many prices failing means the connection or server is down, not the data.
const MAX_FAILED = 20;

// Read one bhavcopy → { exchange, date, rows, fileName }
const readBhavcopy = (file) =>
  new Promise((resolve, reject) => {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: ({ data }) => {
        try {
          resolve({ ...parseBhavRows(data, file.name), fileName: file.name });
        } catch (e) {
          reject(new Error(`${file.name}: ${e.message}`));
        }
      },
      error: (e) => reject(new Error(`${file.name}: ${e.message}`)),
    });
  });

export default function DailyPrices() {
  const [companies, setCompanies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [latest, setLatest] = useState(null); // most recent asOfDate seen
  const [uploads, setUploads] = useState([]); // upload history
  const [files, setFiles] = useState({}); // { BSE?, NSE? } parsed bhavcopies, same date
  const [view, setView] = useState('BSE'); // preview: BSE | NSE | missing | isin
  const [codes, setCodes] = useState({}); // exchange → script code → companyId
  const [codesLoading, setCodesLoading] = useState(true);
  const [multipleOpen, setMultipleOpen] = useState(false);
  const [updatingIsin, setUpdatingIsin] = useState(false);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const currentDates = useRef(null); // companyId → date of its latest price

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

  // Script codes: for spotting changed ISINs and matching older files — best-effort.
  async function loadCodes() {
    try {
      const [exchanges, scripts] = await Promise.all([
        listAll(client.models.Exchange),
        listAll(client.models.Script),
      ]);
      const nameById = Object.fromEntries(
        exchanges.map((e) => [e.id, String(e.code || '').trim().toUpperCase()])
      );
      const m = { BSE: {}, NSE: {} };
      scripts.forEach((s) => {
        const ex = m[nameById[s.exchangeId]];
        if (ex) ex[String(s.code || '').trim().toUpperCase()] = s.companyId;
      });
      setCodes(m);
    } catch (e) {
      message.warning(`Script codes couldn't be loaded, so changed ISINs can't be detected: ${e.message}`);
    } finally {
      setCodesLoading(false);
    }
  }

  useEffect(() => {
    load();
    loadCodes();
  }, []);

  const fileDate = files.BSE?.date || files.NSE?.date || null;
  const hasFiles = !!fileDate;
  const { quotes, missing, skipped } = useMemo(
    () => mergeBhav(files, companies, codes),
    [files, companies, codes]
  );
  const isinChanges = useMemo(() => findIsinChanges(files, companies, codes), [files, companies, codes]);
  const fromBse = quotes.filter((r) => r.exchange === 'BSE');
  const fromNse = quotes.filter((r) => r.exchange === 'NSE');

  // Load the selected file(s): one per exchange, all for the same date. A file
  // for the date already loaded is added to it; a different date starts over.
  async function handleFiles(list) {
    try {
      const parsed = await Promise.all(list.map(readBhavcopy));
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

  // Save the new ISINs on the company master. The preview then re-matches, so
  // these companies are included in the import.
  async function updateIsins(changes) {
    setUpdatingIsin(true);
    const saved = {};
    const failed = [];
    await inBatches(changes, 5, async (c) => {
      try {
        const { errors } = await client.models.Company.update({ id: c.companyId, ISIN: c.to });
        if (errors) throw new Error(errors.map((e) => e.message).join(', '));
        saved[c.companyId] = c.to;
      } catch (e) {
        failed.push(`${c.companyName}: ${e.message}`);
      }
    });
    setCompanies((cur) => cur.map((c) => (saved[c.id] ? { ...c, ISIN: saved[c.id] } : c)));
    setUpdatingIsin(false);
    if (failed.length) message.error(`${failed.length} ISIN update(s) failed — ${failed[0]}`);
    else message.success(`Updated ${changes.length} ISIN(s).`);
  }

  // Save one day's merged quotes → { imported, kept, failed }. The day is only
  // logged as imported when every price was saved; saving a day again is safe.
  // keepDates: reuse the "latest price" dates read for the previous day.
  async function saveDay(date, quotes, skipped, { keepDates = false } = {}) {
    setProgress(0);

    // existing current quotes → decide create vs update + newer-date rule
    if (!keepDates || !currentDates.current) {
      const current = await withRetry(() => listAll(client.models.CurrentQuote));
      currentDates.current = Object.fromEntries(current.map((q) => [q.companyId, q.asOfDate]));
    }
    const existingCurrent = currentDates.current;

    // DailyQuote: upsert by (companyId, date) → false if an existing price was kept
    async function saveDaily(r) {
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
      const res = await client.models.DailyQuote.create(dq);
      if (!res.errors) return true;
      if (r.exchange === 'NSE') {
        // NSE only fills gaps: never replace a price already saved for the day
        const existing = await client.models.DailyQuote.get({ companyId: r.companyId, date: r.date });
        if (existing.data) return false;
        check(res);
      }
      check(await client.models.DailyQuote.update(dq));
      return true;
    }

    // CurrentQuote: only refresh if this file's date is newer (or equal)
    async function saveCurrent(r) {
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
      const res = prevAsOf
        ? await client.models.CurrentQuote.update(cq)
        : await client.models.CurrentQuote.create(cq);
      if (res.errors) check(await client.models.CurrentQuote.update(cq));
      existingCurrent[r.companyId] = r.date;
    }

    let failed = 0;
    let kept = 0; // NSE rows where the day already had a price
    let shown = 0;
    await inBatches(
      quotes,
      40,
      async (r) => {
        try {
          if (await withRetry(() => saveDaily(r))) await withRetry(() => saveCurrent(r));
          else kept += 1;
        } catch (e) {
          failed += 1;
          if (failed >= MAX_FAILED) throw new Error(`prices can't be saved: ${e.message || 'no connection'}`);
        }
      },
      (done) => {
        const percent = Math.round((done / quotes.length) * 100);
        if (percent !== shown) {
          shown = percent;
          setProgress(percent);
        }
      }
    );

    const imported = quotes.length - failed - kept;
    if (failed === 0) {
      try {
        await withRetry(async () => check(await client.models.PriceUpload.create({ date, quotes: imported, skipped })));
      } catch {
        // non-fatal: the prices are saved, the day just isn't in the history
      }
    }
    return { imported, kept, failed };
  }

  async function runImport() {
    if (quotes.length === 0) return message.info('No matching companies in file.');
    setImporting(true);
    try {
      const { imported, kept, failed } = await saveDay(fileDate, quotes, skipped);
      setFiles({});
      const keptText = kept ? ` ${kept} already had a price for the day and were kept.` : '';
      if (failed) message.warning(`Imported with ${failed} failures — import this day again.${keptText}`);
      else message.success(`Imported ${imported} quotes for ${fileDate}.${keptText}`);
      load();
    } catch (e) {
      message.error(`Import stopped: ${e.message}`);
    } finally {
      setImporting(false);
    }
  }

  // Import Multiple, step 1: read one day's files and work out what would be
  // saved. Saves nothing.
  async function prepareDay(day) {
    const picked = {};
    for (const exchange of ['BSE', 'NSE'].filter((x) => day[x])) {
      // eslint-disable-next-line no-await-in-loop
      const parsed = await readBhavcopy(day[exchange]);
      if (parsed.exchange !== exchange) throw new Error(`${parsed.fileName} is not a ${exchange} file`);
      if (parsed.date !== day.date) throw new Error(`${exchange} file ${parsed.fileName} has prices for ${parsed.date}`);
      picked[exchange] = parsed;
    }
    const merged = mergeBhav(picked, companies, codes);
    if (merged.quotes.length === 0) throw new Error('No matching companies in the files');
    return {
      ...merged,
      fileRows: { BSE: picked.BSE?.rows.length, NSE: picked.NSE?.rows.length },
      isinChanged: findIsinChanges(picked, companies, codes).length,
    };
  }

  // Step 2, once confirmed: the standard save.
  // `part` = one day of an "Import all" run: the page is refreshed at its end.
  async function importDay(date, prepared, { first = true, part = false } = {}) {
    setImporting(true);
    try {
      const result = await saveDay(date, prepared.quotes, prepared.skipped, { keepDates: !first });
      if (!part) load();
      return result;
    } finally {
      setImporting(false);
    }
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

  const isinColumns = [
    { title: 'Company', dataIndex: 'companyName', ellipsis: true },
    { title: 'Code', dataIndex: 'code', width: 150, render: (v, r) => `${r.exchange} ${v}` },
    { title: 'ISIN in master', dataIndex: 'from', width: 140 },
    { title: 'ISIN in file', dataIndex: 'to', width: 140 },
    { title: 'Close', dataIndex: 'close', align: 'right', width: 100 },
    {
      title: '',
      key: 'action',
      width: 90,
      render: (_, r) => (
        <Button type="link" size="small" disabled={importing} onClick={() => updateIsins([r])}>
          Update
        </Button>
      ),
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
          first; NSE fills the companies BSE has no price for. Volume is both
          exchanges added together.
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
          disabled={quotes.length === 0 || updatingIsin}
          onClick={runImport}
        >
          Import {quotes.length || ''}
        </Button>
        <Button disabled={importing} onClick={() => setMultipleOpen(true)}>
          Import Multiple
        </Button>
      </div>

      <ImportMultiple
        open={multipleOpen}
        onClose={() => setMultipleOpen(false)}
        uploads={uploads}
        ready={!loading && !codesLoading}
        importing={importing}
        progress={progress}
        columns={previewColumns}
        onPrepare={prepareDay}
        onImport={importDay}
        onFinished={load}
      />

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
                {!files.NSE && 'Without the NSE file, companies listed only on NSE get no price and volume is BSE only. '}
                {!files.BSE && 'Without the BSE file, NSE prices are saved only where the day has no price yet, and volume is NSE only. '}
                {skipped.toLocaleString('en-IN')} file rows skipped (ISIN not in the company master).
              </div>
            </>
          }
        />
      )}
      {isinChanges.length > 0 && (
        <Alert
          type="warning"
          showIcon
          message={`ISIN changed for ${isinChanges.length} companies`}
          description="They are in the file under a new ISIN, so they get no price until it is updated here. A new ISIN usually means a share split: check total shares and any holdings afterwards."
          action={
            <Space>
              <Button size="small" onClick={() => setView('isin')}>
                Review
              </Button>
              <Popconfirm
                title={`Update the ISIN of ${isinChanges.length} companies?`}
                okText="Update"
                onConfirm={() => updateIsins(isinChanges)}
              >
                <Button size="small" type="primary" loading={updatingIsin} disabled={importing}>
                  Update all
                </Button>
              </Popconfirm>
            </Space>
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
              { value: 'isin', label: `ISIN changed (${isinChanges.length})` },
            ]}
          />
          <Table
            key={view}
            rowKey={view === 'missing' ? 'id' : 'companyId'}
            loading={updatingIsin}
            size="small"
            columns={
              view === 'missing'
                ? [
                    { title: 'Company', dataIndex: 'name', ellipsis: true },
                    { title: 'ISIN', dataIndex: 'ISIN', width: 160 },
                  ]
                : view === 'isin'
                  ? isinColumns
                  : previewColumns
            }
            dataSource={{ BSE: fromBse, NSE: fromNse, missing, isin: isinChanges }[view]}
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
          {
            title: 'Price date',
            dataIndex: 'date',
            width: 140,
            // same date twice: the newer upload stays first (order of `uploads`)
            sorter: (a, b) => String(a.date || '').localeCompare(String(b.date || '')),
            defaultSortOrder: 'descend',
            sortDirections: ['descend', 'ascend', 'descend'], // never unsorted
          },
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
