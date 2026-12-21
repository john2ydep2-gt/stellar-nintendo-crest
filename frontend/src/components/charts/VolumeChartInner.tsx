'use client';

import React, { useMemo, useState } from 'react';

export interface VolumeChartPoint {
  timestamp: number | string;
  volumeXlm: number;
}

export interface VolumeChartInnerProps {
  data: VolumeChartPoint[];
  height?: number;
  className?: string;
}

const formatTimestamp = (ts: number | string): string => {
  const date = typeof ts === 'number' ? new Date(ts) : new Date(ts);
  if (Number.isNaN(date.getTime())) return String(ts);
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const formatVolume = (value: number): string => {
  if (!Number.isFinite(value)) return '0';
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(2)}K`;
  return value.toFixed(2);
};

export default function VolumeChartInner({
  data,
  height = 240,
  className = '',
}: VolumeChartInnerProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  const points = useMemo(
    () =>
      (data ?? [])
        .map((d) => ({
          timestamp: d.timestamp,
          volumeXlm: Number.isFinite(d.volumeXlm) ? d.volumeXlm : 0,
        }))
        .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()),
    [data],
  );

  if (points.length === 0) {
    return (
      <div
        className={`flex items-center justify-center rounded-lg border border-dashed border-gray-300 bg-gray-50 text-sm text-gray-500 dark:border-gray-700 dark:bg-gray-900 dark:text-gray-400 ${className}`}
        style={{ height }}
        role="status"
        aria-label="No volume data available"
      >
        No volume data available yet.
      </div>
    );
  }

  const width = 600;
  const padding = { top: 16, right: 16, bottom: 28, left: 48 };
  const innerWidth = width - padding.left - padding.right;
  const innerHeight = height - padding.top - padding.bottom;
  const maxVolume = Math.max(...points.map((p) => p.volumeXlm), 0);
  const safeMax = maxVolume > 0 ? maxVolume : 1;
  const barSlot = innerWidth / points.length;
  const barWidth = Math.max(2, Math.min(barSlot * 0.7, 40));

  const hovered = hoveredIndex !== null ? points[hoveredIndex] : null;

  return (
    <div className={`relative w-full ${className}`} style={{ height }}>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="h-full w-full"
        role="img"
        aria-label="Volume chart"
      >
        <line
          x1={padding.left}
          y1={padding.top + innerHeight}
          x2={width - padding.right}
          y2={padding.top + innerHeight}
          className="stroke-gray-300 dark:stroke-gray-700"
          strokeWidth={1}
        />
        {points.map((point, index) => {
          const barHeight = (point.volumeXlm / safeMax) * innerHeight;
          const x = padding.left + index * barSlot + (barSlot - barWidth) / 2;
          const y = padding.top + innerHeight - barHeight;
          const isHovered = hoveredIndex === index;
          return (
            <rect
              key={`${point.timestamp}-${index}`}
              x={x}
              y={y}
              width={barWidth}
              height={Math.max(barHeight, 0)}
              rx={2}
              className={
                isHovered
                  ? 'fill-blue-600 dark:fill-blue-400'
                  : 'fill-blue-500/80 dark:fill-blue-400/80'
              }
              onMouseEnter={() => setHoveredIndex(index)}
              onMouseLeave={() => setHoveredIndex(null)}
            />
          );
        })}
        <text
          x={padding.left - 8}
          y={padding.top + 4}
          textAnchor="end"
          className="fill-gray-500 text-[10px] dark:fill-gray-400"
        >
          {formatVolume(safeMax)}
        </text>
        <text
          x={padding.left - 8}
          y={padding.top + innerHeight}
          textAnchor="end"
          className="fill-gray-500 text-[10px] dark:fill-gray-400"
        >
          0
        </text>
      </svg>
      {hovered && (
        <div
          className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 rounded-md bg-gray-900/90 px-2 py-1 text-xs text-white shadow dark:bg-gray-100/90 dark:text-gray-900"
          role="tooltip"
        >
          <div>{formatTimestamp(hovered.timestamp)}</div>
          <div>Volume: {formatVolume(hovered.volumeXlm)} XLM</div>
        </div>
      )}
    </div>
  );
}
