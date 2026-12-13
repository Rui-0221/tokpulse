import { afterEach, expect, it, vi } from 'vitest';
import { aggregateDashboard, getModelDetail } from '../src/server/aggregator.js';
import type { ScanResult } from '../src/server/scanner.js';
import type { UnifiedMessage } from '../src/shared/types.js';
import { toLocalDateAndHour } from '../src/server/utils/paths.js';

function message(when: string, input: number, overrides: Partial<UnifiedMessage> = {}): UnifiedMessage {
  const timestampMs = Date.parse(when);
  return {
    client: 'codex', sessionId: 'shared', modelId: 'demo', rawModelId: 'D', providerId: 'demo',
    timestampMs, ...toLocalDateAndHour(timestampMs), workspaceLabel: 'demo', workspaceKey: 'demo',
    tokens: { input, output: 1, reasoning: 1, cacheWrite: 2, cacheWrite1h: 1, cacheRead: 6 },
    cacheDataComplete: true, costUsd: input, costSource: 'provider', netCacheSavingsUsd: 0.25, ...overrides,
  };
}
function scan(...messages: UnifiedMessage[]): ScanResult {
  return { messages, sources: [], scanDurationMs: 1, cacheHitFiles: 0, reparsedFiles: 1,
    pricingSnapshotDate: '', pricingSnapshotSource: '' };
}
afterEach(() => vi.useRealTimers());

it('1D uses local midnight through now vs yesterday through the same clock time in every view', () => {
  vi.useFakeTimers().setSystemTime(new Date('2026-03-01T12:30:00'));
  const data = scan(
    message('2026-02-28T12:30:00', 10),
    message('2026-02-28T12:30:00.001', 999),
    message('2026-03-01T00:00:00', 2),
    message('2026-03-01T12:30:00', 8),
    message('2026-03-01T12:30:00.001', 999),
    message('2026-03-01T09:00:00', 999, { client: 'claude' }),
  );
  for (const groupBy of ['client,model','client,provider,model','model','workspace,model'] as const) {
    const filters = { days: 1, clients: ['codex' as const], groupBy };
    const d = aggregateDashboard(data, filters);
    expect(d.summary).toMatchObject({ totalTokens: 30, messageCount: 2, sessionCount: 1, activeDays: 1,
      activeAgents: 1, activeModels: 1, totalCostUsd: 10, cacheMetrics: { netCacheSavingsUsd: .5,
        hitRate: 12 / 26, reuseMultiplier: 26 / 14 }, previousPeriodDelta: { tokensPct: 50, costPct: 0 } });
    expect(d.summary.previousPeriodDelta).toMatchObject({savingsUsdDiff:.25, callsDiff:1,
      sessionsDiff:0, agentsDiff:0, modelsDiff:0});
    expect(d.summary.previousPeriodDelta?.reuseDiff).toBeCloseTo(26/14-18/12);
    expect(d.summary.previousPeriodDelta?.hitRateDiff).toBeCloseTo(12.82051282);
    expect(d.availableClients.map(a => a.messages)).toEqual([2, 1]);
    expect(d.agents[0]?.shareOfTokens).toBe(1);
    expect(d.timeline).toHaveLength(24);
    expect(d.timeline[0]).toMatchObject({date: '2026-03-01', hour: 0, totalTokens: 12, cacheHitRate: .6});
    expect(d.timeline[12]).toMatchObject({hour: 12, costUsd: 8, totalTokens: 18});
    expect(d.timeline[13]?.cacheHitRate).toBeNull();
    expect(d.rows[0]?.dailySparkline).toEqual(d.timeline.map(t => t.totalTokens));
    expect(d.heatmap.map(h => h.tokens)).toEqual(d.hourly.map(h => h.tokens));
    const detail = getModelDetail(data, filters, d.rows[0]!.key)!;
    expect(detail.dailyBreakdown).toEqual(d.timeline);
    expect(detail.sessions).toEqual(d.sessions);
    expect(detail.row).toEqual(d.rows[0]);
  }
});

it('zero fills an empty 1D, keeps 7/30/90 daily axes and shows selected inactive agents', () => {
  for (const days of [1,7,30,90]) {
    const d = aggregateDashboard(scan(), { days, clients: ['claude'] });
    expect(d.summary.previousPeriodDelta).toBeNull();
    expect(d.timeline).toHaveLength(days === 1 ? 24 : days);
    expect(d.availableClients[0]?.messages).toBe(0);
  }
});

it('includes high-cost sessions outside the 100 most recent; stable ties', () => {
  const data = scan(message('2025-01-01', 900), ...Array.from({length: 101}, (_, i) =>
    message('2025-02-01', 1, {sessionId: String(101-i)})));
  const d = aggregateDashboard(data, {days:'all'});
  expect(d.sessions[0]?.sessionId).toBe('1');
  expect(d.sessions.some(s => s.costUsd === 900)).toBe(true);
});

it('operates over local civil days at winter/summer transitions and excludes midnight outside the day', () => {
  for (const [day,last,next] of [['2026-03-08','2026-03-07','2026-03-09'],['2026-11-01','2026-10-31','2026-11-02']]) {
    vi.useFakeTimers().setSystemTime(new Date(next+'T12:00:00'));
    const d=aggregateDashboard(scan(message(last+'T23:59:59.999',99),message(day+'T00:00:00',5),
      message(day+'T23:59:59.999',10),message(next+'T00:00:00',99)), {since:day,until:day});
    expect(d.timeline).toHaveLength(24);
    expect(d.summary.totalTokens).toBe(35);
    expect(d.timeline[23]?.totalTokens).toBe(20);
    expect(d.timeline[0]?.totalTokens).toBe(15);
    expect(d.summary.previousPeriodDelta?.tokensPct).toBeCloseTo(-67.889908);
    vi.useRealTimers();
  }
});
