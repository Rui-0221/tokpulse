import {
  Coins,
  Cpu,
  Lightning,
  Pulse,
  TrendDown,
  TrendUp,
} from '@phosphor-icons/react';
import type { DashboardSummary } from '../../shared/types.js';
import {
  formatCompactTokens,
  formatDeltaPct,
  formatHitRate,
  formatReuse,
  formatUsd,
} from '../utils/format.js';

interface KpiStripProps {
  summary: DashboardSummary;
}

export function KpiStrip({ summary }: KpiStripProps) {
  const { tokens, cacheMetrics, previousPeriodDelta } = summary;
  const totalTok = Math.max(1, summary.totalTokens);
  const pctCacheRead = (tokens.cacheRead / totalTok) * 100;
  const pctFreshIn = (tokens.input / totalTok) * 100;
  const pctCacheWrite = (tokens.cacheWrite / totalTok) * 100;
  const pctOutput = ((tokens.output + tokens.reasoning) / totalTok) * 100;

  const costDelta = formatDeltaPct(previousPeriodDelta?.costPct ?? null);
  const tokDelta = formatDeltaPct(previousPeriodDelta?.tokensPct ?? null);
  const hitDiff = previousPeriodDelta?.hitRateDiff ?? null;

  return (
    <section className="kpi-grid" aria-label="核心指标概览">
      {/* 1. Total Estimated Cost — Hero Accent Card */}
      <article className="card card-hero kpi-card stagger-item">
        <div className="card-accent-line" aria-hidden="true" />
        <div className="kpi-header">
          <span className="kpi-label">估算总成本</span>
          <span className="kpi-icon-badge" aria-hidden="true">
            <Coins size={17} weight="duotone" />
          </span>
        </div>
        <div className="kpi-value-row">
          <span className="kpi-value kpi-value-brand">{formatUsd(summary.totalCostUsd)}</span>
          {costDelta && (
            <span className="delta-badge delta-neutral" title="对比上一等长周期">
              {(previousPeriodDelta?.costPct ?? 0) >= 0 ? (
                <TrendUp size={12} weight="bold" aria-hidden="true" />
              ) : (
                <TrendDown size={12} weight="bold" aria-hidden="true" />
              )}
              {costDelta}
            </span>
          )}
        </div>
        <div className="kpi-meta">
          <span>
            净缓存节省{' '}
            <strong className="mono" style={{ color: 'var(--status-emerald-text)' }}>
              {formatUsd(cacheMetrics.netCacheSavingsUsd)}
            </strong>
          </span>
          {summary.unpricedMessages > 0 && (
            <span title="无官方公开定价的实验/自定义模型未计入金额">
              {summary.unpricedMessages.toLocaleString()} 未定价
            </span>
          )}
        </div>
      </article>

      {/* 2. Total Tokens + Composition Bar */}
      <article className="card kpi-card stagger-item">
        <div className="kpi-header">
          <span className="kpi-label">总 Token 吞吐</span>
          <span className="kpi-icon-badge" aria-hidden="true">
            <Cpu size={17} weight="duotone" />
          </span>
        </div>
        <div className="kpi-value-row">
          <span className="kpi-value">{formatCompactTokens(summary.totalTokens)}</span>
          {tokDelta && (
            <span className="delta-badge delta-positive" title="对比上一等长周期">
              {tokDelta}
            </span>
          )}
        </div>
        <div className="micro-bar" aria-hidden="true">
          <div
            className="micro-bar-seg"
            style={{ width: `${pctCacheRead}%`, background: 'var(--tok-cache-read)' }}
          />
          <div
            className="micro-bar-seg"
            style={{ width: `${pctFreshIn}%`, background: 'var(--tok-fresh-input)' }}
          />
          <div
            className="micro-bar-seg"
            style={{ width: `${pctCacheWrite}%`, background: 'var(--tok-cache-write)' }}
          />
          <div
            className="micro-bar-seg"
            style={{ width: `${pctOutput}%`, background: 'var(--tok-output)' }}
          />
        </div>
        <div className="kpi-meta">
          <span>
            读缓存 <strong className="mono">{formatCompactTokens(tokens.cacheRead)}</strong>
          </span>
          <span>
            输出 <strong className="mono">{formatCompactTokens(tokens.output + tokens.reasoning)}</strong>
          </span>
        </div>
      </article>

      {/* 3. Prompt Cache Hit Rate & Reuse */}
      <article className="card kpi-card stagger-item">
        <div className="kpi-header">
          <span className="kpi-label">缓存命中率</span>
          <span className="kpi-icon-badge" aria-hidden="true">
            <Lightning size={17} weight="duotone" />
          </span>
        </div>
        <div className="kpi-value-row">
          <span className="kpi-value kpi-value-brand">{formatHitRate(cacheMetrics.hitRate)}</span>
          <span className="delta-badge delta-positive" title="上下文复用倍率 = 总输入 / (新输入 + 写缓存)">
            {formatReuse(cacheMetrics.reuseMultiplier)} 复用
          </span>
        </div>
        <div className="kpi-meta">
          <span>
            新输入 <strong className="mono">{formatCompactTokens(tokens.input)}</strong> · 写缓存{' '}
            <strong className="mono">{formatCompactTokens(tokens.cacheWrite)}</strong>
          </span>
          {hitDiff !== null && (
            <span className="mono">
              {hitDiff >= 0 ? '+' : ''}
              {hitDiff.toFixed(1)}pp
            </span>
          )}
        </div>
      </article>

      {/* 4. Cadence & Scope */}
      <article className="card kpi-card stagger-item">
        <div className="kpi-header">
          <span className="kpi-label">活跃节律</span>
          <span className="kpi-icon-badge" aria-hidden="true">
            <Pulse size={17} weight="duotone" />
          </span>
        </div>
        <div className="kpi-value-row">
          <span className="kpi-value">{summary.messageCount.toLocaleString()}</span>
          <span className="delta-badge delta-emerald">{summary.activeDays} 天活跃</span>
        </div>
        <div className="kpi-meta">
          <span>
            <strong className="mono">{summary.sessionCount.toLocaleString()}</strong> 个会话
          </span>
          <span>
            <strong className="mono">{summary.activeAgents}</strong> Agent ·{' '}
            <strong className="mono">{summary.activeModels}</strong> 模型
          </span>
        </div>
      </article>
    </section>
  );
}
