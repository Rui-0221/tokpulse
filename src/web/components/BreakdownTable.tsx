import { useId, useMemo, useState } from 'react';
import {
  CaretDown,
  CaretUp,
  CaretUpDown,
  DownloadSimple,
  MagnifyingGlass,
} from '@phosphor-icons/react';
import type { BreakdownRow, GroupByStrategy } from '../../shared/types.js';
import type { PaletteChoice } from '../hooks/useTheme.js';
import {
  escapeCsvCell,
  formatCompactTokens,
  formatExactTokens,
  formatHitRate,
  formatReuse,
  formatUsd,
  getAgentColor,
} from '../utils/format.js';

interface BreakdownTableProps {
  rows: BreakdownRow[];
  days: number | 'all';
  groupBy: GroupByStrategy;
  palette: PaletteChoice;
  onChangeGroupBy: (g: GroupByStrategy) => void;
  onSelectRow: (row: BreakdownRow) => void;
}

type SortField =
  | 'client'
  | 'model'
  | 'input'
  | 'cacheRead'
  | 'cacheWrite'
  | 'output'
  | 'hitRate'
  | 'cost';

const GROUP_OPTIONS: Array<{ value: GroupByStrategy; label: string }> = [
  { value: 'client,model', label: 'Agent × 模型' },
  { value: 'client,provider,model', label: 'Agent × 厂商 × 模型' },
  { value: 'model', label: '仅按模型' },
  { value: 'workspace,model', label: '项目 × 模型' },
];

const textCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function MiniSparkline({ points }: { points: number[] }) {
  const gradient = useId();
  const max = Math.max(1, ...points);
  const w = 68;
  const h = 22;
  const step = points.length > 1 ? w / (points.length - 1) : w;
  const path = points
    .map((v, i) => {
      const x = i * step;
      const y = h - 2 - (v / max) * (h - 4);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const area = `${path} L${w},${h} L0,${h} Z`;

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: 'var(--svg-primary-1)', stopOpacity: 0.34 }} />
          <stop offset="100%" style={{ stopColor: 'var(--svg-primary-3)', stopOpacity: 0 }} />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradient})`} />
      <path
        d={path}
        fill="none"
        stroke="var(--svg-spark-stroke)"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function BreakdownTable({
  rows,
  days,
  groupBy,
  palette,
  onChangeGroupBy,
  onSelectRow,
}: BreakdownTableProps) {
  const rhythm = days === 1 ? '分时节律' : days === 'all' ? '近 14 天' : days + 'D 节律';
  const [query, setQuery] = useState('');
  const [sortField, setSortField] = useState<SortField>('cost');
  const [sortDir, setSortDir] = useState<'ascending' | 'descending'>('descending');
  const [statusMessage, setStatusMessage] = useState('');

  const handleSort = (field: SortField, label: string) => {
    const nextDir: 'ascending' | 'descending' =
      sortField === field
        ? sortDir === 'descending'
          ? 'ascending'
          : 'descending'
        : field === 'client' || field === 'model'
          ? 'ascending'
          : 'descending';
    setSortField(field);
    setSortDir(nextDir);
    setStatusMessage(`已按「${label}」${nextDir === 'ascending' ? '升序' : '降序'}排列`);
  };

  const filteredAndSorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? rows.filter(
          (r) =>
            r.modelId.toLowerCase().includes(q) ||
            r.clientLabel.toLowerCase().includes(q) ||
            r.providers.some(p => p.toLowerCase().includes(q)) ||
            r.clients.some(c => c.includes(q)) ||
            (r.workspaceLabel && r.workspaceLabel.toLowerCase().includes(q)) ||
            r.rawModels.some((m) => m.toLowerCase().includes(q)),
        )
      : [...rows];

    const mul = sortDir === 'ascending' ? 1 : -1;
    list.sort((a, b) => {
      switch (sortField) {
        case 'client': {
          const left = groupBy === 'workspace,model' ? (a.workspaceLabel ?? '') : a.clientLabel;
          const right = groupBy === 'workspace,model' ? (b.workspaceLabel ?? '') : b.clientLabel;
          return textCollator.compare(left, right) * mul || b.costUsd - a.costUsd;
        }
        case 'model':
          return textCollator.compare(a.modelId, b.modelId) * mul || b.costUsd - a.costUsd;
        case 'input':
          return (a.tokens.input - b.tokens.input) * mul;
        case 'cacheRead':
          return (a.tokens.cacheRead - b.tokens.cacheRead) * mul;
        case 'cacheWrite':
          return (a.tokens.cacheWrite - b.tokens.cacheWrite) * mul;
        case 'output':
          return (
            (a.tokens.output + a.tokens.reasoning - (b.tokens.output + b.tokens.reasoning)) * mul
          );
        case 'hitRate': {
          const av = a.cacheMetrics.hitRate ?? -1;
          const bv = b.cacheMetrics.hitRate ?? -1;
          return (av - bv) * mul;
        }
        case 'cost':
        default:
          return (a.costUsd - b.costUsd) * mul || (a.totalTokens - b.totalTokens) * mul;
      }
    });
    return list;
  }, [rows, query, sortField, sortDir, groupBy]);

  const handleExportCsv = () => {
    const headers = [
      groupBy === 'workspace,model' ? 'Workspace' : 'Agent',
      'Provider',
      'Model',
      'Fresh Input',
      'Cache Read',
      'Cache Write',
      'Output + Reasoning',
      'Total Tokens',
      'Cache Hit Rate',
      'Reuse Multiplier',
      'Cost USD',
      'Net Cache Savings USD',
      'Calls',
    ];
    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const r of filteredAndSorted) {
      lines.push(
        [
          groupBy === 'workspace,model' ? (r.workspaceLabel ?? 'Unscoped') : r.clientLabel,
          r.providers.join(' / '),
          r.modelId,
          r.tokens.input,
          r.tokens.cacheRead,
          r.tokens.cacheWrite,
          r.tokens.output + r.tokens.reasoning,
          r.totalTokens,
          r.cacheMetrics.hitRate !== null ? (r.cacheMetrics.hitRate * 100).toFixed(2) + '%' : 'N/A',
          r.cacheMetrics.reuseMultiplier !== null
            ? r.cacheMetrics.reuseMultiplier.toFixed(2) + 'x'
            : 'N/A',
          r.costUsd.toFixed(4),
          r.cacheMetrics.netCacheSavingsUsd.toFixed(4),
          r.messageCount,
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tokpulse-${days === 'all' ? 'all' : days + 'd'}-${groupBy.replace(/,/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <CaretUpDown size={12} aria-hidden="true" />;
    return sortDir === 'ascending' ? (
      <CaretUp size={12} weight="bold" aria-hidden="true" />
    ) : (
      <CaretDown size={12} weight="bold" aria-hidden="true" />
    );
  };

  const firstColLabel =
    groupBy === 'workspace,model' ? '项目' : groupBy === 'model' ? 'Agent 覆盖' : 'Agent';

  return (
    <section className="card panel-body stagger-item" aria-labelledby="breakdown-heading">
      <div className="table-toolbar">
        <div className="panel-title-group">
          <h2 id="breakdown-heading" className="panel-title">
            {GROUP_OPTIONS.find(o => o.value === groupBy)?.label}明细拆解
          </h2>
          <p className="panel-subtitle">
            共 {filteredAndSorted.length} 行 · 点击任意行查看该模型的原始 ID、{days === 1 ? '分时' : '按日'}趋势与关联会话
          </p>
        </div>

        <div className="table-search-group">
          <div className="segmented-control" role="group" aria-label="分组维度">
            {GROUP_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className="segmented-btn"
                aria-pressed={groupBy === opt.value}
                onClick={() => onChangeGroupBy(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="search-input-wrap">
            <MagnifyingGlass size={14} className="search-input-icon" aria-hidden="true" />
            <input
              type="search"
              className="search-input"
              placeholder="搜索模型 / Agent / 项目..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="筛选模型或 Agent"
            />
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={handleExportCsv}
            title="导出 CSV（已防表格公式注入）"
          >
            <DownloadSimple size={15} weight="bold" aria-hidden="true" />
            <span>CSV</span>
          </button>
        </div>
      </div>

      <div className="narrow-sort">
        <select aria-label="明细排序字段" value={sortField}
          onChange={e => handleSort(e.target.value as SortField, e.target.selectedOptions[0]!.text)}>
          {Object.entries({client:firstColLabel, model:'模型', input:'新鲜输入', cacheRead:'缓存读取',
            cacheWrite:'缓存写入', output:'输出', hitRate:'缓存命中', cost:'估算成本'}).map(([field,label]) => (
            <option key={field} value={field}>{label}</option>
          ))}
        </select>
        <button className="icon-btn" type="button" onClick={() => handleSort(sortField, '当前列')}>
          {sortDir === 'ascending' ? '升序 ↑' : '降序 ↓'}
        </button>
      </div>

      {/* Polite live region for accessible sort status announcements */}
      <div className="sr-only" role="status" aria-live="polite">
        {statusMessage}
      </div>

      <div
        className="table-region"
        tabIndex={0}
        role="region"
        aria-labelledby="breakdown-table-caption"
      >
        <table className="data-table responsive-stack">
          <caption id="breakdown-table-caption" className="sr-only">
            各 Agent 与模型的 Token 消耗、缓存读取、缓存写入、命中率及成本明细表
          </caption>
          <thead>
            <tr>
              <th
                scope="col"
                aria-sort={sortField === 'client' ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort('client', firstColLabel)}
                >
                  <span>{firstColLabel}</span>
                  {renderSortIcon('client')}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortField === 'model' ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort('model', '模型')}
                >
                  <span>模型</span>
                  {renderSortIcon('model')}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortField === 'input' ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort('input', '新鲜输入')}
                >
                  <span>新鲜输入</span>
                  {renderSortIcon('input')}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortField === 'cacheRead' ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort('cacheRead', '缓存读取')}
                >
                  <span>缓存读取</span>
                  {renderSortIcon('cacheRead')}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortField === 'cacheWrite' ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort('cacheWrite', '缓存写入')}
                >
                  <span>缓存写入</span>
                  {renderSortIcon('cacheWrite')}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortField === 'output' ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort('output', '输出')}
                >
                  <span>输出</span>
                  {renderSortIcon('output')}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={sortField === 'hitRate' ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort('hitRate', '缓存命中')}
                >
                  <span>缓存命中</span>
                  {renderSortIcon('hitRate')}
                </button>
              </th>
              <th scope="col">
                <span className="th-plain">{rhythm}</span>
              </th>
              <th
                scope="col"
                aria-sort={sortField === 'cost' ? sortDir : undefined}
              >
                <button
                  type="button"
                  className="sort-btn"
                  aria-description="Sortable"
                  onClick={() => handleSort('cost', '估算成本')}
                >
                  <span>估算成本</span>
                  {renderSortIcon('cost')}
                </button>
              </th>
            </tr>
          </thead>

          <tbody>
            {filteredAndSorted.length === 0 ? (
              <tr>
                <td colSpan={9} className="empty-state">
                  未找到匹配的 Agent / 模型记录
                </td>
              </tr>
            ) : (
              filteredAndSorted.map((row) => {
                const hit = row.cacheMetrics.hitRate;
                const hitClass =
                  hit === null
                    ? 'hit-low'
                    : hit >= 0.85
                      ? 'hit-high'
                      : hit >= 0.5
                        ? 'hit-mid'
                        : 'hit-low';

                return (
                  <tr
                    key={row.key}
                    className="clickable-row"
                    onClick={() => onSelectRow(row)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectRow(row);
                      }
                    }}
                    tabIndex={0}
                  >
                    <th scope="row">
                      {groupBy === 'workspace,model' ? (
                        <span className="agent-badge">{row.workspaceLabel ?? 'Unscoped'}</span>
                      ) : (
                        <span className="agent-badge">
                          <span
                            className="agent-chip-dot"
                            style={{
                              backgroundColor: getAgentColor(row.client ?? row.clients[0] ?? null, palette),
                            }}
                            aria-hidden="true"
                          />
                          {row.clientLabel}
                        </span>
                      )}
                    </th>

                    <td className="align-left" data-label="模型">
                      <div className="model-cell">
                        <span className="model-name">{row.modelId}</span>
                        <span className="model-sub">
                          {groupBy === 'client,provider,model'
                            ? `${row.providers.join(' / ')} · ${row.messageCount.toLocaleString()} 次调用`
                            : `${row.providers.join(' / ')} · ${row.sessionCount} 会话 · ${row.messageCount.toLocaleString()} 次`}
                        </span>
                      </div>
                    </td>

                    <td
                      className="mono"
                      data-label="新鲜输入"
                      data-value={row.tokens.input}
                      title={`${formatExactTokens(row.tokens.input)} tokens`}
                    >
                      {formatCompactTokens(row.tokens.input)}
                    </td>

                    <td
                      className="mono"
                      data-label="缓存读取"
                      data-value={row.tokens.cacheRead}
                      style={{ color: 'var(--tok-cache-read)', fontWeight: 600 }}
                      title={`${formatExactTokens(row.tokens.cacheRead)} tokens`}
                    >
                      {formatCompactTokens(row.tokens.cacheRead)}
                    </td>

                    <td
                      className="mono"
                      data-label="缓存写入"
                      data-value={row.tokens.cacheWrite}
                      title={
                        row.tokens.cacheWrite1h > 0
                          ? `总写缓存 ${formatExactTokens(row.tokens.cacheWrite)}（含 1h: ${formatExactTokens(row.tokens.cacheWrite1h)}）`
                          : `${formatExactTokens(row.tokens.cacheWrite)} tokens`
                      }
                    >
                      {row.tokens.cacheWrite > 0 ? formatCompactTokens(row.tokens.cacheWrite) : '—'}
                    </td>

                    <td
                      className="mono"
                      data-label="输出"
                      data-value={row.tokens.output + row.tokens.reasoning}
                      title={
                        row.tokens.reasoning > 0
                          ? `正文 ${formatExactTokens(row.tokens.output)} + 思考 ${formatExactTokens(row.tokens.reasoning)}`
                          : `${formatExactTokens(row.tokens.output)} tokens`
                      }
                    >
                      {formatCompactTokens(row.tokens.output + row.tokens.reasoning)}
                    </td>

                    <td data-label="缓存命中" data-value={hit ?? -1}>
                      <span className={`hit-pill ${hitClass}`}>
                        {formatHitRate(hit)}
                        {row.cacheMetrics.reuseMultiplier !== null && (
                          <span style={{ opacity: 0.78, fontWeight: 600 }}>
                            · {formatReuse(row.cacheMetrics.reuseMultiplier)}
                          </span>
                        )}
                      </span>
                    </td>

                    <td data-label={rhythm}>
                      <MiniSparkline points={row.dailySparkline} />
                    </td>

                    <td data-label="估算成本" data-value={row.costUsd}>
                      <div className="cost-cell">
                        <span className="cost-amount">
                          {row.costSource === 'unpriced' && row.costUsd === 0
                            ? '未定价'
                            : formatUsd(row.costUsd)}
                        </span>
                        {row.unpricedMessages > 0 && row.costSource !== 'unpriced' && <small>{row.unpricedMessages} 次未定价</small>}
                        {row.cacheMetrics.netCacheSavingsUsd >= 0.01 && (
                          <span className="cost-savings">
                            省 {formatUsd(row.cacheMetrics.netCacheSavingsUsd)}
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
