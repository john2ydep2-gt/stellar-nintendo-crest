export default function ChartSkeleton() {
  return (
    <div
      className="w-full h-full min-h-[200px] rounded-lg bg-gray-800/50 motion-safe:animate-pulse"
      role="status"
      aria-label="Loading chart"
    >
      <div className="flex h-full items-end gap-2 p-4">
        {[40, 65, 50, 80, 55, 70, 45].map((height, i) => (
          <div
            key={i}
            className="flex-1 rounded-t bg-gray-700/50"
            style={{ height: `${height}%` }}
          />
        ))}
      </div>
    </div>
  );
}
