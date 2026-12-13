import {
  AGENT_LABELS,
  emptyTokenBreakdown,
  sumTokens,
  type AgentId,
  type AgentSummary,
  type BreakdownRow,
  type CacheMetrics,
  type CostSource,
  type DashboardPayload,
  type DashboardSummary,
  type GroupByStrategy,
  type HeatmapDay,
  type HourlyBucket,
  type ModelDetailPayload,
  type PeriodDelta,
  type PrivacyGuarantee,
  type SessionSummary,
  type TimelineBucket,
  type TokenBreakdown,
  type UnifiedMessage,
} from '../shared/types.js';
import type { ScanResult } from './scanner.js';
import { toLocalDateAndHour } from './utils/paths.js';

export interface AggregationFilters {
  days?: number | 'all';
  since?: string;
  until?: string;
  clients?: AgentId[];
  groupBy?: GroupByStrategy;
}

class CacheAccumulator {
  tokens: TokenBreakdown = emptyTokenBreakdown();
  completeInput = 0;
  completeCacheRead = 0;
  completeCacheWrite = 0;
  hasIncomplete = false;
  grossReadSavingsUsd = 0;
  netCacheSavingsUsd = 0;
  costUsd = 0;
  unpricedMessages = 0;
  messageCount = 0;

  add(msg: UnifiedMessage): void {
    this.tokens.input += msg.tokens.input;
    this.tokens.output += msg.tokens.output;
    this.tokens.cacheRead += msg.tokens.cacheRead;
    this.tokens.cacheWrite += msg.tokens.cacheWrite;
    this.tokens.cacheWrite1h += msg.tokens.cacheWrite1h;
    this.tokens.reasoning += msg.tokens.reasoning;

    if (msg.cacheDataComplete) {
      this.completeInput += msg.tokens.input;
      this.completeCacheRead += msg.tokens.cacheRead;
      this.completeCacheWrite += msg.tokens.cacheWrite;
    } else {
      this.hasIncomplete = true;
    }

    this.grossReadSavingsUsd += msg.grossCacheSavingsUsd ?? 0;
    this.netCacheSavingsUsd += msg.netCacheSavingsUsd ?? 0;
    this.costUsd += msg.costUsd;
    if (msg.costSource === 'unpriced') this.unpricedMessages++;
    this.messageCount++;
  }

  toCacheMetrics(): CacheMetrics {
    const totalInput = this.tokens.input + this.tokens.cacheWrite + this.tokens.cacheRead;
    const completeTotalInput = this.completeInput + this.completeCacheWrite + this.completeCacheRead;

    // Non-contagious, symmetric guard: compute hitRate & reuseMultiplier on the exact same complete subset
    let hitRate: number | null = null;
    let reuseMultiplier: number | null = null;

    if (completeTotalInput > 0) {
      hitRate = this.completeCacheRead / completeTotalInput;
      const nonCachedInput = this.completeInput + this.completeCacheWrite;
      if (nonCachedInput > 0) {
        reuseMultiplier = completeTotalInput / nonCachedInput;
      }
    }

    return {
      totalInput,
      hitRate,
      reuseMultiplier,
      grossReadSavingsUsd: this.grossReadSavingsUsd,
      netCacheSavingsUsd: this.netCacheSavingsUsd,
      incomplete: this.hasIncomplete,
    };
  }
}

function localDateOffset(baseDate: Date, deltaDays: number): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + deltaDays);
  return toLocalDateAndHour(d.getTime()).date;
}

function parseYmd(ymd?: string): string | undefined {
  if (!ymd) return undefined;
  const trimmed = ymd.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : undefined;
}

function resolveDateRange(filters: AggregationFilters, now: Date): {
  since?: string;
  until?: string;
  prevSince?: string;
  prevUntil?: string;
  daysResolved: number | 'all';
} {
  const explicitSince = parseYmd(filters.since);
  const explicitUntil = parseYmd(filters.until);

  if (explicitSince || explicitUntil) {
    let prevSince: string | undefined;
    let prevUntil: string | undefined;
    if (explicitSince && explicitUntil) {
      const s = new Date(`${explicitSince}T00:00:00`);
      const u = new Date(`${explicitUntil}T00:00:00`);
      const spanDays = Math.max(1, Math.round((u.getTime() - s.getTime()) / 86_400_000) + 1);
      prevUntil = localDateOffset(s, -1);
      prevSince = localDateOffset(s, -spanDays);
    }
    return {
      since: explicitSince,
      until: explicitUntil,
      prevSince,
      prevUntil,
      daysResolved: explicitSince && explicitUntil ? 1 + (Date.parse(explicitUntil) - Date.parse(explicitSince)) / 86_400_000 : 'all',
    };
  }

  if (filters.days === 'all' || filters.days === undefined) {
    return { daysResolved: 'all' };
  }

  const days = Math.max(1, Math.min(3650, Math.floor(filters.days)));
  const until = localDateOffset(now, 0);
  const since = localDateOffset(now, -(days - 1));
  const prevUntil = localDateOffset(now, -days);
  const prevSince = localDateOffset(now, -(days * 2 - 1));

  return { since, until, prevSince, prevUntil, daysResolved: days };
}

function inDateRange(date: string, since?: string, until?: string): boolean {
  if (since && date < since) return false;
  if (until && date > until) return false;
  return true;
}

/** Collision-free JSON-tuple group key (never uses unescaped `:` delimiter!). */
export function buildGroupKey(msg: UnifiedMessage, groupBy: GroupByStrategy): string {
  switch (groupBy) {
    case 'client,model':
      return JSON.stringify([msg.client, msg.modelId]);
    case 'client,provider,model':
      return JSON.stringify([msg.client, msg.providerId, msg.modelId]);
    case 'model':
      return JSON.stringify([msg.modelId]);
    case 'workspace,model':
      return JSON.stringify([msg.workspaceKey ?? '__unscoped__', msg.modelId]);
  }
}

function choosePrimaryCostSource(counts: Map<CostSource, number>): CostSource {
  const priority: CostSource[] = ['provider', 'custom', 'litellm-cache', 'builtin', 'unpriced'];
  let best: CostSource = 'unpriced';
  let bestCount = -1;
  for (const src of priority) {
    const c = counts.get(src) ?? 0;
    if (c > bestCount) {
      bestCount = c;
      best = src;
    }
  }
  return best;
}

function buildRecentDateAxis(endDateStr: string, length: number): string[] {
  const end = new Date(`${endDateStr}T00:00:00`);
  const dates: string[] = [];
  for (let i = length - 1; i >= 0; i--) {
    dates.push(localDateOffset(end, -i));
  }
  return dates;
}

function buildSessions(messages: UnifiedMessage[], limit: number, withTopCost = false): SessionSummary[] {
  const bySession = new Map<
    string,
    {
      client: AgentId;
      sessionId: string;
      sessionTitle?: string;
      models: Set<string>;
      workspaceLabel?: string;
      firstSeenMs: number;
      lastSeenMs: number;
      acc: CacheAccumulator;
    }
  >();

  for (const m of messages) {
    // Key strictly by (client, sessionId) tuple to eliminate cross-agent session_id collisions
    const key = JSON.stringify([m.client, m.sessionId]);
    let entry = bySession.get(key);
    if (!entry) {
      entry = {
        client: m.client,
        sessionId: m.sessionId,
        models: new Set<string>(),
        workspaceLabel: m.workspaceLabel,
        firstSeenMs: m.timestampMs,
        lastSeenMs: m.timestampMs,
        acc: new CacheAccumulator(),
      };
      bySession.set(key, entry);
    }
    entry.sessionTitle ??= m.sessionTitle;
    entry.models.add(m.modelId);
    if (!entry.workspaceLabel && m.workspaceLabel) entry.workspaceLabel = m.workspaceLabel;
    if (m.timestampMs < entry.firstSeenMs) entry.firstSeenMs = m.timestampMs;
    if (m.timestampMs > entry.lastSeenMs) entry.lastSeenMs = m.timestampMs;
    entry.acc.add(m);
  }

  const sessions: SessionSummary[] = [];
  for (const s of bySession.values()) {
    sessions.push({
      sessionId: s.sessionId,
      sessionTitle: s.sessionTitle,
      client: s.client,
      clientLabel: AGENT_LABELS[s.client],
      models: Array.from(s.models).sort(),
      workspaceLabel: s.workspaceLabel,
      firstSeenMs: s.firstSeenMs,
      lastSeenMs: s.lastSeenMs,
      date: toLocalDateAndHour(s.lastSeenMs).date,
      tokens: { ...s.acc.tokens },
      totalTokens: sumTokens(s.acc.tokens),
      cacheMetrics: s.acc.toCacheMetrics(),
      costUsd: s.acc.costUsd,
      messageCount: s.acc.messageCount,
    });
  }

  sessions.sort((a, b) => b.lastSeenMs - a.lastSeenMs || b.totalTokens - a.totalTokens
    || a.client.localeCompare(b.client) || a.sessionId.localeCompare(b.sessionId));
  const recent = sessions.slice(0, limit);
  if (!withTopCost || sessions.length <= limit) return recent;
  const costly = sessions.sort((a,b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens).slice(0, 15);
  return [...new Set([...recent, ...costly])];
}

function buildTimeline(messages: UnifiedMessage[], since?: string, until?: string): TimelineBucket[] {
  // 24 wall-clock slots. DST gaps stay empty, both occurrences of a repeated hour add up.
  const singleDay = since !== undefined && since === until;
  const byDate = new Map<
    string,
    {
      acc: CacheAccumulator;
      byClient: Record<string, { tokens: number; costUsd: number }>;
    }
  >();

  for (const m of messages) {
    const key = singleDay ? String(m.hour) : m.date;
    let bucket = byDate.get(key);
    if (!bucket) {
      bucket = { acc: new CacheAccumulator(), byClient: {} };
      byDate.set(key, bucket);
    }
    bucket.acc.add(m);
    const c = bucket.byClient[m.client] ?? { tokens: 0, costUsd: 0 };
    c.tokens += sumTokens(m.tokens);
    c.costUsd += m.costUsd;
    bucket.byClient[m.client] = c;
  }

  // Fill continuous day axis when range is bounded (<= 120 days) so rhythm chart never shows jagged gaps
  let dates: string[];
  if (singleDay) {
    dates = Array.from({length: 24}, (_, hour) => String(hour));
  } else if (since && until) {
    const start = new Date(`${since}T00:00:00`);
    const end = new Date(`${until}T00:00:00`);
    const span = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
    if (span >= 1 && span <= 120) {
      dates = [];
      for (let i = 0; i < span; i++) {
        dates.push(localDateOffset(start, i));
      }
    } else {
      dates = Array.from(byDate.keys()).sort();
    }
  } else {
    dates = Array.from(byDate.keys()).sort();
  }

  return dates.map((key) => {
    const b = byDate.get(key);
    const time = singleDay ? {date: since, hour: Number(key)} : {date: key};
    if (!b) {
      return {
        ...time,
        input: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        reasoning: 0,
        totalTokens: 0,
        costUsd: 0,
        cacheHitRate: null,
        messageCount: 0,
        byClient: {},
      };
    }
    const cm = b.acc.toCacheMetrics();
    return {
      ...time,
      input: b.acc.tokens.input,
      cacheRead: b.acc.tokens.cacheRead,
      cacheWrite: b.acc.tokens.cacheWrite,
      output: b.acc.tokens.output,
      reasoning: b.acc.tokens.reasoning,
      totalTokens: sumTokens(b.acc.tokens),
      costUsd: b.acc.costUsd,
      cacheHitRate: cm.hitRate,
      messageCount: b.acc.messageCount,
      byClient: b.byClient,
    };
  });
}

function buildHeatmap(messagesForClientFilter: UnifiedMessage[], today: Date): HeatmapDay[] {
  const daysBack = 364;
  const startStr = localDateOffset(today, -daysBack);
  const endStr = localDateOffset(today, 0);

  const byDate = new Map<string, CacheAccumulator>();
  for (const m of messagesForClientFilter) {
    if (m.date < startStr || m.date > endStr) continue;
    let acc = byDate.get(m.date);
    if (!acc) {
      acc = new CacheAccumulator();
      byDate.set(m.date, acc);
    }
    acc.add(m);
  }

  const nonZeroTotals: number[] = [];
  for (const acc of byDate.values()) {
    const t = sumTokens(acc.tokens);
    if (t > 0) nonZeroTotals.push(t);
  }
  nonZeroTotals.sort((a, b) => a - b);

  const quantile = (q: number): number => {
    if (nonZeroTotals.length === 0) return 0;
    const idx = Math.min(nonZeroTotals.length - 1, Math.floor(nonZeroTotals.length * q));
    return nonZeroTotals[idx] ?? 0;
  };

  const q25 = quantile(0.25);
  const q50 = quantile(0.5);
  const q75 = quantile(0.75);

  const result: HeatmapDay[] = [];
  for (let offset = -daysBack; offset <= 0; offset++) {
    const date = localDateOffset(today, offset);
    const acc = byDate.get(date);
    const tokens = acc ? sumTokens(acc.tokens) : 0;
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (tokens > 0) {
      if (tokens <= q25) level = 1;
      else if (tokens <= q50) level = 2;
      else if (tokens <= q75) level = 3;
      else level = 4;
    }
    result.push({
      date,
      tokens,
      costUsd: acc ? acc.costUsd : 0,
      messages: acc ? acc.messageCount : 0,
      cacheHitRate: acc ? acc.toCacheMetrics().hitRate : null,
      level,
    });
  }
  return result;
}

export function aggregateDashboard(
  scan: ScanResult,
  filters: AggregationFilters = {},
  boundHost = '127.0.0.1',
): DashboardPayload {
  const groupBy: GroupByStrategy = filters.groupBy ?? 'client,model';
  const selectedClients = (filters.clients ?? []).filter(Boolean);
  const selectedSet = new Set<AgentId>(selectedClients);
  const now = new Date();
  const { since, until, prevSince, prevUntil, daysResolved } = resolveDateRange(filters, now);
  const singleDay = since !== undefined && since === until;
  // Local today through this instant vs yesterday through the same clock time.
  const compareClock = singleDay && since === localDateOffset(now, 0);
  const clockMs = (d: Date) => ((d.getHours() * 60 + d.getMinutes()) * 60 + d.getSeconds()) * 1000 + d.getMilliseconds();

  // Messages matching the date window (used to populate availableClients pills accurately)
  const dateFiltered = scan.messages.filter((m) => m.timestampMs <= now.getTime() && inDateRange(m.date, since, until));

  const availableCounts = new Map<AgentId, number>();
  for (const m of dateFiltered) {
    availableCounts.set(m.client, (availableCounts.get(m.client) ?? 0) + 1);
  }
  for (const id of selectedSet) if (!availableCounts.has(id)) availableCounts.set(id, 0);
  const availableClients = Array.from(availableCounts.entries())
    .map(([id, messages]) => ({ id, label: AGENT_LABELS[id], messages }))
    .sort((a, b) => b.messages - a.messages || a.id.localeCompare(b.id));

  // Messages matching client filter across all dates (for 365-day heatmap & previous period delta)
  const clientFilteredAllDates =
    selectedSet.size > 0
      ? scan.messages.filter((m) => selectedSet.has(m.client))
      : scan.messages;

  // Primary active subset (both date + client filters)
  const active =
    selectedSet.size > 0
      ? dateFiltered.filter((m) => selectedSet.has(m.client))
      : dateFiltered;

  // Grand summary
  const grandAcc = new CacheAccumulator();
  const activeSessions = new Set<string>();
  const activeDaysSet = new Set<string>();
  const activeAgentsSet = new Set<AgentId>();
  const activeModelsSet = new Set<string>();

  for (const m of active) {
    grandAcc.add(m);
    activeSessions.add(JSON.stringify([m.client, m.sessionId]));
    activeDaysSet.add(m.date);
    activeAgentsSet.add(m.client);
    activeModelsSet.add(m.modelId);
  }

  const grandTotalTokens = sumTokens(grandAcc.tokens);
  const grandCacheMetrics = grandAcc.toCacheMetrics();

  // Previous-period comparison delta
  let previousPeriodDelta: PeriodDelta | null = null;
  if (prevSince && prevUntil) {
    const prevMessages = clientFilteredAllDates.filter((m) => inDateRange(m.date, prevSince, prevUntil)
      && m.timestampMs <= now.getTime() && (!compareClock || clockMs(new Date(m.timestampMs)) <= clockMs(now)));
    if (prevMessages.length > 0) {
      const prevAcc = new CacheAccumulator();
      for (const m of prevMessages) prevAcc.add(m);
      const prevTokens = sumTokens(prevAcc.tokens);
      const prevCache = prevAcc.toCacheMetrics();
      previousPeriodDelta = {
        savingsUsdDiff: grandCacheMetrics.netCacheSavingsUsd - prevCache.netCacheSavingsUsd,
        callsDiff: grandAcc.messageCount - prevAcc.messageCount,
        sessionsDiff: activeSessions.size - new Set(prevMessages.map(m => JSON.stringify([m.client, m.sessionId]))).size,
        agentsDiff: activeAgentsSet.size - new Set(prevMessages.map(m => m.client)).size,
        modelsDiff: activeModelsSet.size - new Set(prevMessages.map(m => m.modelId)).size,
        reuseDiff: grandCacheMetrics.reuseMultiplier !== null && prevCache.reuseMultiplier !== null
          ? grandCacheMetrics.reuseMultiplier - prevCache.reuseMultiplier : null,
        tokensPct: prevTokens > 0 ? ((grandTotalTokens - prevTokens) / prevTokens) * 100 : null,
        costPct: prevAcc.costUsd > 0 ? ((grandAcc.costUsd - prevAcc.costUsd) / prevAcc.costUsd) * 100 : null,
        hitRateDiff:
          grandCacheMetrics.hitRate !== null && prevCache.hitRate !== null
            ? (grandCacheMetrics.hitRate - prevCache.hitRate) * 100
            : null,
      };
    }
  }

  const summary: DashboardSummary = {
    totalTokens: grandTotalTokens,
    tokens: { ...grandAcc.tokens },
    totalCostUsd: grandAcc.costUsd,
    unpricedMessages: grandAcc.unpricedMessages,
    messageCount: grandAcc.messageCount,
    sessionCount: activeSessions.size,
    activeDays: activeDaysSet.size,
    activeAgents: activeAgentsSet.size,
    activeModels: activeModelsSet.size,
    cacheMetrics: grandCacheMetrics,
    previousPeriodDelta,
  };

  // Agent summaries
  const agentMap = new Map<
    AgentId,
    {
      acc: CacheAccumulator;
      sessions: Set<string>;
      modelTokens: Map<string, number>;
    }
  >();
  for (const m of active) {
    let entry = agentMap.get(m.client);
    if (!entry) {
      entry = {
        acc: new CacheAccumulator(),
        sessions: new Set<string>(),
        modelTokens: new Map<string, number>(),
      };
      agentMap.set(m.client, entry);
    }
    entry.acc.add(m);
    entry.sessions.add(m.sessionId);
    entry.modelTokens.set(m.modelId, (entry.modelTokens.get(m.modelId) ?? 0) + sumTokens(m.tokens));
  }

  const agents: AgentSummary[] = [];
  for (const [id, entry] of agentMap.entries()) {
    const totalTokens = sumTokens(entry.acc.tokens);
    const topModels = Array.from(entry.modelTokens.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([model]) => model);

    agents.push({
      id,
      label: AGENT_LABELS[id],
      tokens: { ...entry.acc.tokens },
      totalTokens,
      costUsd: entry.acc.costUsd,
      cacheMetrics: entry.acc.toCacheMetrics(),
      messageCount: entry.acc.messageCount,
      sessionCount: entry.sessions.size,
      modelCount: entry.modelTokens.size,
      topModels,
      shareOfCost: grandAcc.costUsd > 0 ? entry.acc.costUsd / grandAcc.costUsd : 0,
      shareOfTokens: grandTotalTokens > 0 ? totalTokens / grandTotalTokens : 0,
    });
  }
  agents.sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens || a.id.localeCompare(b.id));

  // Breakdown rows grouped by selected strategy
  const sparkEndDate =
    until ?? (active.length > 0 ? active[active.length - 1]!.date : toLocalDateAndHour(Date.now()).date);
  const sparkAxis = singleDay ? Array.from({length: 24}, (_, i) => String(i))
    : buildRecentDateAxis(sparkEndDate, daysResolved === 'all' ? 14 : Math.min(daysResolved, 90));
  const sparkIndex = new Map<string, number>(sparkAxis.map((d, i) => [d, i]));

  const rowMap = new Map<
    string,
    {
      client: AgentId | null;
      clients: Set<AgentId>;
      providers: Set<string>;
      modelId: string;
      rawModels: Set<string>;
      workspaceLabel?: string;
      acc: CacheAccumulator;
      costSources: Map<CostSource, number>;
      pricingMatchedKey?: string;
      sessions: Set<string>;
      sparkline: number[];
    }
  >();

  for (const m of active) {
    const key = buildGroupKey(m, groupBy);
    let r = rowMap.get(key);
    if (!r) {
      r = {
        client: groupBy === 'client,model' || groupBy === 'client,provider,model' ? m.client : null,
        clients: new Set<AgentId>(),
        providers: new Set<string>(),
        modelId: m.modelId,
        rawModels: new Set<string>(),
        workspaceLabel:
          groupBy === 'workspace,model' ? (m.workspaceLabel ?? 'Unscoped') : undefined,
        acc: new CacheAccumulator(),
        costSources: new Map<CostSource, number>(),
        pricingMatchedKey: m.pricingMatchedKey,
        sessions: new Set<string>(),
        sparkline: new Array<number>(sparkAxis.length).fill(0),
      };
      rowMap.set(key, r);
    }
    r.clients.add(m.client);
    r.providers.add(m.providerId);
    r.rawModels.add(m.rawModelId);
    r.acc.add(m);
    r.costSources.set(m.costSource, (r.costSources.get(m.costSource) ?? 0) + 1);
    if (!r.pricingMatchedKey && m.pricingMatchedKey) r.pricingMatchedKey = m.pricingMatchedKey;
    r.sessions.add(JSON.stringify([m.client, m.sessionId]));

    const si = sparkIndex.get(singleDay ? String(m.hour) : m.date);
    if (si !== undefined) {
      r.sparkline[si] = (r.sparkline[si] ?? 0) + sumTokens(m.tokens);
    }
  }

  const rows: BreakdownRow[] = [];
  for (const [key, r] of rowMap.entries()) {
    const totalTokens = sumTokens(r.acc.tokens);
    const clientsArr = Array.from(r.clients).sort();
    const providersArr = Array.from(r.providers).sort();
    const clientLabel =
      r.client !== null
        ? AGENT_LABELS[r.client]
        : clientsArr.length === 1 && clientsArr[0]
          ? AGENT_LABELS[clientsArr[0]]
          : `${clientsArr.length} Agents`;

    rows.push({
      key,
      client: r.client,
      clients: clientsArr,
      clientLabel,
      providerId: providersArr[0] ?? 'unknown',
      providers: providersArr,
      modelId: r.modelId,
      rawModels: Array.from(r.rawModels).sort(),
      workspaceLabel: r.workspaceLabel,
      tokens: { ...r.acc.tokens },
      totalTokens,
      cacheMetrics: r.acc.toCacheMetrics(),
      costUsd: r.acc.costUsd,
      costSource: choosePrimaryCostSource(r.costSources),
      pricingMatchedKey: r.pricingMatchedKey,
      unpricedMessages: r.acc.unpricedMessages,
      messageCount: r.acc.messageCount,
      sessionCount: r.sessions.size,
      shareOfCost: grandAcc.costUsd > 0 ? r.acc.costUsd / grandAcc.costUsd : 0,
      shareOfTokens: grandTotalTokens > 0 ? totalTokens / grandTotalTokens : 0,
      dailySparkline: r.sparkline,
    });
  }

  rows.sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens || a.key.localeCompare(b.key));

  // Timeline
  const timeline = buildTimeline(active, since, until);

  // 24-hour circadian rhythm
  const hourlyAccs = Array.from({ length: 24 }, () => new CacheAccumulator());
  for (const m of active) {
    const bucket = hourlyAccs[m.hour];
    if (bucket) {
      bucket.add(m);
    }
  }
  const hourly: HourlyBucket[] = hourlyAccs.map((acc, hour) => ({
    hour,
    tokens: sumTokens(acc.tokens),
    costUsd: acc.costUsd,
    messages: acc.messageCount,
    cacheHitRate: acc.toCacheMetrics().hitRate,
  }));

  // 365-day oceanic heatmap
  const peak = Math.max(1, ...hourly.map(h => h.tokens));
  const heatmap = singleDay
    ? hourly.map((h): HeatmapDay => ({...h, date: since, level: Math.ceil(4 * h.tokens / peak) as HeatmapDay['level']}))
    : buildHeatmap(clientFilteredAllDates.filter(m => m.timestampMs <= now.getTime()), now);

  // Recent / heavy sessions
  const sessions = buildSessions(active, 100, true);

  const privacyGuarantee: PrivacyGuarantee = {
    localOnly: true,
    zeroOAuth: true,
    zeroCookies: true,
    zeroQuotaPolling: true,
    zeroHooksModified: true,
    zeroTelemetry: true,
    outboundRequestsDuringScan: 0,
    boundHost,
    pricingCatalogDate: scan.pricingSnapshotDate,
    pricingCatalogSource: scan.pricingSnapshotSource,
  };

  return {
    generatedAt: now.toISOString(),
    scanDurationMs: scan.scanDurationMs,
    cacheHitFiles: scan.cacheHitFiles,
    reparsedFiles: scan.reparsedFiles,
    privacyGuarantee,
    filters: {
      granularity: singleDay ? 'hour' : 'day',
      days: daysResolved,
      since,
      until,
      clients: selectedClients,
      groupBy,
    },
    availableClients,
    summary,
    agents,
    rows,
    timeline,
    hourly,
    heatmap,
    sessions,
    sources: scan.sources,
  };
}

export function getModelDetail(
  scan: ScanResult,
  filters: AggregationFilters,
  rowKey: string,
  payload = aggregateDashboard(scan, filters),
): ModelDetailPayload | null {
  const row = payload.rows.find((r) => r.key === rowKey);
  if (!row) return null;

  const groupBy: GroupByStrategy = filters.groupBy ?? 'client,model';
  const selectedSet = new Set<AgentId>((filters.clients ?? []).filter(Boolean));
  const { since, until } = payload.filters;
  const cutoff = Date.parse(payload.generatedAt);

  const matched = scan.messages.filter((m) => {
    if (m.timestampMs > cutoff || !inDateRange(m.date, since, until)) return false;
    if (selectedSet.size > 0 && !selectedSet.has(m.client)) return false;
    return buildGroupKey(m, groupBy) === rowKey;
  });

  const rawMap = new Map<string, { count: number; tokens: number; costUsd: number }>();
  for (const m of matched) {
    const cur = rawMap.get(m.rawModelId) ?? { count: 0, tokens: 0, costUsd: 0 };
    cur.count += 1;
    cur.tokens += sumTokens(m.tokens);
    cur.costUsd += m.costUsd;
    rawMap.set(m.rawModelId, cur);
  }

  const rawModelCounts = Array.from(rawMap.entries())
    .map(([rawModelId, stats]) => ({ rawModelId, ...stats }))
    .sort((a, b) => b.tokens - a.tokens);

  return {
    row,
    dailyBreakdown: buildTimeline(matched, since, until),
    sessions: buildSessions(matched, 30),
    rawModelCounts,
  };
}
