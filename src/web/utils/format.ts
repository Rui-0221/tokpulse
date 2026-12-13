import type { AgentId } from '../../shared/types.js';
import type { PaletteChoice } from '../hooks/useTheme.js';

export function formatCompactTokens(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return Math.round(n).toLocaleString();
}

export function formatExactTokens(n: number): string {
  return Math.round(n).toLocaleString();
}

export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd === 0) return '$0.00';
  const sign = usd < 0 ? '-' : '';
  const abs = Math.abs(usd);
  if (abs >= 100) {
    return `${sign}$${abs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
  if (abs >= 0.01) return `${sign}$${abs.toFixed(3)}`;
  return `${sign}$${abs.toFixed(4)}`;
}

export function formatHitRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return 'N/A';
  return `${(rate * 100).toFixed(1)}%`;
}

export function formatReuse(mult: number | null): string {
  if (mult === null || !Number.isFinite(mult)) return '—';
  if (mult >= 100) return `${Math.round(mult)}×`;
  return `${mult.toFixed(1)}×`;
}

export function formatShare(share: number): string {
  if (!Number.isFinite(share) || share <= 0) return '0%';
  if (share < 0.001) return '<0.1%';
  return `${(share * 100).toFixed(1)}%`;
}

export function formatDeltaPct(pct: number | null): string | null {
  if (pct === null || !Number.isFinite(pct)) return null;
  const clamped = Math.max(-999, Math.min(999, pct));
  const sign = clamped > 0 ? '+' : '';
  return `${sign}${clamped.toFixed(1)}%`;
}

export function formatRelativeTime(timestampMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return new Date(timestampMs).toLocaleDateString('zh-CN');
}

/** Curated cool palette agent hues (sky / indigo / emerald / cyan / violet). */
const COOL_AGENT_COLORS: Record<AgentId, string> = {
  claude: '#8B5CF6',
  codex: '#2563EB',
  antigravity: '#0EA5E9',
  'antigravity-cli': '#06B6D4',
  opencode: '#6366F1',
  dsh: '#10B981',
  gemini: '#38BDF8',
  copilot: '#3B82F6',
  cline: '#14B8A6',
  roocode: '#A78BFA',
  kilocode: '#22D3EE',
  kimi: '#2DD4BF',
  qwen: '#60A5FA',
  pi: '#0891B2',
  omp: '#4F46E5',
  hermes: '#7DD3FC',
  openclaw: '#6366F1',
  zed: '#0284C7',
  kiro: '#38BDF8',
  zcode: '#60A5FA',
  cherrystudio: '#818CF8',
  'cursor-import': '#94A3B8',
};

/** Curated warm palette agent hues (terracotta / amber / rose / gold / sage). */
const WARM_AGENT_COLORS: Record<AgentId, string> = {
  claude: '#E11D48',
  codex: '#EA580C',
  antigravity: '#F59E0B',
  'antigravity-cli': '#D97706',
  opencode: '#B45309',
  dsh: '#10B981',
  gemini: '#FB923C',
  copilot: '#F43F5E',
  cline: '#14B8A6',
  roocode: '#EC4899',
  kilocode: '#FBBF24',
  kimi: '#34D399',
  qwen: '#FB7185',
  pi: '#EA580C',
  omp: '#C2410C',
  hermes: '#FDBA74',
  openclaw: '#F43F5E',
  zed: '#D97706',
  kiro: '#F59E0B',
  zcode: '#FB923C',
  cherrystudio: '#E11D48',
  'cursor-import': '#A8A29E',
};

export function getAgentColor(id: AgentId | null, palette: PaletteChoice = 'cool'): string {
  const map = palette === 'warm' ? WARM_AGENT_COLORS : COOL_AGENT_COLORS;
  if (!id) return palette === 'warm' ? '#F59E0B' : '#0EA5E9';
  return map[id] ?? (palette === 'warm' ? '#F59E0B' : '#0EA5E9');
}

export function getAgentGradientEnd(palette: PaletteChoice = 'cool'): string {
  return palette === 'warm' ? '#FBBF24' : '#38BDF8';
}

/** Neutralize CSV spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`). */
export function escapeCsvCell(raw: string | number): string {
  let str = String(raw);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
