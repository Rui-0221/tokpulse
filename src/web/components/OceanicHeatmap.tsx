import { useState } from 'react';
import type { HeatmapDay } from '../../shared/types.js';
import { formatCompactTokens, formatHitRate, formatUsd } from '../utils/format.js';

interface OceanicHeatmapProps {
  days: HeatmapDay[];
}

export function OceanicHeatmap({ days }: OceanicHeatmapProps) {
  const [focusedDay, setFocusedDay] = useState<HeatmapDay | null>(null);

  const activeDaysCount = days.filter((d) => d.tokens > 0).length;
  const latestActive =
    focusedDay ??
    [...days].reverse().find((d) => d.tokens > 0) ??
    days[days.length - 1] ??
    null;

  return (
    <section className="card panel-body stagger-item" aria-label="近一年活跃热力图">
      <div className="panel-header">
        <div className="panel-title-group">
          <h2 className="panel-title">365 天活跃节律热力图</h2>
          <p className="panel-subtitle">
            过去 12 个月共 {activeDaysCount} 天存在活跃 Agent 调用（按当前 Agent 筛选实时联动）
          </p>
        </div>

        {latestActive && (
          <div
            className="mono"
            style={{
              fontSize: '0.8rem',
              color: 'var(--text-secondary)',
              background: 'var(--bg-surface-2)',
              padding: '6px 12px',
              borderRadius: 'var(--radius-pill)',
              border: '1px solid var(--border-subtle)',
            }}
            aria-live="polite"
          >
            <strong style={{ color: 'var(--text-primary)' }}>{latestActive.date}</strong> ·{' '}
            {formatCompactTokens(latestActive.tokens)} tok · {formatUsd(latestActive.costUsd)} · 命中{' '}
            {formatHitRate(latestActive.cacheHitRate)}
          </div>
        )}
      </div>

      <div className="heatmap-scroll">
        <div className="heatmap-grid" role="grid" aria-label="365 天用量网格">
          {days.map((d) => (
            <button
              key={d.date}
              type="button"
              className="heat-cell"
              data-level={d.level}
              onMouseEnter={() => setFocusedDay(d)}
              onFocus={() => setFocusedDay(d)}
              aria-label={`${d.date}: ${formatCompactTokens(d.tokens)} tokens, ${formatUsd(d.costUsd)}`}
            />
          ))}
        </div>
      </div>

      <div className="heatmap-footer">
        <span>悬停或键盘聚焦任意日期方块查看当日吞吐、估算成本与缓存命中率</span>
        <div className="heatmap-scale" aria-hidden="true">
          <span>低</span>
          <span className="heatmap-swatch" style={{ background: 'var(--heat-0)' }} />
          <span className="heatmap-swatch" style={{ background: 'var(--heat-1)' }} />
          <span className="heatmap-swatch" style={{ background: 'var(--heat-2)' }} />
          <span className="heatmap-swatch" style={{ background: 'var(--heat-3)' }} />
          <span className="heatmap-swatch" style={{ background: 'var(--heat-4)' }} />
          <span>高</span>
        </div>
      </div>
    </section>
  );
}
