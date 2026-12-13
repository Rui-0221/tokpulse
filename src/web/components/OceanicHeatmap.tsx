import { useState } from 'react';
import type { HeatmapDay } from '../../shared/types.js';
import { formatCompactTokens, formatHitRate, formatUsd } from '../utils/format.js';

interface OceanicHeatmapProps {
  days: HeatmapDay[];
}

export function OceanicHeatmap({ days }: OceanicHeatmapProps) {
  const [focused, setFocused] = useState<number | null>(null);
  const hourly = days[0]?.hour !== undefined;
  const focusedDay = focused === null ? undefined : days[focused];
  const label = (d: HeatmapDay) => d.hour === undefined ? d.date : String(d.hour).padStart(2,'0') + ':00';

  const activeDaysCount = days.filter((d) => d.tokens > 0).length;
  const latestActive =
    focusedDay ??
    [...days].reverse().find((d) => d.tokens > 0) ??
    days[days.length - 1] ??
    null;

  return (
    <section className="card panel-body stagger-item" aria-label={hourly ? '今日分时热力图' : '近一年活跃热力图'}>
      <div className="panel-header">
        <div className="panel-title-group">
          <h2 className="panel-title">{hourly ? '今日分时热力图' : '365 天活跃节律热力图'}</h2>
          <p className="panel-subtitle">
            {hourly ? `今日已有 ${activeDaysCount} 个活跃小时` : `近一年有 ${activeDaysCount} 个活跃日`} · 按所选 Agent 的 Token 吞吐着色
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
            <strong style={{ color: 'var(--text-primary)' }}>{label(latestActive)}</strong> ·{' '}
            {formatCompactTokens(latestActive.tokens)} tok · {formatUsd(latestActive.costUsd)} · 命中{' '}
            {formatHitRate(latestActive.cacheHitRate)}
          </div>
        )}
      </div>

      <div className="heatmap-scroll">
        <div className={hourly ? 'hour-grid' : 'heatmap-grid'} role="group" aria-label="用量分布">
          {days.map((d, i) => (
            <button
              key={label(d)}
              type="button"
              className="heat-cell"
              data-level={d.level}
              onMouseEnter={() => setFocused(i)}
              onFocus={() => setFocused(i)}
              aria-label={`${label(d)}: ${formatCompactTokens(d.tokens)} tokens, ${formatUsd(d.costUsd)}`}
              onClick={() => setFocused(i)}
            >{hourly && label(d)}</button>
          ))}
        </div>
      </div>

      <div className="heatmap-footer">
        <span>悬停、轻触或聚焦方块查看吞吐、估算成本与命中率</span>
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
