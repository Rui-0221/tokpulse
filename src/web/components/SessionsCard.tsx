import { useState } from 'react';
import type { SessionSummary } from '../../shared/types.js';
import type { PaletteChoice } from '../hooks/useTheme.js';
import {
  formatCompactTokens,
  formatHitRate,
  formatRelativeTime,
  formatUsd,
  getAgentColor,
} from '../utils/format.js';

interface SessionsCardProps {
  sessions: SessionSummary[];
  palette: PaletteChoice;
}

export function SessionsCard({ sessions, palette }: SessionsCardProps) {
  const [sortBy, setSortBy] = useState<'recent' | 'cost'>('recent');

  const sorted = [...sessions]
    .sort((a, b) =>
      sortBy === 'cost'
        ? b.costUsd - a.costUsd || b.totalTokens - a.totalTokens
        : b.lastSeenMs - a.lastSeenMs,
    )
    .slice(0, 15);

  return (
    <section className="card panel-body stagger-item" aria-labelledby="sessions-heading">
      <div className="panel-header">
        <div className="panel-title-group">
          <h2 id="sessions-heading" className="panel-title">
            重点会话追踪
          </h2>
          <p className="panel-subtitle">
            按 (Agent, Session ID) 联合键去碰撞统计，展示最近或最高消耗的 15 个会话
          </p>
        </div>

        <div className="segmented-control" role="group" aria-label="会话排序方式">
          <button
            type="button"
            className="segmented-btn"
            aria-pressed={sortBy === 'recent'}
            onClick={() => setSortBy('recent')}
          >
            最近活跃
          </button>
          <button
            type="button"
            className="segmented-btn"
            aria-pressed={sortBy === 'cost'}
            onClick={() => setSortBy('cost')}
          >
            成本最高
          </button>
        </div>
      </div>

      <div className="table-region" tabIndex={0} role="region" aria-labelledby="sessions-table-caption">
        <table className="data-table responsive-stack">
          <caption id="sessions-table-caption" className="sr-only">跨 Agent 重点会话用量与缓存命中率列表</caption>
          <thead>
            <tr>
              <th scope="col">
                <span className="th-plain">Agent</span>
              </th>
              <th scope="col">
                <span className="th-plain">会话 / 模型</span>
              </th>
              <th scope="col">
                <span className="th-plain">总 Token</span>
              </th>
              <th scope="col">
                <span className="th-plain">缓存读取</span>
              </th>
              <th scope="col">
                <span className="th-plain">缓存命中</span>
              </th>
              <th scope="col">
                <span className="th-plain">估算成本</span>
              </th>
              <th scope="col">
                <span className="th-plain">最近活跃</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty-state">
                  当前条件下暂无会话记录
                </td>
              </tr>
            ) : (
              sorted.map((s) => (
                <tr key={`${s.client}:${s.sessionId}`}>
                  <th scope="row">
                    <span className="agent-badge">
                      <span
                        className="agent-chip-dot"
                        style={{ backgroundColor: getAgentColor(s.client, palette) }}
                        aria-hidden="true"
                      />
                      {s.clientLabel}
                    </span>
                  </th>
                  <td className="align-left" data-label="会话 / 模型">
                    <div className="model-cell">
                      <span className="model-name">
                        {s.workspaceLabel ? `${s.workspaceLabel} · ` : ''}
                        {s.sessionId.length > 22 ? `${s.sessionId.slice(0, 22)}…` : s.sessionId}
                      </span>
                      <span className="model-sub">
                        {s.models.slice(0, 3).join(', ')}
                        {s.models.length > 3 ? ` +${s.models.length - 3}` : ''} · {s.messageCount} 次调用
                      </span>
                    </div>
                  </td>
                  <td className="mono" data-label="总 Token">
                    {formatCompactTokens(s.totalTokens)}
                  </td>
                  <td className="mono" data-label="缓存读取" style={{ color: 'var(--tok-cache-read)' }}>
                    {formatCompactTokens(s.tokens.cacheRead)}
                  </td>
                  <td data-label="缓存命中">
                    <span className="hit-pill hit-high">{formatHitRate(s.cacheMetrics.hitRate)}</span>
                  </td>
                  <td className="mono" data-label="估算成本" style={{ fontWeight: 700 }}>
                    {formatUsd(s.costUsd)}
                  </td>
                  <td data-label="最近活跃" style={{ color: 'var(--text-muted)' }}>
                    {formatRelativeTime(s.lastSeenMs)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
