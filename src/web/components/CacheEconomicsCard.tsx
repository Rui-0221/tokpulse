import type { AgentSummary, DashboardSummary } from '../../shared/types.js';
import type { PaletteChoice } from '../hooks/useTheme.js';
import {
  formatCompactTokens,
  formatHitRate,
  formatReuse,
  formatShare,
  formatUsd,
  getAgentColor,
  getAgentGradientEnd,
} from '../utils/format.js';

interface CacheEconomicsCardProps {
  summary: DashboardSummary;
  agents: AgentSummary[];
  palette: PaletteChoice;
}

export function CacheEconomicsCard({ summary, agents, palette }: CacheEconomicsCardProps) {
  const { cacheMetrics, tokens } = summary;
  const hitPct = cacheMetrics.hitRate !== null ? Math.max(0, Math.min(1, cacheMetrics.hitRate)) : 0;

  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - hitPct);
  const gradEnd = getAgentGradientEnd(palette);

  return (
    <section className="card panel-body stagger-item" aria-label="缓存效率与 Agent 占比">
      <div className="panel-header">
        <div className="panel-title-group">
          <h2 className="panel-title">缓存效率与占比</h2>
          <p className="panel-subtitle">{summary.totalCostUsd > 0 ? '各 Agent 成本占比' : '各 Agent Token 占比'} · {cacheMetrics.incomplete ? '命中率仅含缓存记录完整的调用' : '全部调用的缓存效率'}</p>
        </div>
      </div>

      <div className="cache-ring-wrap">
        <div className="cache-ring-svg-box">
          <svg width="132" height="132" viewBox="0 0 132 132" aria-hidden="true">
            <defs>
              <linearGradient id="tpRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" style={{ stopColor: 'var(--svg-primary-3)' }} />
                <stop offset="52%" style={{ stopColor: 'var(--svg-primary-2)' }} />
                <stop offset="100%" style={{ stopColor: 'var(--svg-primary-1)' }} />
              </linearGradient>
            </defs>
            <circle
              cx="66"
              cy="66"
              r={radius}
              fill="none"
              stroke="var(--bg-surface-3)"
              strokeWidth="10"
            />
            <circle
              cx="66"
              cy="66"
              r={radius}
              fill="none"
              stroke="url(#tpRingGrad)"
              strokeWidth="10"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform="rotate(-90 66 66)"
              style={{ transition: 'stroke-dashoffset 520ms var(--ease-cadence)' }}
            />
          </svg>
          <div className="cache-ring-center">
            <span className="cache-ring-pct kpi-value-brand">
              {formatHitRate(cacheMetrics.hitRate)}
            </span>
            <span className="cache-ring-caption">
              {formatReuse(cacheMetrics.reuseMultiplier)} 复用
            </span>
          </div>
        </div>

        <div className="cache-stats-col">
          <div className="cache-stat-line">
            <span className="cache-stat-label">净缓存节省</span>
            <span className="cache-stat-val" style={{ color: 'var(--status-emerald-text)' }}>
              {formatUsd(cacheMetrics.netCacheSavingsUsd)}
            </span>
          </div>
          <div className="cache-stat-line">
            <span className="cache-stat-label">缓存读取</span>
            <span className="cache-stat-val">{formatCompactTokens(tokens.cacheRead)}</span>
          </div>
          <div className="cache-stat-line">
            <span className="cache-stat-label">新鲜输入</span>
            <span className="cache-stat-val">{formatCompactTokens(tokens.input)}</span>
          </div>
          <div className="cache-stat-line">
            <span className="cache-stat-label">缓存写入</span>
            <span className="cache-stat-val">
              {formatCompactTokens(tokens.cacheWrite)}
              {tokens.cacheWrite1h > 0 && ` (1h: ${formatCompactTokens(tokens.cacheWrite1h)})`}
            </span>
          </div>
        </div>
      </div>

      {/* Per-Agent Share Breakdown */}
      <div className="agent-share-list" aria-label="各 Agent 成本与吞吐占比">
        {agents.map((agent) => {
          const share = summary.totalCostUsd > 0 ? agent.shareOfCost : agent.shareOfTokens;
          const color = getAgentColor(agent.id, palette);
          return (
            <div key={agent.id} className="agent-share-row">
              <div className="agent-share-head">
                <span className="agent-share-name">
                  <span
                    className="agent-chip-dot"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                  />
                  {agent.label}
                </span>
                <span className="mono" style={{ fontSize: '0.76rem', color: 'var(--text-secondary)' }}>
                  {formatUsd(agent.costUsd)} · {formatHitRate(agent.cacheMetrics.hitRate)} 命中 ·{' '}
                  {formatShare(share)}
                </span>
              </div>
              <div className="agent-share-track" aria-hidden="true">
                <div
                  className="agent-share-fill"
                  style={{
                    width: `${share * 100}%`,
                    background: `linear-gradient(90deg, ${color}, ${gradEnd})`,
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
