'use client';

import React, { useMemo, useState } from 'react';

export interface OddsHistoryPoint {
  timestamp: number | string;
  yesOdds: number;
  noOdds: number;
  volumeXlm?: number;
}

export interface OddsHistoryChartInnerProps {
  data: OddsHistoryPoint[];
  height?: number;
  className?: string;
}

const PADDING = { top: 16, right: 16, bottom: 28, left: 40 };
const VIEW_WIDTH = 640;

function toMillis(ts: number | string): number {
  if (typeof ts === 'number') {
    return ts < 1e12 ? ts * 1000 : ts;
  }
  const parsed = Date.parse(ts);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function OddsHistoryChartInner({
  data,
  height = 280,
  className,
}: OddsHistoryChartInnerProps) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const points = useMemo(
    () =>
      (data ?? [])
        .map((d) => ({
          t: toMillis(d.timestamp),
          yes: Number(d.yesOdds),
          no: Number(d.noOdds),
        }))
        .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.yes) && Number.isFinite(p.no))
        .sort((a, b) => a.t - b.t),
    [data]
  );

  if (points.length === 0) {
    return (
      <div
        className={className}
        style={{
          height,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
        role="img"
        aria-label="No odds history data available"
      >
        <span className="text-sm text-gray-500 dark:text-gray-400">
          No odds history data available yet.
        </span>
      </div>
    );
  }

  const innerWidth = VIEW_WIDTH - PADDING.left - PADDING.right;
  const innerHeight = height - PADDING.top - PADDING.bottom;

  const minT = points[0].t;
  const maxT = points[points.length - 1].t;
  const timeSpan = maxT - minT || 1;

  const allValues = points.flatMap((p) => [p.yes, p.no]);
  const minV = Math.min(...allValues);
  const maxV = Math.max(...allValues);
  const valueSpan = maxV - minV || 1;

  const xFor = (t: number) => PADDING.left + ((t - minT) / timeSpan) * innerWidth;
  const yFor = (v: number) =>
    PADDING.top + innerHeight - ((v - minV) / valueSpan) * innerHeight;

  const yesPath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(p.t).toFixed(2)} ${yFor(p.yes).toFixed(2)}`)
    .join(' ');
  const noPath = points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xFor(p.t).toFixed(2)} ${yFor(p.no).toFixed(2)}`)
    .join(' ');

  const hovered = hoverIndex !== null ? points[hoverIndex] : null;

  return (
    <div className={className} style={{ position: 'relative', width: '100%' }}>
      <svg
        viewBox={`0 0 ${VIEW_WIDTH} ${height}`}
        width="100%"
        height={height}
        preserveAspectRatio="none"
        role="img"
        aria-label="Odds history chart"
        onMouseLeave={() => setHoverIndex(null)}
      >
        <line
          x1={PADDING.left}
          y1={PADDING.top + innerHeight}
          x2={PADDING.left + innerWidth}
          y2={PADDING.top + innerHeight}
          className="stroke-gray-300 dark:stroke-gray-600"
          strokeWidth={1}
        />
        <line
          x1={PADDING.left}
          y1={PADDING.top}
          x2={PADDING.left}
          y2={PADDING.top + innerHeight}
          className="stroke-gray-300 dark:stroke-gray-600"
          strokeWidth={1}
        />

        <path
          d={yesPath}
          fill="none"
          className="stroke-emerald-500"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={noPath}
          fill="none"
          className="stroke-rose-500"
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />

        {hovered && (
          <line
            x1={xFor(hovered.t)}
            y1={PADDING.top}
            x2={xFor(hovered.t)}
            y2={PADDING.top + innerHeight}
            className="stroke-gray-400 dark:stroke-gray-500"
            strokeWidth={1}
            strokeDasharray="4 4"
          />
        )}

        {points.map((p, i) => (
          <rect
            key={i}
            x={xFor(p.t) - innerWidth / points.length / 2}
            y={PADDING.top}
            width={Math.max(innerWidth / points.length, 1)}
            height={innerHeight}
            fill="transparent"
            onMouseEnter={() => setHoverIndex(i)}
          />
        ))}
      </svg>

      {hovered && (
        <div
          className="pointer-events-none absolute rounded-md border border-gray-200 bg-white px-2 py-1 text-xs shadow dark:border-gray-700 dark:bg-gray-800 dark:text-gray-100"
          style={{
            left: `${(xFor(hovered.t) / VIEW_WIDTH) * 100}%`,
            top: 8,
            transform: 'translateX(-50%)',
          }}
        >
          <div className="font-medium">{formatTime(hovered.t)}</div>
          <div className="text-emerald-600 dark:text-emerald-400">
            Yes: {hovered.yes.toFixed(2)}
          </div>
          <div className="text-rose-600 dark:text-rose-400">
            No: {hovered.no.toFixed(2)}
          </div>
        </div>
      )}
    </div>
  );
}
