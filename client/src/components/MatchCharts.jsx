import { useMemo, useState } from "react";

export default function MatchCharts({ series = [] }) {
  const [hoverIdx, setHoverIdx] = useState(null);
  const [windowMode, setWindowMode] = useState("recent"); // "recent" | "all"

  const visibleSeries = useMemo(() => {
    if (!series.length) return [];
    if (windowMode === "all") return series;
    return series.slice(-20);
  }, [series, windowMode]);

  if (!visibleSeries.length) {
    return (
      <div className="rounded-2xl bg-[#111827] border border-slate-800 p-8 text-center text-sm text-slate-400">
        Charts will appear automatically once the first over deliveries are recorded.
      </div>
    );
  }

  // Use 95th-percentile / capped ceiling for bar height when an extreme spike exists,
  // while showing the true value on hover/label so the rest of the chart stays legible.
  const sortedRuns = [...visibleSeries].map((d) => d.runs).sort((a, b) => a - b);
  const p95Runs = sortedRuns[Math.floor((sortedRuns.length - 1) * 0.95)] ?? 12;
  const maxRawRuns = Math.max(...sortedRuns, 12);
  const hasExtremeSpike = maxRawRuns > Math.max(24, p95Runs * 2.2);
  const barScaleMax = hasExtremeSpike ? Math.max(16, Math.ceil(p95Runs * 1.25)) : maxRawRuns;

  const maxRR = Math.max(10, Math.ceil(Math.max(...visibleSeries.map((d) => d.runRate || 0)) * 1.15));

  const width = 640;
  const height = 204;
  const padX = 40;
  const padY = 24;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const labelStep = Math.max(1, Math.ceil(visibleSeries.length / 10));

  const linePoints = visibleSeries
    .map((d, i) => {
      const x =
        visibleSeries.length === 1
          ? padX + innerW / 2
          : padX + (i / (visibleSeries.length - 1)) * innerW;
      const clampedRR = Math.min(maxRR, Math.max(0, d.runRate || 0));
      const y = padY + innerH - (clampedRR / maxRR) * innerH;
      return `${x},${y}`;
    })
    .join(" ");

  const activeBar = hoverIdx !== null ? visibleSeries[hoverIdx] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <span>
            Showing <strong className="text-slate-200">{visibleSeries.length}</strong> of{" "}
            <strong className="text-slate-200">{series.length}</strong> overs
          </span>
          {hasExtremeSpike && (
            <span className="rounded-md bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 text-[11px] text-amber-300">
              Spike capped on Y-axis (max {maxRawRuns})
            </span>
          )}
        </div>
        {series.length > 20 && (
          <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setWindowMode("recent")}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                windowMode === "recent"
                  ? "bg-emerald-500 text-slate-950"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              Last 20
            </button>
            <button
              type="button"
              onClick={() => setWindowMode("all")}
              className={`px-2.5 py-1 rounded-md font-medium transition ${
                windowMode === "all"
                  ? "bg-emerald-500 text-slate-950"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              All ({series.length})
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="rounded-2xl bg-[#111827] border border-slate-800 p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h4 className="text-sm font-bold text-white">Over-by-Over Scoring</h4>
            <span className="text-[11px] text-slate-400">
              {activeBar
                ? `Ov ${activeBar.over}: ${activeBar.runs} runs · ${activeBar.wickets} wkt`
                : "Hover bar · red dot = wicket"}
            </span>
          </div>
          <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-52 overflow-visible">
            {[0, 0.5, 1].map((t) => {
              const y = padY + innerH * (1 - t);
              return (
                <g key={t}>
                  <line
                    x1={padX}
                    y1={y}
                    x2={width - padX}
                    y2={y}
                    stroke="#1e293b"
                    strokeDasharray="4 4"
                  />
                  <text
                    x={padX - 8}
                    y={y + 4}
                    textAnchor="end"
                    className="fill-slate-500 text-[10px]"
                  >
                    {Math.round(barScaleMax * t)}
                  </text>
                </g>
              );
            })}
            {visibleSeries.map((d, i) => {
              const slot = innerW / visibleSeries.length;
              const barW = Math.min(26, Math.max(5, slot * 0.64));
              const x = padX + i * slot + (slot - barW) / 2;
              const ratio = Math.min(1, Math.max(0, (d.runs || 0) / barScaleMax));
              const barH = d.runs > 0 ? Math.max(4, ratio * innerH) : 1.5;
              const y = padY + innerH - barH;
              const isClipped = d.runs > barScaleMax;
              const showLabel = i % labelStep === 0 || i === visibleSeries.length - 1;

              return (
                <g
                  key={d.over}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                  className="cursor-pointer"
                >
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx="3"
                    className={
                      hoverIdx === i
                        ? "fill-emerald-300"
                        : isClipped
                        ? "fill-amber-400/90"
                        : "fill-emerald-500/75"
                    }
                  />
                  {d.wickets > 0 && (
                    <circle cx={x + barW / 2} cy={Math.max(padY - 4, y - 7)} r="3.5" className="fill-red-500" />
                  )}
                  {showLabel && (
                    <text
                      x={x + barW / 2}
                      y={height - 4}
                      textAnchor="middle"
                      className="fill-slate-400 text-[10px]"
                    >
                      {d.over}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        <div className="rounded-2xl bg-[#111827] border border-slate-800 p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h4 className="text-sm font-bold text-white">Cumulative Run Rate</h4>
            <span className="text-[11px] text-emerald-400 font-semibold tabular-nums">
              Current: {(visibleSeries[visibleSeries.length - 1]?.runRate ?? 0).toFixed(2)}
            </span>
          </div>
          <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-52 overflow-visible">
            {[0, 0.5, 1].map((t) => {
              const y = padY + innerH * (1 - t);
              return (
                <g key={t}>
                  <line
                    x1={padX}
                    y1={y}
                    x2={width - padX}
                    y2={y}
                    stroke="#1e293b"
                    strokeDasharray="4 4"
                  />
                  <text
                    x={padX - 8}
                    y={y + 4}
                    textAnchor="end"
                    className="fill-slate-500 text-[10px]"
                  >
                    {(maxRR * t).toFixed(0)}
                  </text>
                </g>
              );
            })}
            <polyline
              fill="none"
              stroke="#10b981"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={linePoints}
            />
            {visibleSeries.map((d, i) => {
              const x =
                visibleSeries.length === 1
                  ? padX + innerW / 2
                  : padX + (i / (visibleSeries.length - 1)) * innerW;
              const clampedRR = Math.min(maxRR, Math.max(0, d.runRate || 0));
              const y = padY + innerH - (clampedRR / maxRR) * innerH;
              const showLabel = i % labelStep === 0 || i === visibleSeries.length - 1;
              return (
                <g key={d.over}>
                  <circle
                    cx={x}
                    cy={y}
                    r="3.2"
                    className="fill-emerald-300 stroke-[#090e1a] stroke-2"
                  />
                  {showLabel && (
                    <text
                      x={x}
                      y={height - 4}
                      textAnchor="middle"
                      className="fill-slate-400 text-[10px]"
                    >
                      {d.over}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
    </div>
  );
}
