import { useMemo, useState } from 'react';
import { generateClient } from 'aws-amplify/data';
import Papa from 'papaparse';
import { Modal, Table, Button, Upload, Alert, Tag, Progress, Input, Space, message } from 'antd';

const client = generateClient();

// Industry names in CSVs vary in case, spacing, punctuation and dash style
// ("Telecom -  Equipment", "Road Assets–Toll", "E-Retail/ E-Commerce" vs
// "E-Retail/E-Commerce", "Auto -Dealer" vs "Auto Dealer"). Compare letters and
// digits only ('&' counts as "and").
export const normName = (s) =>
  String(s || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]/g, '');

// Pull a value from a parsed CSV row by header name, case-insensitively.
function pick(row, key) {
  const found = Object.keys(row).find((k) => k.trim().toLowerCase() === key.toLowerCase());
  return found ? String(row[found] ?? '').trim() : '';
}

/**
 * Pure: decide what to do with each CSV row. Only companies with NO industry
 * are updated, and only to a Basic Industry (a node without sub-industries).
 * Columns used: ISIN + basicIndustry (or industry). Everything else ignored.
 * status: update | mapped | noindustry | notfound | notbasic | nocompany | duplicate | error
 */
export function planIndustryMapping(csvRows, companies, industries) {
  const hasChild = new Set(industries.filter((i) => i.parentId).map((i) => i.parentId));
  const leafByName = {};
  const nonLeafNames = new Set();
  industries.forEach((i) => {
    const k = normName(i.name);
    if (hasChild.has(i.id)) nonLeafNames.add(k);
    else if (!leafByName[k]) leafByName[k] = i;
  });
  const companyByIsin = {};
  companies.forEach((c) => (companyByIsin[(c.ISIN || '').trim().toUpperCase()] = c));

  const seen = new Set();
  return csvRows.map((raw, idx) => {
    const ISIN = pick(raw, 'ISIN').toUpperCase();
    const fileName = pick(raw, 'name');
    const wanted = pick(raw, 'basicIndustry') || pick(raw, 'industry');
    const company = ISIN ? companyByIsin[ISIN] : null;
    const base = {
      key: `${idx}`,
      ISIN,
      name: company?.name || fileName,
      companyId: company?.id || null,
      industryName: wanted,
    };
    if (!ISIN) return { ...base, status: 'error', reason: 'ISIN missing' };
    if (seen.has(ISIN)) return { ...base, status: 'duplicate', reason: 'Duplicate ISIN in file' };
    seen.add(ISIN);
    if (!company) return { ...base, status: 'nocompany', reason: 'No company with this ISIN' };
    if (company.industryId) return { ...base, status: 'mapped', reason: 'Already mapped' };
    if (!normName(wanted)) return { ...base, status: 'noindustry', reason: 'No industry in file' };
    const leaf = leafByName[normName(wanted)];
    if (leaf) return { ...base, status: 'update', industryId: leaf.id, industryName: leaf.name };
    if (nonLeafNames.has(normName(wanted))) {
      return { ...base, status: 'notbasic', reason: `Not a Basic Industry: ${wanted}` };
    }
    return { ...base, status: 'notfound', reason: `Industry not found: ${wanted}` };
  });
}

const STATUS = {
  update: { color: 'green', text: 'Will map' },
  mapped: { color: 'default', text: 'Already mapped' },
  noindustry: { color: 'default', text: 'No industry in file' },
  notfound: { color: 'red', text: 'Industry not found' },
  notbasic: { color: 'gold', text: 'Not a Basic Industry' },
  nocompany: { color: 'default', text: 'Not in company master' },
  duplicate: { color: 'default', text: 'Duplicate' },
  error: { color: 'red', text: 'Error' },
};

/**
 * "Industry mapping" dialog: lists companies with no industry, and imports a
 * CSV (ISIN + industry) that maps ONLY those unmapped companies. Companies
 * that already have an industry are never changed here.
 */
export default function IndustryMapping({ open, onClose, companies, industries, onSaved }) {
  const [plan, setPlan] = useState(null); // rows from planIndustryMapping, or null = list view
  const [fileName, setFileName] = useState('');
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState(0);
  const [search, setSearch] = useState('');

  const unmapped = useMemo(() => {
    const q = search.trim().toLowerCase();
    return companies
      .filter((c) => !c.industryId)
      .filter((c) => !q || c.name.toLowerCase().includes(q) || (c.ISIN || '').toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [companies, search]);
  const unmappedTotal = useMemo(() => companies.filter((c) => !c.industryId).length, [companies]);

  const counts = useMemo(() => {
    const c = {};
    (plan || []).forEach((r) => (c[r.status] = (c[r.status] || 0) + 1));
    return c;
  }, [plan]);

  function parse(file) {
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: ({ data }) => {
        setPlan(planIndustryMapping(data, companies, industries));
        setFileName(file.name);
        setProgress(0);
      },
      error: (err) => message.error(`Could not read file: ${err.message}`),
    });
    return false;
  }

  async function save() {
    const todo = (plan || []).filter((r) => r.status === 'update');
    if (todo.length === 0) return message.info('Nothing to map.');
    setSaving(true);
    setProgress(0);
    let done = 0;
    const failed = [];
    const queue = [...todo];
    const worker = async () => {
      while (queue.length) {
        const r = queue.shift();
        const { errors } = await client.models.Company.update({ id: r.companyId, industryId: r.industryId });
        if (errors) failed.push(`${r.name}: ${errors.map((e) => e.message).join(', ')}`);
        done += 1;
        setProgress(Math.round((done / todo.length) * 100));
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    setSaving(false);
    if (failed.length) {
      console.error('Industry mapping failures', failed);
      message.warning(`Mapped ${done - failed.length}, ${failed.length} failed (see console).`);
    } else {
      message.success(`Mapped ${done} companies.`);
    }
    setPlan(null);
    onSaved?.();
  }

  const close = () => {
    if (saving) return;
    setPlan(null);
    onClose();
  };

  return (
    <Modal
      title={plan ? `Industry mapping — preview (${fileName})` : 'Industry mapping'}
      open={open}
      onCancel={close}
      width={1000}
      footer={
        plan
          ? [
              <Button key="back" onClick={() => setPlan(null)} disabled={saving}>
                Back
              </Button>,
              <Button
                key="save"
                type="primary"
                loading={saving}
                disabled={!counts.update}
                onClick={save}
              >
                Map {counts.update || ''}
              </Button>,
            ]
          : [
              <Button key="close" onClick={close}>
                Close
              </Button>,
            ]
      }
    >
      {plan ? (
        <>
          <Alert
            style={{ marginBottom: 12 }}
            type="info"
            showIcon
            message={`${counts.update || 0} will be mapped · ${counts.mapped || 0} already mapped · ${
              counts.noindustry || 0
            } with no industry in file · ${(counts.notfound || 0) + (counts.notbasic || 0)} not matched · ${
              counts.nocompany || 0
            } not in master`}
            description="Only companies with no industry are updated, and only to a Basic Industry. Companies that already have an industry are left as they are."
          />
          {saving && <Progress percent={progress} style={{ marginBottom: 12 }} />}
          <Table
            rowKey="key"
            size="small"
            dataSource={plan}
            pagination={{ defaultPageSize: 20, showSizeChanger: true }}
            scroll={{ y: 'calc(100vh - 420px)' }}
            columns={[
              { title: 'Company', dataIndex: 'name', ellipsis: true },
              { title: 'ISIN', dataIndex: 'ISIN', width: 140 },
              { title: 'Industry (file)', dataIndex: 'industryName', ellipsis: true },
              {
                title: 'Status',
                key: 'status',
                width: 230,
                filters: Object.entries(STATUS).map(([value, s]) => ({ text: s.text, value })),
                defaultFilteredValue: ['update', 'notfound', 'notbasic'],
                onFilter: (v, r) => r.status === v,
                render: (_, r) => (
                  <Tag color={STATUS[r.status].color} title={r.reason}>
                    {r.status === 'notfound' || r.status === 'notbasic' ? r.reason : STATUS[r.status].text}
                  </Tag>
                ),
              },
            ]}
          />
        </>
      ) : (
        <>
          <Space style={{ width: '100%', marginBottom: 12 }} align="center">
            <Input
              allowClear
              placeholder="Search company or ISIN"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ width: 320 }}
            />
            <span style={{ color: '#888' }}>{`${unmappedTotal} companies with no industry`}</span>
            <Upload accept=".csv" showUploadList={false} beforeUpload={parse}>
              <Button type="primary">Import CSV</Button>
            </Upload>
          </Space>
          <Table
            rowKey="id"
            size="small"
            dataSource={unmapped}
            pagination={{ defaultPageSize: 20, showSizeChanger: true, showTotal: (t) => `${t} companies` }}
            scroll={{ y: 'calc(100vh - 400px)' }}
            locale={{ emptyText: 'Every company is mapped to an industry.' }}
            columns={[
              { title: 'Company', dataIndex: 'name', ellipsis: true },
              { title: 'ISIN', dataIndex: 'ISIN', width: 160 },
              {
                title: 'Market cap',
                dataIndex: 'marketCap',
                align: 'right',
                width: 140,
                render: (v) => (v == null ? '—' : v.toLocaleString('en-IN')),
              },
            ]}
          />
        </>
      )}
    </Modal>
  );
}
