'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';

const ChartSkeleton = ({ height = 280 }: { height?: number }) => (
  <div
    className="animate-pulse rounded-lg bg-gray-200 dark:bg-gray-700"
    style={{ height }}
    aria-hidden="true"
  />
);

const OddsHistoryChartInner = dynamic(
  () => import('./OddsHistoryChartInner'),
  {
    ssr: false,
    loading: () => <ChartSkeleton />,
  }
);

export interface OddsHistoryChartProps {
  data: { timestamp: string | number; odds: number }[];
  height?: number;
  className?: string;
}

/**
 * Lazy-loads the heavy charting library chunk only when the chart scrolls
 * into view, keeping it out of the initial JavaScript bundle.
 */
export default function OddsHistoryChart({
  data,
  height = 280,
  className,
}: OddsHistoryChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [showTable, setShowTable] = useState(false);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || isVisible) return;

    if (typeof IntersectionObserver === 'undefined') {
      setIsVisible(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setIsVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [isVisible]);

  const summary = useMemo(() => {
    if (!data || data.length === 0) return null;
    const values = data.map((d) => d.odds);
    const open = values[0];
    const latest = values[values.length - 1];
    const high = Math.max(...values);
    const low = Math.min(...values);
    return { open, high, low, latest };
  }, [data]);

  const formatOdds = (value: number) => `${Math.round(value * 100)}%`;

  return (
    <figure ref={containerRef} className={className} style={{ minHeight: height }}>
      <figcaption className="sr-only">
        {summary
          ? `Odds history chart. Open ${formatOdds(summary.open)}, high ${formatOdds(
              summary.high
            )}, low ${formatOdds(summary.low)}, latest ${formatOdds(summary.latest)}.`
          : 'Odds history chart with no data available.'}
      </figcaption>
      {isVisible ? (
        <OddsHistoryChartInner data={data} height={height} />
      ) : (
        <ChartSkeleton height={height} />
      )}
      {summary && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowTable((prev) => !prev)}
            aria-expanded={showTable}
            aria-controls="odds-history-summary-table"
            className="text-xs font-medium text-gray-700 underline focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 dark:text-gray-300"
          >
            {showTable ? 'Hide data table' : 'Show data table'}
          </button>
          <table
            id="odds-history-summary-table"
            className={showTable ? 'mt-2 w-full text-xs' : 'sr-only'}
          >
            <caption className="sr-only">Odds history summary</caption>
            <thead>
              <tr>
                <th scope="col" className="text-left">Metric</th>
                <th scope="col" className="text-left">Value</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row" className="text-left font-normal">Open</th>
                <td>{formatOdds(summary.open)}</td>
              </tr>
              <tr>
                <th scope="row" className="text-left font-normal">High</th>
                <td>{formatOdds(summary.high)}</td>
              </tr>
              <tr>
                <th scope="row" className="text-left font-normal">Low</th>
                <td>{formatOdds(summary.low)}</td>
              </tr>
              <tr>
                <th scope="row" className="text-left font-normal">Latest</th>
                <td>{formatOdds(summary.latest)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}
