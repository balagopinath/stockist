// Shared Apache ECharts wrapper.
//
// Uses the tree-shaken core build: only the chart types and components registered
// below end up in the bundle. To use a chart type that isn't listed (e.g. Radar,
// Heatmap, Sankey), import it from 'echarts/charts' and add it to echarts.use().
//
// Usage:
//   import EChart, { inr, crore } from '../components/EChart';
//   <EChart height={300} option={{
//     xAxis: { type: 'category', data: ['Jan', 'Feb'] },
//     yAxis: { type: 'value', axisLabel: { formatter: inr } },
//     series: [{ type: 'line', data: [1200, 1350] }],
//   }} />
import React from 'react';
import ReactEChartsCore from 'echarts-for-react/lib/core';
import * as echarts from 'echarts/core';
import {
  LineChart, BarChart, PieChart, ScatterChart, CandlestickChart, TreemapChart,
} from 'echarts/charts';
import {
  GridComponent, TooltipComponent, LegendComponent, TitleComponent,
  DataZoomComponent, MarkLineComponent, MarkPointComponent, DatasetComponent,
  VisualMapComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

echarts.use([
  LineChart, BarChart, PieChart, ScatterChart, CandlestickChart, TreemapChart,
  GridComponent, TooltipComponent, LegendComponent, TitleComponent,
  DataZoomComponent, MarkLineComponent, MarkPointComponent, DatasetComponent,
  VisualMapComponent, CanvasRenderer,
]);

// Matches the antd default font stack and primary colour used in App.js.
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const PALETTE = ['#1677ff', '#52c41a', '#faad14', '#ff4d4f', '#722ed1', '#13c2c2', '#eb2f96', '#fa8c16', '#2f54eb', '#a0d911'];

const BASE = {
  color: PALETTE,
  textStyle: { fontFamily: FONT },
  grid: { left: 8, right: 16, top: 32, bottom: 8, containLabel: true },
  tooltip: { confine: true },
};

// Money formatters (₹, en-IN, max 2 fraction digits) for axis labels and tooltips.
export const inr = (v) =>
  v == null || Number.isNaN(Number(v)) ? '' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const crore = (v) =>
  v == null || Number.isNaN(Number(v)) ? '' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })} Cr`;

export default function EChart({ option, height = 300, style, loading, onEvents, notMerge = true, ...rest }) {
  const merged = {
    ...BASE,
    ...option,
    grid: option?.grid === undefined ? BASE.grid : option.grid,
    tooltip: option?.tooltip === undefined ? BASE.tooltip : { ...BASE.tooltip, ...option.tooltip },
  };
  return (
    <ReactEChartsCore
      echarts={echarts}
      option={merged}
      notMerge={notMerge}
      lazyUpdate
      showLoading={!!loading}
      onEvents={onEvents}
      style={{ height, width: '100%', ...style }}
      {...rest}
    />
  );
}

export { echarts };
