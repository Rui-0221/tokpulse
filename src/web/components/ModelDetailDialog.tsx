import { SessionIdentity } from './SessionIdentity.js';
import { CadenceChart } from './CadenceChart.js';
import { useEffect, useRef, useState } from 'react';
import { X } from '@phosphor-icons/react';
import type { AgentId, BreakdownRow, GroupByStrategy, ModelDetailPayload } from '../../shared/types.js';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss.js';
import type { PaletteChoice } from '../hooks/useTheme.js';
import {
  formatCompactTokens,
  formatExactTokens,
  formatHitRate,
  formatReuse,
  formatUsd,
  getAgentColor,
} from '../utils/format.js';

interface ModelDetailDialogProps {
  row: BreakdownRow | null;
  asOf: string;
  days: number | 'all';
  clients: AgentId[];
  groupBy: GroupByStrategy;
  palette: PaletteChoice;
  onClose: () => void;
}

export function ModelDetailDialog({
  row,
  asOf,
  days,
  clients,
  groupBy,
  palette,
  onClose,
}: ModelDetailDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const open = row !== null;
  useDialogLightDismiss(ref, open, onClose);

  const [detail, setDetail] = useState<ModelDetailPayload | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!row) {
      setDetail(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setDetail(null);
    const params = new URLSearchParams({
      key: row.key,
      asOf,
      days: String(days),
      groupBy,
    });
    if (clients.length > 0) params.set('clients', clients.join(','));

    fetch(`/api/model?${params.toString()}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: ModelDetailPayload | null) => {
        if (!controller.signal.aborted) {
          setDetail(data);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [row, asOf, days, clients, groupBy]);

  const activeRow = detail?.row ?? row;

  return (
    <dialog
      ref={ref}
      className="tp-dialog"
      closedby="any"
      aria-labelledby="model-detail-title"
    >
      {activeRow && (
        <div className="dialog-shell">
          <div className="dialog-header">
            <div>
              <h2
                id="model-detail-title"
                className="dialog-title mono"
                style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}
              >
                <span className="agent-badge">
                  <span
                    className="agent-chip-dot"
                    style={{
                      backgroundColor: getAgentColor(
                        activeRow.client ?? activeRow.clients[0] ?? null,
                        palette,
                      ),
                    }}
                    aria-hidden="true"
                  />
                  {activeRow.clientLabel}
                </span>
                <span>{activeRow.modelId}</span>
              </h2>
              <p className="dialog-subtitle">
                厂商：{activeRow.providers.join(' / ')} · 计价来源：{activeRow.costSource}
                {activeRow.pricingMatchedKey ? ` (${activeRow.pricingMatchedKey})` : ''} · 共{' '}
                {activeRow.messageCount.toLocaleString()} 次调用
              </p>
            </div>
            <button type="button" className="dialog-close" onClick={onClose} aria-label="关闭模型详情">
              <X size={16} weight="bold" aria-hidden="true" />
            </button>
          </div>

          <div className="dialog-body">
            {/* Compact numeric breakdown grid */}
            <div className="guarantee-grid">
              <div className="guarantee-item" style={{ flexDirection: 'column', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.74rem' }}>估算总成本 / 净缓存节省</span>
                <span className="mono" style={{ fontSize: '1.15rem', fontWeight: 700 }}>
                  {formatUsd(activeRow.costUsd)}{' '}
                  <span style={{ color: 'var(--status-emerald-text)', fontSize: '0.84rem' }}>
                    (净节省 {formatUsd(activeRow.cacheMetrics.netCacheSavingsUsd)})
                  </span>
                </span>
              </div>

              <div className="guarantee-item" style={{ flexDirection: 'column', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.74rem' }}>缓存命中率 / 复用倍率</span>
                <span className="mono" style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--accent-primary)' }}>
                  {formatHitRate(activeRow.cacheMetrics.hitRate)} ·{' '}
                  {formatReuse(activeRow.cacheMetrics.reuseMultiplier)}
                </span>
              </div>

              <div className="guarantee-item" style={{ flexDirection: 'column', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.74rem' }}>输入拆解（新输入 / 读缓存 / 写缓存）</span>
                <span className="mono" style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                  {formatExactTokens(activeRow.tokens.input)} /{' '}
                  <span style={{ color: 'var(--tok-cache-read)' }}>
                    {formatExactTokens(activeRow.tokens.cacheRead)}
                  </span>{' '}
                  / {formatExactTokens(activeRow.tokens.cacheWrite)}
                </span>
              </div>

              <div className="guarantee-item" style={{ flexDirection: 'column', gap: 4 }}>
                <span style={{ color: 'var(--text-muted)', fontSize: '0.74rem' }}>输出拆解（正文 / 思考推理）</span>
                <span className="mono" style={{ fontSize: '0.84rem', fontWeight: 600 }}>
                  {formatExactTokens(activeRow.tokens.output)} /{' '}
                  {formatExactTokens(activeRow.tokens.reasoning)}
                </span>
              </div>
            </div>

            {loading ? (
              <div style={{ padding: '14px 0', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                正在加载该模型的原始 ID 与关联会话…
              </div>
            ) : detail ? (
              <>
                <CadenceChart timeline={detail.dailyBreakdown} />
                {detail.rawModelCounts.length > 0 && (
                  <div>
                    <h3 style={{ margin: '0 0 8px', fontSize: '0.88rem' }}>
                      归并的原始模型标识（Raw Model IDs）
                    </h3>
                    <div className="source-list">
                      {detail.rawModelCounts.map((rm) => (
                        <div key={rm.rawModelId} className="source-item">
                          <span className="mono" style={{ fontSize: '0.8rem', fontWeight: 600 }}>
                            {rm.rawModelId}
                          </span>
                          <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            {rm.count.toLocaleString()} 次 · {formatCompactTokens(rm.tokens)} tok ·{' '}
                            {formatUsd(rm.costUsd)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {detail.sessions.length > 0 && (
                  <div>
                    <h3 style={{ margin: '0 0 8px', fontSize: '0.88rem' }}>
                      关联会话（最近 / Top {Math.min(8, detail.sessions.length)}）
                    </h3>
                    <div className="source-list">
                      {detail.sessions.slice(0, 8).map((s) => (
                        <div key={`${s.client}:${s.sessionId}`} className="source-item">
                          <div className="related-session">
                            <SessionIdentity session={s} />
                            <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                              {s.clientLabel} · {s.date} · {s.messageCount} 次调用
                            </div>
                          </div>
                          <div className="mono" style={{ fontSize: '0.78rem', textAlign: 'right' }}>
                            <div>{formatCompactTokens(s.totalTokens)} tok · {formatUsd(s.costUsd)}</div>
                            <div style={{ color: 'var(--accent-primary)' }}>
                              命中 {formatHitRate(s.cacheMetrics.hitRate)}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : <p role="alert">无法加载该分组的明细，请重扫后再试。</p>}
          </div>
        </div>
      )}
    </dialog>
  );
}
