import { useCallback, useEffect, useState } from 'react';
import type {
  AgentId,
  BreakdownRow,
  DashboardPayload,
  GroupByStrategy,
} from '../shared/types.js';
import { AgentFilterRail } from './components/AgentFilterRail.js';
import { BreakdownTable } from './components/BreakdownTable.js';
import { CacheEconomicsCard } from './components/CacheEconomicsCard.js';
import { CadenceChart } from './components/CadenceChart.js';
import { KpiStrip } from './components/KpiStrip.js';
import { ModelDetailDialog } from './components/ModelDetailDialog.js';
import { OceanicHeatmap } from './components/OceanicHeatmap.js';
import { PrivacyDialog } from './components/PrivacyDialog.js';
import { SessionsCard } from './components/SessionsCard.js';
import { TopBar } from './components/TopBar.js';
import { useTheme } from './hooks/useTheme.js';

export function App() {
  const { effective, toggleTheme, palette, setPalette } = useTheme();
  const [days, setDays] = useState<number | 'all'>(30);
  const [clients, setClients] = useState<AgentId[]>([]);
  const [groupBy, setGroupBy] = useState<GroupByStrategy>('client,model');

  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [selectedRow, setSelectedRow] = useState<BreakdownRow | null>(null);

  const fetchDashboard = useCallback(
    async (opts?: { forceRescan?: boolean; signal?: AbortSignal }) => {
      const params = new URLSearchParams({
        days: String(days),
        groupBy,
      });
      if (clients.length > 0) params.set('clients', clients.join(','));

      const endpoint = opts?.forceRescan ? '/api/refresh' : '/api/dashboard';
      const method = opts?.forceRescan ? 'POST' : 'GET';

      if (opts?.forceRescan) setRefreshing(true);
      else setLoading((prev) => prev || !data);
      setError(null);

      try {
        const res = await fetch(`${endpoint}?${params.toString()}`, {
          method,
          signal: opts?.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as DashboardPayload;
        if (!opts?.signal?.aborted) {
          setData(json);
          setLoading(false);
          setRefreshing(false);
        }
      } catch (err) {
        if (opts?.signal?.aborted) return;
        setError(err instanceof Error ? err.message : '加载本地用量数据失败');
        setLoading(false);
        setRefreshing(false);
      }
    },
    [days, clients, groupBy],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchDashboard({ signal: controller.signal });
    return () => controller.abort();
  }, [fetchDashboard]);

  // Follows modern-web-guidance `dynamic-sibling-animations`:
  // Populate `--sibling-index` fallback ONLY when CSS `sibling-index()` is unsupported
  useEffect(() => {
    if (
      typeof CSS !== 'undefined' &&
      CSS.supports('animation-delay: calc(sibling-index() * 0.1s)')
    ) {
      return;
    }
    const items = document.querySelectorAll<HTMLElement>('.stagger-item');
    items.forEach((el, idx) => {
      el.style.setProperty('--sibling-index', String(idx + 1));
    });
  }, [data]);

  const handleToggleClient = (id: AgentId) => {
    setClients((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="app-shell">
      <TopBar
        days={days}
        onChangeDays={setDays}
        onRefresh={() => void fetchDashboard({ forceRescan: true })}
        refreshing={refreshing}
        onOpenPrivacy={() => setPrivacyOpen(true)}
        effectiveTheme={effective}
        onToggleTheme={toggleTheme}
        palette={palette}
        onChangePalette={setPalette}
        scanDurationMs={data?.scanDurationMs ?? 0}
        activeAgents={data?.summary.activeAgents ?? 0}
      />

      {error ? (
        <main className="card panel-body" role="alert">
          <h2 className="panel-title">无法连接本地 TokPulse 服务</h2>
          <p className="panel-subtitle">{error}</p>
          <div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => void fetchDashboard({ forceRescan: true })}
            >
              重试连接
            </button>
          </div>
        </main>
      ) : loading && !data ? (
        <main className="card empty-state" aria-busy="true">
          正在以零风控模式只读扫描本地 Agent 日志…
        </main>
      ) : data ? (
        <main style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <AgentFilterRail
            availableClients={data.availableClients}
            selectedClients={clients}
            palette={palette}
            onToggleClient={handleToggleClient}
            onClearClients={() => setClients([])}
          />

          <KpiStrip summary={data.summary} />

          <div className="analytics-grid">
            <CadenceChart timeline={data.timeline} hourly={data.hourly} />
            <CacheEconomicsCard summary={data.summary} agents={data.agents} palette={palette} />
          </div>

          <BreakdownTable
            rows={data.rows}
            groupBy={groupBy}
            palette={palette}
            onChangeGroupBy={setGroupBy}
            onSelectRow={setSelectedRow}
          />

          <div className="bottom-grid">
            <OceanicHeatmap days={data.heatmap} />
            <SessionsCard sessions={data.sessions} palette={palette} />
          </div>

          <footer className="app-footer">
            <span>
              TokPulse · 100% 本地只读解析 · 零 OAuth / 零 Cookie / 零配额轮询 · 缓存命中{' '}
              {data.cacheHitFiles} 文件，重解析 {data.reparsedFiles} 文件
            </span>
            <span className="mono">
              价目快照 {data.privacyGuarantee.pricingCatalogDate} · 生成于{' '}
              {new Date(data.generatedAt).toLocaleTimeString('zh-CN')}
            </span>
          </footer>

          <PrivacyDialog
            open={privacyOpen}
            onClose={() => setPrivacyOpen(false)}
            guarantee={data.privacyGuarantee}
            sources={data.sources}
          />

          <ModelDetailDialog
            row={selectedRow}
            days={days}
            clients={clients}
            groupBy={groupBy}
            palette={palette}
            onClose={() => setSelectedRow(null)}
          />
        </main>
      ) : null}
    </div>
  );
}
