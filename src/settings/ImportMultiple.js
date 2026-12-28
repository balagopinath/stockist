import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  DatePicker,
  Descriptions,
  Modal,
  Popconfirm,
  Progress,
  Segmented,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { groupBhavFiles } from './bhavcopy';

const pathOf = (file) => file.webkitRelativePath || file.name;
const duration = (ms) => {
  const minutes = Math.max(1, Math.round(ms / 60000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const count = (v) => (v ?? 0).toLocaleString('en-IN');
const dayCount = (n) => `${count(n)} ${n === 1 ? 'day' : 'days'}`;

// What one day's import would save; nothing is saved until Import is clicked.
function ConfirmDay({ day, prepared, uploaded, columns, onCancel, onConfirm }) {
  const { quotes, missing, skipped, fileRows, isinChanged } = prepared;
  const byExchange = {
    BSE: quotes.filter((q) => q.exchange === 'BSE'),
    NSE: quotes.filter((q) => q.exchange === 'NSE'),
  };
  const [view, setView] = useState(byExchange.BSE.length ? 'BSE' : 'NSE');

  const fileInfo = (exchange) =>
    day[exchange] ? (
      <>
        <div style={{ wordBreak: 'break-all' }}>{pathOf(day[exchange])}</div>
        <Typography.Text type="secondary">
          {count(fileRows[exchange])} rows in the file · {count(byExchange[exchange].length)} prices to import
        </Typography.Text>
      </>
    ) : (
      <Typography.Text type="secondary">No file</Typography.Text>
    );

  return (
    <Modal
      title={`Import prices for ${day.date}?`}
      open
      width={960}
      maskClosable={false}
      onCancel={onCancel}
      onOk={onConfirm}
      okText={`Import ${count(quotes.length)} prices`}
    >
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        {uploaded && (
          <Alert
            type="warning"
            showIcon
            message={`${day.date} was imported before (${count(uploaded.quotes)} prices)`}
            description="Importing again replaces the prices taken from BSE. Prices taken from NSE are only added where the day has none."
          />
        )}
        {!(day.BSE && day.NSE) && (
          <Alert
            type="warning"
            showIcon
            message={`No ${day.BSE ? 'NSE' : 'BSE'} file for this day, so volume is ${day.BSE ? 'BSE' : 'NSE'} only.`}
          />
        )}
        {isinChanged > 0 && (
          <Alert
            type="warning"
            showIcon
            message={`${count(isinChanged)} companies have a new ISIN in these files and are left out`}
            description="To include them, load this day's files on the Daily Prices page and update the ISINs there first."
          />
        )}
        <Descriptions size="small" bordered column={1} styles={{ label: { width: 190 } }}>
          <Descriptions.Item label="Date">{day.date}</Descriptions.Item>
          <Descriptions.Item label="BSE file">{fileInfo('BSE')}</Descriptions.Item>
          <Descriptions.Item label="NSE file">{fileInfo('NSE')}</Descriptions.Item>
          <Descriptions.Item label="Prices to import">
            <strong>{count(quotes.length)}</strong> (one per company; NSE only where BSE has none)
          </Descriptions.Item>
          <Descriptions.Item label="Companies with no price">{count(missing.length)}</Descriptions.Item>
          <Descriptions.Item label="File rows not matched">
            {count(skipped)} (not in your company list)
          </Descriptions.Item>
        </Descriptions>
        <Segmented
          value={view}
          onChange={setView}
          options={['BSE', 'NSE'].map((x) => ({ value: x, label: `From ${x} (${count(byExchange[x].length)})` }))}
        />
        <Table
          key={view}
          rowKey="companyId"
          size="small"
          dataSource={byExchange[view]}
          columns={columns}
          pagination={{ defaultPageSize: 10, showSizeChanger: false }}
          scroll={{ x: 800, y: 260 }}
        />
      </Space>
    </Modal>
  );
}

// Outcome of one day, for its Status cell
function resultOf(r, prepared) {
  const parts = [`${count(r.imported)} prices saved`];
  if (r.kept) parts.push(`${count(r.kept)} kept`);
  if (r.failed) parts.push(`${count(r.failed)} failed`);
  if (prepared.isinChanged) parts.push(`${count(prepared.isinChanged)} left out (new ISIN)`);
  return { text: parts.join(' · '), error: r.failed > 0, saved: r.failed === 0 };
}

/**
 * Pick a folder of bhavcopies and import them one day at a time.
 * A day is { date, BSE?, NSE? } (File objects). onPrepare(day) reads its files
 * and resolves to what would be saved, shown for confirmation; then
 * onImport(date, prepared) runs the standard Daily Prices save and resolves to
 * { imported, kept, failed }. `columns` are the price preview's columns.
 *
 * "Import all" does the same for every day not imported yet, newest first,
 * without asking per day. Pausing lets the current day finish; as finished days
 * are skipped, starting again (even after a reload) carries on from there.
 */
export default function ImportMultiple({
  open, onClose, uploads, ready, importing, progress, columns, onPrepare, onImport, onFinished,
}) {
  const inputRef = useRef(null);
  const [files, setFiles] = useState(null); // File[] of the chosen folder
  const [results, setResults] = useState({}); // date → { text, error }
  const [reading, setReading] = useState(null); // date whose files are being read
  const [confirming, setConfirming] = useState(null); // { day, prepared }
  const [current, setCurrent] = useState(null); // date being imported
  const [range, setRange] = useState(null); // [from, to] dates to show and import
  const [run, setRun] = useState(null); // "Import all": { total, done, startedAt, pausing }
  const [runNote, setRunNote] = useState(null); // how the last run ended
  const pauseRef = useRef(false);
  const running = !!run;

  // Leaving the page stops a run after the current day.
  useEffect(() => {
    pauseRef.current = false;
    return () => {
      pauseRef.current = true;
    };
  }, []);

  // Ask before the tab is closed or reloaded in the middle of a run.
  useEffect(() => {
    if (!running) return undefined;
    const warn = (e) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [running]);

  const allDays = useMemo(() => groupBhavFiles(files || []), [files]);
  const days = useMemo(
    () => (range ? allDays.filter((d) => d.date >= range[0] && d.date <= range[1]) : allDays),
    [allDays, range]
  );
  // newest upload per date (uploads come newest first)
  const uploadByDate = useMemo(() => {
    const m = {};
    uploads.forEach((u) => {
      if (!m[u.date]) m[u.date] = u;
    });
    return m;
  }, [uploads]);

  const setResult = (date, result) => setResults((cur) => ({ ...cur, [date]: result }));

  async function prepare(day) {
    setReading(day.date);
    try {
      setConfirming({ day, prepared: await onPrepare(day) });
    } catch (e) {
      setResult(day.date, { text: e.message, error: true });
    } finally {
      setReading(null);
    }
  }

  async function importDay({ day, prepared }) {
    setConfirming(null);
    setCurrent(day.date);
    let result;
    try {
      const r = await onImport(day.date, prepared);
      result = resultOf(r, prepared);
    } catch (e) {
      result = { text: e.message, error: true };
    }
    setResult(day.date, result);
    setCurrent(null);
  }

  const pending = days.filter((d) => !uploadByDate[d.date] && !results[d.date]?.saved);

  async function importAll() {
    const list = pending;
    const startedAt = Date.now();
    pauseRef.current = false;
    setRunNote(null);
    setRun({ total: list.length, done: 0, startedAt });
    let saved = 0;
    let unreadable = 0;
    let stopError = null;
    for (const day of list) {
      if (pauseRef.current) break;
      setCurrent(day.date);
      /* eslint-disable no-await-in-loop */
      let prepared = null;
      try {
        prepared = await onPrepare(day);
      } catch (e) {
        // a bad file: note it on its row and carry on
        unreadable += 1;
        setResult(day.date, { text: e.message, error: true });
      }
      if (prepared) {
        try {
          const r = await onImport(day.date, prepared, { first: saved === 0, part: true });
          if (r.failed) throw new Error(`${r.failed} prices could not be saved`);
          saved += 1;
          setResult(day.date, resultOf(r, prepared));
        } catch (e) {
          // saving fails: the next days would too
          stopError = `${day.date}: ${e.message}`;
          setResult(day.date, { text: e.message, error: true });
          break;
        }
      }
      /* eslint-enable no-await-in-loop */
      setRun((cur) => cur && { ...cur, done: cur.done + 1 });
    }
    setCurrent(null);
    setRun(null);
    const left = list.length - saved - unreadable;
    const bad = unreadable ? ` ${dayCount(unreadable)} could not be read; see their status.` : '';
    if (stopError) {
      setRunNote({
        type: 'error',
        text: `Stopped at ${stopError}. Imported before that: ${dayCount(saved)}. Click Import all to try again from there.`,
      });
    } else if (left > 0) {
      setRunNote({ type: 'info', text: `Paused. ${dayCount(saved)} imported, ${count(left)} left.${bad}` });
    } else {
      setRunNote({ type: unreadable ? 'warning' : 'success', text: `Finished. ${dayCount(saved)} imported.${bad}` });
    }
    if (saved) onFinished();
  }

  const fileCell = (file) =>
    file ? (
      <Typography.Text style={{ wordBreak: 'break-all' }}>{pathOf(file)}</Typography.Text>
    ) : (
      <Typography.Text type="secondary">No file</Typography.Text>
    );

  return (
    <Modal
      title="Import multiple bhavcopies"
      open={open}
      onCancel={() => !running && onClose()}
      closable={!running}
      footer={null}
      width={1100}
      maskClosable={false}
    >
      <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
        <Space wrap>
          <input
            ref={inputRef}
            type="file"
            webkitdirectory=""
            multiple
            style={{ display: 'none' }}
            data-testid="bhav-folder"
            onChange={(e) => {
              setFiles([...e.target.files]);
              setResults({});
              setRunNote(null);
              e.target.value = ''; // so the same folder can be chosen again
            }}
          />
          <Button type={files ? 'default' : 'primary'} disabled={importing || running} onClick={() => inputRef.current.click()}>
            {files ? 'Choose again' : 'Choose folder'}
          </Button>
          <Typography.Text type="secondary">
            {files
              ? `${dayCount(days.length)} found`
              : 'Choose the folder that has the BSE and NSE folders. The files are only read by this page.'}
          </Typography.Text>
        </Space>
        {files && allDays.length === 0 && (
          <Alert
            type="warning"
            showIcon
            message="No bhavcopies found"
            description="Expected files such as BSE/20260601.csv and NSE/20260601.csv, or the exchanges' own file names."
          />
        )}
        {allDays.length > 0 && (
          <Space wrap>
            <DatePicker.RangePicker
              disabled={running}
              placeholder={['From date', 'To date']}
              onChange={(_, text) => setRange(text[0] && text[1] ? text : null)}
            />
            <Popconfirm
              title={`Import ${dayCount(pending.length)}?`}
              description={
                pending.length > 0 &&
                `${pending[pending.length - 1].date} to ${pending[0].date}, newest first, into your live data. Days already imported are skipped. You can pause at any time.`
              }
              okText="Start"
              styles={{ body: { maxWidth: 360 } }}
              onConfirm={() => {
                importAll(); // not returned: the question would stay open until the run ends
              }}
            >
              <Button type="primary" disabled={!ready || importing || running || !!reading || pending.length === 0}>
                Import all ({count(pending.length)} not imported)
              </Button>
            </Popconfirm>
            {running && (
              <Button
                loading={run.pausing}
                onClick={() => {
                  pauseRef.current = true;
                  setRun((cur) => cur && { ...cur, pausing: true });
                }}
              >
                {run.pausing ? 'Pausing after this day' : 'Pause'}
              </Button>
            )}
          </Space>
        )}
        {running && (
          <div>
            <Progress percent={Math.floor(((run.done + progress / 100) / run.total) * 100)} />
            <Typography.Text type="secondary">
              {count(run.done)} of {dayCount(run.total)} done
              {current && ` · importing ${current}`}
              {run.done > 0 && ` · about ${duration(((Date.now() - run.startedAt) / run.done) * (run.total - run.done))} left`}
              {' · keep this tab open and the computer awake'}
            </Typography.Text>
          </div>
        )}
        {runNote && <Alert type={runNote.type} showIcon message={runNote.text} />}
        {allDays.length > 0 && (
          <Table
            rowKey="date"
            size="small"
            dataSource={days}
            pagination={{ defaultPageSize: 10, showSizeChanger: true }}
            scroll={{ x: 900 }}
            columns={[
              { title: 'Date', dataIndex: 'date', width: 110 },
              { title: 'BSE file', dataIndex: 'BSE', render: fileCell },
              { title: 'NSE file', dataIndex: 'NSE', render: fileCell },
              {
                title: 'Status',
                key: 'status',
                width: 230,
                render: (_, d) => {
                  if (current === d.date) return <Progress percent={progress} size="small" />;
                  const r = results[d.date];
                  if (r) return <Typography.Text type={r.error ? 'danger' : 'success'}>{r.text}</Typography.Text>;
                  const u = uploadByDate[d.date];
                  return u ? (
                    <Tag color="green">Imported before ({count(u.quotes)} prices)</Tag>
                  ) : (
                    <Tag>Not imported</Tag>
                  );
                },
              },
              {
                title: '',
                key: 'action',
                width: 90,
                render: (_, d) => (
                  <Button
                    size="small"
                    type="primary"
                    loading={current === d.date || reading === d.date}
                    disabled={!ready || importing || running || !!reading}
                    onClick={() => prepare(d)}
                  >
                    Import
                  </Button>
                ),
              },
            ]}
          />
        )}
      </Space>
      {confirming && (
        <ConfirmDay
          day={confirming.day}
          prepared={confirming.prepared}
          uploaded={uploadByDate[confirming.day.date]}
          columns={columns}
          onCancel={() => setConfirming(null)}
          onConfirm={() => importDay(confirming)}
        />
      )}
    </Modal>
  );
}
