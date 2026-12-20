'use client';

import dynamic from 'next/dynamic';
import { useMemo, useState } from 'react';

const ChartSkeleton = ({ height = 240 }: { height?: number }) => (
  <div
    className="w-full animate-pulse rounded-lg bg-gray-200 dark:bg-gray-700"
    style={{ height }}
    aria-hidden="true"
  />
);

const VolumeChartInner = dynamic(
  () => import('./VolumeChartInner'),
  {
    ssr: false,
    loading: () => <ChartSkeleton />,
  }
);

export interface VolumeChartProps {
  data: { label: string; value: number }[];
  height?: number;
  className?: string;
}

export default function VolumeChart({ data, height = 240, className }: VolumeChartProps) {
  const hasData = useMemo(() => Array.isArray(data) && data.length > 0, [data]);
  const [showTable, setShowTable] = useState(false);

  const summary = useMemo(() => {
    if (!hasData) return null;
    const values = data.map((d) => d.value);
    const total = values.reduce((sum, v) => sum + v, 0);
    const max = Math.max(...values);
    const min = Math.min(...values);
    const latest = data[data.length - 1];
    return { total, max, min, latest };
  }, [data, hasData]);

  if (!hasData) {
    return (
      <div
        className={`flex w-full items-center justify-center rounded-lg border border-dashed border-gray-300 text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400 ${className ?? ''}`}
        style={{ height }}
      >
        No volume data available
      </div>
    );
  }

  return (
    <figure className={className} style={{ minHeight: height }}>
      <figcaption className="sr-only">
        Volume chart. Total volume {summary?.total.toLocaleString()}, high{' '}
        {summary?.max.toLocaleString()}, low {summary?.min.toLocaleString()}, latest{' '}
        {summary?.latest.value.toLocaleString()} at {summary?.latest.label}.
      </figcaption>
      <div
        role="img"
        aria-label={`Volume chart: total ${summary?.total.toLocaleString()}, high ${summary?.max.toLocaleString()}, low ${summary?.min.toLocaleString()}, latest ${summary?.latest.value.toLocaleString()} at ${summary?.latest.label}`}
      >
        <VolumeChartInner data={data} height={height} />
      </div>
      <button
        type="button"
        onClick={() => setShowTable((v) => !v)}
        aria-expanded={showTable}
        aria-controls="volume-chart-summary-table"
        className="mt-2 rounded border border-gray-400 px-2 py-1 text-xs text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-gray-500 dark:text-gray-200"
      >
        {showTable ? 'Hide data table' : 'Show data table'}
      </button>
      <table
        id="volume-chart-summary-table"
        className={showTable ? 'mt-2 w-full text-left text-xs' : 'sr-only'}
      >
        <caption className="sr-only">Volume chart summary data</caption>
        <thead>
          <tr>
            <th scope="col">Label</th>
            <th scope="col">Volume</th>
          </tr>
        </thead>
        <tbody>
          {data.map((d, i) => (
            <tr key={`${d.label}-${i}`}>
              <td>{d.label}</td>
              <td>{d.value.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
