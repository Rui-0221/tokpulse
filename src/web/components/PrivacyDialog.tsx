import { useRef } from 'react';
import { CheckCircle, ShieldCheck, X } from '@phosphor-icons/react';
import type { PrivacyGuarantee, SourceDiagnostic } from '../../shared/types.js';
import { useDialogLightDismiss } from '../hooks/useDialogLightDismiss.js';

interface PrivacyDialogProps {
  open: boolean;
  onClose: () => void;
  guarantee: PrivacyGuarantee;
  sources: SourceDiagnostic[];
}

const GUARANTEES = [
  '零 OAuth 读取或刷新（绝不触碰 Claude/Codex/Kimi/Google 令牌）',
  '零 Cookie / 密钥库抓取（已按策略禁用 Cursor 云端爬虫与 state.vscdb 读取）',
  '零私有额度轮询（绝不调用 /api/oauth/usage 或 daily-cloudcode-pa）',
  '零进程窥探与 RPC 伪造（Antigravity 仅做只读本地 SQLite + Protobuf 解析）',
  '零 Hook / 配置注入（绝不修改任何 IDE 或 CLI 配置文件）',
  '严格 127.0.0.1 回环监听 + Host 防 DNS 重绑定 + 只读 SQLite (query_only=ON)',
];

export function PrivacyDialog({ open, onClose, guarantee, sources }: PrivacyDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useDialogLightDismiss(ref, open, onClose);

  const visibleSources = sources.filter(
    (s) => s.status === 'active' || s.status === 'policy-disabled' || s.status === 'empty',
  );

  return (
    <dialog
      ref={ref}
      className="tp-dialog"
      closedby="any"
      aria-labelledby="privacy-dialog-title"
    >
      <div className="dialog-shell">
        <div className="dialog-header">
          <div>
            <h2 id="privacy-dialog-title" className="dialog-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <ShieldCheck size={20} weight="duotone" style={{ color: 'var(--accent-primary)' }} aria-hidden="true" />
              零风控安全证明与本地数据源诊断
            </h2>
            <p className="dialog-subtitle">
              本次扫描外网请求数：{guarantee.outboundRequestsDuringScan} · 监听地址：{guarantee.boundHost} · 内置价目快照：{guarantee.pricingCatalogDate}
            </p>
          </div>
          <button type="button" className="dialog-close" onClick={onClose} aria-label="关闭窗口">
            <X size={16} weight="bold" aria-hidden="true" />
          </button>
        </div>

        <div className="dialog-body">
          <div className="guarantee-grid">
            {GUARANTEES.map((text) => (
              <div key={text} className="guarantee-item">
                <CheckCircle size={16} weight="duotone" className="guarantee-icon" aria-hidden="true" />
                <span>{text}</span>
              </div>
            ))}
          </div>

          <div>
            <h3 style={{ margin: '0 0 10px', fontSize: '0.9rem' }}>本地数据源状态</h3>
            <div className="source-list">
              {visibleSources.map((src) => {
                const tagClass =
                  src.status === 'active'
                    ? 'status-active'
                    : src.status === 'policy-disabled'
                      ? 'status-policy'
                      : 'status-empty';
                const tagText =
                  src.status === 'active'
                    ? '已接入'
                    : src.status === 'policy-disabled'
                      ? '策略禁用（防风控）'
                      : '目录为空';
                return (
                  <div key={src.id} className="source-item">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong>{src.label}</strong>
                        <span className={`status-tag ${tagClass}`}>{tagText}</span>
                      </div>
                      <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 3 }}>
                        {src.zeroRiskMethod}
                      </div>
                      {src.notes && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: 3 }}>
                          {src.notes}
                        </div>
                      )}
                    </div>
                    {src.status === 'active' && (
                      <div className="mono" style={{ fontSize: '0.76rem', textAlign: 'right', color: 'var(--text-secondary)' }}>
                        <div>{src.filesParsed} 文件 · {src.messagesExtracted.toLocaleString()} 调用</div>
                        {src.duplicatesRemoved > 0 && (
                          <div style={{ color: 'var(--accent-primary)' }}>
                            已去重 {src.duplicatesRemoved.toLocaleString()} 条
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </dialog>
  );
}
