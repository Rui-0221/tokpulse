import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { HourlyBucket, TimelineBucket } from '../../shared/types.js';
import { formatCompactTokens, formatHitRate, formatUsd } from '../utils/format.js';

interface CadenceChartProps {
  timeline: TimelineBucket[];
  hourly?: HourlyBucket[];
}

type ChartMode = 'tokens' | 'cost' | 'hourly';

export function CadenceChart({ timeline, hourly }: CadenceChartProps) {
  const [mode, setMode] = useState<ChartMode>('tokens');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const id = useId();
  const byHour = timeline[0]?.hour !== undefined;
  const frame = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(760);
  useEffect(() => {
    const el = frame.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([size]) => {
      if (size) setWidth(Math.max(292, Math.min(850, Math.floor(size.contentRect.width))));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { setHoveredIdx(null); }, [timeline]);
  const narrow = width < 475;
  const height = narrow ? 210 : 260;
  const padLeft = mode === 'cost' ? 64 : 52;
  const padRight = 18;
  const padTop = 20;
  const padBottom = 30;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const series = useMemo(() => {
    if (mode === 'hourly' && hourly) {
      return hourly.map((h) => ({
        label: `${String(h.hour).padStart(2, '0')}:00`,
        shortLabel: h.hour % (narrow ? 6 : 4) === 0 ? `${String(h.hour).padStart(2, '0')}h` : '',
        total: h.tokens,
        costUsd: h.costUsd,
        cacheRead: 0,
        input: 0,
        cacheWrite: 0,
        output: 0,
        hitRate: h.cacheHitRate,
        messages: h.messages,
      }));
    }
    const sliced = timeline.length > 90 ? timeline.slice(-90) : timeline;
    const step = Math.max(1, Math.ceil(sliced.length / (narrow ? 4 : 7)));
    return sliced.map((d, idx) => ({
      label: d.hour === undefined ? d.date : d.date + ' ' + String(d.hour).padStart(2, '0') + ':00',
      shortLabel:
        d.hour !== undefined ? (idx % (narrow ? 6 : 4) === 0 ? String(idx).padStart(2, '0') + ':00' : '') :
        idx % step === 0 ? d.date.slice(5) : '',
      total: d.totalTokens,
      costUsd: d.costUsd,
      cacheRead: d.cacheRead,
      input: d.input,
      cacheWrite: d.cacheWrite,
      output: d.output + d.reasoning,
      hitRate: d.cacheHitRate,
      messages: d.messageCount,
    }));
  }, [mode, timeline, hourly, narrow]);

  const maxVal = useMemo(() => {
    let max = 0;
    for (const s of series) {
      const v = mode === 'cost' ? s.costUsd : s.total;
      if (v > max) max = v;
    }
    return max > 0 ? max * 1.1 : 1;
  }, [series, mode]);

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
    y: padTop + plotH * (1 - ratio),
    val: maxVal * ratio,
  }));

  const count = Math.max(1, series.length);
  const slotW = plotW / count;
  const barW = Math.max(1, Math.min(26, slotW * 0.64));
  const hovered = hoveredIdx !== null ? series[hoveredIdx] ?? null : null;

  // Smooth Cache Hit % rhythm spline overlay (maps 0..100% smoothly across plotH)
  const hitCurvePath = useMemo(() => {
    const pts: Array<{ index: number; x: number; y: number }> = [];
    series.forEach((d, i) => {
      if (d.hitRate !== null && d.total > 0) {
        pts.push({
          index: i,
          x: padLeft + i * slotW + slotW / 2,
          y: padTop + plotH * (1 - Math.max(0, Math.min(1, d.hitRate))),
        });
      }
    });
    if (pts.length < 2) return '';
    let dPath = `M${pts[0]!.x.toFixed(1)},${pts[0]!.y.toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1]!;
      const curr = pts[i]!;
      if (curr.index !== prev.index + 1) {
        dPath += ' M' + curr.x + ',' + curr.y;
        continue;
      }
      const cx = ((prev.x + curr.x) / 2).toFixed(1);
      dPath += ` C${cx},${prev.y.toFixed(1)} ${cx},${curr.y.toFixed(1)} ${curr.x.toFixed(1)},${curr.y.toFixed(1)}`;
    }
    return dPath;
  }, [series, slotW, plotH, padLeft]);

  return (
    <section ref={frame} className="card panel-body stagger-item" aria-label="用量与成本节律趋势">
      <div className="panel-header">
        <div className="panel-title-group">
          <h2 className="panel-title">节律趋势</h2>
          <p className="panel-subtitle">
            {mode === 'hourly' ? '按本地钟点汇总 Token 吞吐' :
              (byHour ? '按小时' : timeline.length > 90 ? '最近 90 个活跃日' : '按日') +
              (mode === 'tokens' ? ' · Token 构成与缓存命中率' : ' · 估算成本（美元）')}
          </p>
        </div>

        <div className="segmented-control" role="group" aria-label="图表视图模式">
          <button
            type="button"
            className="segmented-btn"
            aria-pressed={mode === 'tokens'}
            onClick={() => {
              setMode('tokens');
              setHoveredIdx(null);
            }}
          >
            Token 构成
          </button>
          <button
            type="button"
            className="segmented-btn"
            aria-pressed={mode === 'cost'}
            onClick={() => {
              setMode('cost');
              setHoveredIdx(null);
            }}
          >
            成本 USD
          </button>
          {hourly && (
          <button
            type="button"
            className="segmented-btn"
            aria-pressed={mode === 'hourly'}
            onClick={() => {
              setMode('hourly');
              setHoveredIdx(null);
            }}
          >
            24h 节律
          </button>
          )}
        </div>
      </div>

      {mode === 'tokens' && (
        <div className="legend-row">
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--tok-cache-read)' }} />
            缓存读取
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--tok-fresh-input)' }} />
            新鲜输入
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--tok-cache-write)' }} />
            缓存写入
          </span>
          <span className="legend-item">
            <span className="legend-swatch" style={{ background: 'var(--tok-output)' }} />
            输出 + 思考
          </span>
          <span className="legend-item">
            <span className="legend-line-swatch" />
            命中率曲线
          </span>
        </div>
      )}

      {series.length === 0 ? (
        <div className="empty-state">当前筛选范围内暂无调用记录</div>
      ) : (
        <div className="chart-frame" onMouseLeave={() => setHoveredIdx(null)}>
          <svg
            className="chart-svg"
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            tabIndex={0}
            onFocus={() => setHoveredIdx(0)}
            onBlur={() => setHoveredIdx(null)}
            onKeyDown={event => {
              if (event.key === 'Escape') setHoveredIdx(null);
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              const delta = event.key === 'ArrowLeft' ? -1 : 1;
              setHoveredIdx(i => ((i ?? 0) + delta + count) % count);
            }}
            aria-label="Token 与成本趋势柱状图，可用左右箭头查看分桶明细"
          >
            <defs>
              <linearGradient id={id + 'tpGradCacheRead'} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--svg-cache-1)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--svg-cache-2)' }} />
              </linearGradient>
              <linearGradient id={id + 'tpGradInput'} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--svg-input-1)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--svg-input-2)' }} />
              </linearGradient>
              <linearGradient id={id + 'tpGradWrite'} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--svg-write-1)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--svg-write-2)' }} />
              </linearGradient>
              <linearGradient id={id + 'tpGradOutput'} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--svg-output-1)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--svg-output-2)' }} />
              </linearGradient>
              <linearGradient id={id + 'tpGradPrimaryBar'} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--svg-primary-1)' }} />
                <stop offset="55%" style={{ stopColor: 'var(--svg-primary-2)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--svg-primary-3)' }} />
              </linearGradient>
            </defs>

            {/* Horizontal hairline grid */}
            {yTicks.map((t, i) => (
              <g key={i}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={t.y}
                  y2={t.y}
                  stroke="var(--border-subtle)"
                  strokeDasharray={i === 0 ? undefined : '3 4'}
                />
                <text
                  x={padLeft - 8}
                  y={t.y + 4}
                  textAnchor="end"
                  fill="var(--text-muted)"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                >
                  {mode === 'cost' ? formatUsd(t.val) : formatCompactTokens(t.val)}
                </text>
              </g>
            ))}

            {/* Hover vertical guide */}
            {hoveredIdx !== null && (
              <rect
                x={padLeft + hoveredIdx * slotW}
                y={padTop}
                width={slotW}
                height={plotH}
                fill="var(--accent-soft)"
                rx="6"
              />
            )}

            {/* Bars */}
            {series.map((d, i) => {
              const x = padLeft + i * slotW + (slotW - barW) / 2;
              const isDim = hoveredIdx !== null && hoveredIdx !== i;
              const opacity = isDim ? 0.38 : 1;

              if (mode === 'cost' || mode === 'hourly') {
                const v = mode === 'cost' ? d.costUsd : d.total;
                const h = Math.max(v > 0 ? 2 : 0, (v / maxVal) * plotH);
                const y = padTop + plotH - h;
                return (
                  <g
                    key={d.label}
                    opacity={opacity}
                    onPointerEnter={() => setHoveredIdx(i)} onClick={() => setHoveredIdx(i)}
                    style={{ cursor: 'crosshair' }}
                  >
                    <rect
                      x={padLeft + i * slotW}
                      y={padTop}
                      width={slotW}
                      height={plotH}
                      fill="transparent"
                    />
                    {h > 0 && (
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={h}
                        rx={Math.min(5, barW / 2)}
                        fill={`url(#${id}tpGradPrimaryBar)`}
                      />
                    )}
                  </g>
                );
              }

              const segments = [
                { val: d.cacheRead, fill: `url(#${id}tpGradCacheRead)` },
                { val: d.input, fill: `url(#${id}tpGradInput)` },
                { val: d.cacheWrite, fill: `url(#${id}tpGradWrite)` },
                { val: d.output, fill: `url(#${id}tpGradOutput)` },
              ];
              let cursorY = padTop + plotH;

              return (
                <g
                  key={d.label}
                  opacity={opacity}
                  onPointerEnter={() => setHoveredIdx(i)} onClick={() => setHoveredIdx(i)}
                  style={{ cursor: 'crosshair' }}
                >
                  <rect
                    x={padLeft + i * slotW}
                    y={padTop}
                    width={slotW}
                    height={plotH}
                    fill="transparent"
                  />
                  {segments.map((seg, si) => {
                    if (seg.val <= 0) return null;
                    const rawH = Math.max(1.5, (seg.val / maxVal) * plotH);
                    const prevY = cursorY;
                    const nextY = Math.max(padTop, prevY - rawH);
                    const clampedH = Math.max(0, prevY - nextY);
                    cursorY = nextY;
                    if (clampedH <= 0) return null;
                    const isTop = segments.slice(si + 1).every((s) => s.val <= 0);
                    return (
                      <rect
                        key={si}
                        x={x}
                        y={nextY}
                        width={barW}
                        height={clampedH}
                        rx={isTop ? Math.min(4.5, barW / 2) : 0}
                        fill={seg.fill}
                      />
                    );
                  })}
                </g>
              );
            })}

            {/* Smooth Cache Hit % Rhythm Curve Overlay */}
            {mode === 'tokens' && hitCurvePath && (
              <path
                d={hitCurvePath}
                fill="none"
                stroke="var(--svg-curve)"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity="0.72"
                pointerEvents="none"
              />
            )}

            {mode === 'tokens' && series.map((p, i) => p.hitRate !== null && (
              <circle key={p.label} cx={padLeft + (i + 0.5) * slotW} cy={padTop + plotH * (1 - p.hitRate)}
                r="2.4" fill="var(--svg-curve)" pointerEvents="none" />
            ))}
            {/* Hovered hit-rate beacon */}
            {mode === 'tokens' && hoveredIdx !== null && hovered && hovered.hitRate !== null && hovered.total > 0 && (
              <circle
                cx={padLeft + hoveredIdx * slotW + slotW / 2}
                cy={padTop + plotH * (1 - Math.max(0, Math.min(1, hovered.hitRate)))}
                r="4"
                fill="var(--bg-surface-1)"
                stroke="var(--svg-curve)"
                strokeWidth="2.2"
                pointerEvents="none"
              />
            )}

            {/* X-axis labels */}
            {series.map((d, i) =>
              d.shortLabel ? (
                <text
                  key={`x-${d.label}`}
                  x={padLeft + i * slotW + slotW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  fill="var(--text-muted)"
                  fontSize="11"
                  fontFamily="var(--font-mono)"
                >
                  {d.shortLabel}
                </text>
              ) : null,
            )}
          </svg>

          {hovered && (
            <div className="chart-tooltip" style={(hoveredIdx ?? 0) >= count / 2 ? {left:8,right:'auto'} : undefined} role="status" aria-live="polite">
              <div className="chart-tooltip-date">
                <span>{hovered.label}</span>
                <span className="mono">{formatUsd(hovered.costUsd)}</span>
              </div>
              <div className="chart-tooltip-grid">
                <span>总 Token</span>
                <span className="chart-tooltip-val">{formatCompactTokens(hovered.total)}</span>
                {mode === 'tokens' && (
                  <>
                    <span>缓存读取</span>
                    <span className="chart-tooltip-val">{formatCompactTokens(hovered.cacheRead)}</span>
                    <span>新鲜输入</span>
                    <span className="chart-tooltip-val">{formatCompactTokens(hovered.input)}</span>
                    {hovered.cacheWrite > 0 && (
                      <>
                        <span>缓存写入</span>
                        <span className="chart-tooltip-val">
                          {formatCompactTokens(hovered.cacheWrite)}
                        </span>
                      </>
                    )}
                    <span>输出+思考</span>
                    <span className="chart-tooltip-val">{formatCompactTokens(hovered.output)}</span>
                  </>
                )}
                <span>缓存命中</span>
                <span className="chart-tooltip-val">{formatHitRate(hovered.hitRate)}</span>
                <span>调用次数</span>
                <span className="chart-tooltip-val">{hovered.messages.toLocaleString()}</span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
