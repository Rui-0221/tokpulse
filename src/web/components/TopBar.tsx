import {
  ArrowsClockwise,
  MoonStars,
  ShieldCheck,
  SunHorizon,
} from '@phosphor-icons/react';
import type { PaletteChoice } from '../hooks/useTheme.js';

interface TopBarProps {
  days: number | 'all';
  onChangeDays: (days: number | 'all') => void;
  onRefresh: () => void;
  refreshing: boolean;
  onOpenPrivacy: () => void;
  effectiveTheme: 'light' | 'dark';
  onToggleTheme: () => void;
  palette: PaletteChoice;
  onChangePalette: (p: PaletteChoice) => void;
  scanDurationMs: number;
  activeAgents: number;
}

const RANGES: Array<{ value: number | 'all'; label: string }> = [
  { value: 1, label: '1D' },
  { value: 7, label: '7D' },
  { value: 30, label: '30D' },
  { value: 90, label: '90D' },
  { value: 'all', label: 'ALL' },
];

export function TopBar({
  days,
  onChangeDays,
  onRefresh,
  refreshing,
  onOpenPrivacy,
  effectiveTheme,
  onToggleTheme,
  palette,
  onChangePalette,
  scanDurationMs,
  activeAgents,
}: TopBarProps) {
  return (
    <header className="top-bar">
      <div className="brand-group">
        <div className="brand-mark" aria-hidden="true">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
            <path
              d="M3 13.5h3.6l2.4-6.8 3.6 10.6 2.8-6.4 2 2.6H21"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="brand-text">
          <h1 className="brand-title">
            <span className="brand-title-gradient">TokPulse</span>
          </h1>
          <p className="brand-subtitle">
            本地多 Agent 用量与缓存节律 · {activeAgents} 个活跃源 · {scanDurationMs}ms
          </p>
        </div>
      </div>

      <div className="top-controls">
        <div className="palette-switch" role="group" aria-label="色调主题切换">
          <button
            type="button"
            className="palette-btn"
            aria-pressed={palette === 'cool'}
            onClick={() => onChangePalette('cool')}
            title="冷色调：晴空瓷白 / 石墨冰蓝"
          >
            <span className="palette-orb palette-orb-cool" aria-hidden="true" />
            <span>冷色调</span>
          </button>
          <button
            type="button"
            className="palette-btn"
            aria-pressed={palette === 'warm'}
            onClick={() => onChangePalette('warm')}
            title="暖色调：晨光暖杏 / 炭火琥珀"
          >
            <span className="palette-orb palette-orb-warm" aria-hidden="true" />
            <span>暖色调</span>
          </button>
        </div>

        <button
          type="button"
          className="shield-pill"
          onClick={onOpenPrivacy}
          title="查看零风控架构证明与本地数据源诊断"
        >
          <span className="shield-dot" aria-hidden="true" />
          <ShieldCheck size={16} weight="duotone" aria-hidden="true" />
          <span>0 风控</span>
        </button>

        <div className="segmented-control" role="group" aria-label="时间范围">
          {RANGES.map((r) => (
            <button
              key={String(r.value)}
              type="button"
              className="segmented-btn"
              aria-pressed={days === r.value}
                title={r.value === 1 ? '本地今日 00:00 至今，环比昨日同期' : undefined}
              onClick={() => onChangeDays(r.value)}
            >
              {r.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="icon-btn"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label="重新扫描本地日志"
          title="增量重扫本地磁盘（零网络请求）"
        >
          <ArrowsClockwise
            size={15}
            weight="bold"
            className={refreshing ? 'spin-once' : undefined}
            aria-hidden="true"
          />
          <span>重扫</span>
        </button>

        <button
          type="button"
          className="icon-btn"
          onClick={onToggleTheme}
          aria-label={effectiveTheme === 'dark' ? '切换为浅色外观' : '切换为深色外观'}
          title={
            effectiveTheme === 'dark'
              ? palette === 'warm'
                ? '切换浅色外观（晨光暖杏）'
                : '切换浅色外观（晴空瓷白）'
              : palette === 'warm'
                ? '切换深色外观（炭火琥珀）'
                : '切换深色外观（石墨冰蓝）'
          }
        >
          {effectiveTheme === 'dark' ? (
            <SunHorizon size={16} weight="duotone" aria-hidden="true" />
          ) : (
            <MoonStars size={16} weight="duotone" aria-hidden="true" />
          )}
        </button>
      </div>
    </header>
  );
}
