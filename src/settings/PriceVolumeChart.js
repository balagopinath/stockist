import { useMemo, useState } from 'react';
import { Segmented } from 'antd';
import EChart, { inr } from '../components/EChart';

const PRICE = '#1677ff';
const VOLUME = '#a6adb8';
const GRID = '#f0f0f0';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PERIODS = {
  '1W': { days: 7 },
  '1M': { months: 1 },
  '3M': { months: 3 },
  '6M': { months: 6 },
  '1Y': { months: 12 },
  All: {},
};

// '2026-09-30' -> '30 Sep' / '30 Sep 2026'
const fmtDay = (iso, withYear) => {
  const [y, m, d] = iso.split('-');
  return `${Number(d)} ${MONTHS[Number(m) - 1]}${withYear ? ` ${y}` : ''}`;
};
// 1250000 -> '12.5 L' (Indian units, for the axis)
const shortQty = (v) => {
  const [div, unit] = v >= 1e7 ? [1e7, ' Cr'] : v >= 1e5 ? [1e5, ' L'] : v >= 1e3 ? [1e3, 'K'] : [1, ''];
  return `${Number((v / div).toFixed(2))}${unit}`;
};
// round up to one of `steps` × a power of ten
const niceStep = (v, steps = [1, 2, 2.5, 5, 10]) => {
  const p = 10 ** Math.floor(Math.log10(v));
  return steps.find((m) => m * p >= v * (1 - 1e-9)) * p;
};

// Keep the rows of one period ('1W', '3M', '1Y', 'All'), counted back from the
// newest row.
export function lastPeriod(rows, period) {
  const { days = 0, months = 0 } = PERIODS[period];
  if (!(days || months) || !rows.length) return rows;
  const [y, m, d] = rows[rows.length - 1].date.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m - months, 0)).getUTCDate(); // 31 Mar − 1M = 28 Feb
  const from = new Date(Date.UTC(y, m - 1 - months, Math.min(d, lastDay) - days))
    .toISOString()
    .slice(0, 10);
  return rows.filter((r) => r.date >= from);
}

// One plot, two scales with the same number of steps, so each grid line reads as
// a price on the left and a volume on the right. Both scales fit their own
// data closely; the price line is drawn over the bars.
export function buildOption(rows) {
  const prices = rows.map((r) => r.price);
  const lo = Math.min(...prices);
  const hi = Math.max(...prices);
  // never below a paisa
  const step = Math.max(0.01, niceStep((hi - lo || hi * 0.02 || 1) / 5, [1, 2, 2.5, 3, 4, 5, 10]));
  let top = Math.ceil(hi / step - 1e-9) * step;
  let bottom = Math.floor(lo / step + 1e-9) * step;
  if (top - bottom < step / 2) {
    // flat price: keep the line in the middle
    top += step;
    bottom = Math.max(0, bottom - step);
  }
  const maxVol = Math.max(...rows.map((r) => r.volume || 0), 1);
  const lines = Math.round((top - bottom) / step);
  // finer steps than for prices, so the scale ends just above the highest volume
  const fit = niceStep(maxVol / lines, [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]);
  const volStep = fit < 10 ? Math.ceil(fit) : fit; // whole shares

  return {
    grid: { left: 8, right: 8, top: 36, bottom: 8, containLabel: true },
    legend: { top: 0, left: 0, itemGap: 20, data: ['Price', 'Volume'] },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'line' },
      formatter: (items) => {
        const r = rows[items[0].dataIndex];
        return [
          fmtDay(r.date, true),
          `Price <b>${inr(r.price)}</b>`,
          `Volume <b>${r.volume == null ? '—' : r.volume.toLocaleString('en-IN')}</b>`,
        ].join('<br/>');
      },
    },
    xAxis: {
      type: 'category',
      data: rows.map((r) => r.date),
      axisLabel: { formatter: (v) => fmtDay(v), hideOverlap: true },
      axisTick: { show: false },
      axisLine: { lineStyle: { color: '#d9d9d9' } },
    },
    yAxis: [
      {
        type: 'value',
        min: bottom,
        max: top,
        interval: step,
        axisLabel: { formatter: inr },
        splitLine: { lineStyle: { color: GRID } },
      },
      {
        type: 'value',
        min: 0,
        max: volStep * lines,
        interval: volStep,
        axisLabel: { formatter: shortQty },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: 'Volume',
        type: 'bar',
        yAxisIndex: 1,
        data: rows.map((r) => r.volume),
        barMaxWidth: 16,
        itemStyle: { color: VOLUME, borderRadius: [2, 2, 0, 0] },
      },
      {
        name: 'Price',
        type: 'line',
        data: prices,
        showSymbol: rows.length === 1,
        symbol: 'circle',
        symbolSize: 8,
        lineStyle: { width: 2 },
        itemStyle: { color: PRICE },
        z: 3,
      },
    ],
  };
}

/**
 * Daily closing price (line) and traded volume (bars), filling its container.
 * rows: [{ date, price, volume }], oldest first, at least one.
 */
export default function PriceVolumeChart({ rows }) {
  const [period, setPeriod] = useState('6M');
  const option = useMemo(() => buildOption(lastPeriod(rows, period)), [rows, period]);

  return (
    <div style={{ height: '100%', minHeight: 180, display: 'flex', flexDirection: 'column' }}>
      <div style={{ textAlign: 'right' }}>
        <Segmented size="small" value={period} onChange={setPeriod} options={Object.keys(PERIODS)} />
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <EChart height="100%" option={option} />
      </div>
    </div>
  );
}
