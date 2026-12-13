export type AgentId =
  | 'claude'
  | 'codex'
  | 'antigravity'
  | 'antigravity-cli'
  | 'opencode'
  | 'dsh'
  | 'gemini'
  | 'copilot'
  | 'cline'
  | 'roocode'
  | 'kilocode'
  | 'kimi'
  | 'qwen'
  | 'pi'
  | 'omp'
  | 'hermes'
  | 'openclaw'
  | 'zed'
  | 'kiro'
  | 'zcode'
  | 'cherrystudio'
  | 'cursor-import';

export type CostSource =
  | 'provider'
  | 'custom'
  | 'litellm-cache'
  | 'builtin'
  | 'unpriced';

export type GroupByStrategy =
  | 'client,model'
  | 'client,provider,model'
  | 'model'
  | 'workspace,model';

export interface TokenBreakdown {
  /** Non-cached fresh input tokens (exclusive of cacheRead and cacheWrite). */
  input: number;
  /** Completion text output tokens (exclusive of reasoning tokens). */
  output: number;
  /** Prompt cache read / cached input tokens. */
  cacheRead: number;
  /** Total prompt cache write / creation tokens (5m + 1h). */
  cacheWrite: number;
  /** 1-hour ephemeral cache creation subset of cacheWrite. */
  cacheWrite1h: number;
  /** Reasoning / thinking output tokens (billed at output rate, separated so total never double-counts). */
  reasoning: number;
}

export interface CacheMetrics {
  /** input + cacheWrite + cacheRead */
  totalInput: number;
  /** cacheRead / totalInput in [0, 1], or null when cache telemetry is incomplete or totalInput === 0 */
  hitRate: number | null;
  /** totalInput / (input + cacheWrite), e.g., 8.5x context reuse, or null if denominator <= 0 */
  reuseMultiplier: number | null;
  /** Gross USD saved from cacheRead discount compared to paying fresh input rate */
  grossReadSavingsUsd: number;
  /** Net USD saved after subtracting cacheWrite creation surcharge over fresh input rate */
  netCacheSavingsUsd: number;
  /** True when at least one contributing record lacks reliable cache counters */
  incomplete: boolean;
}

export interface UnifiedMessage {
  client: AgentId;
  modelId: string;
  rawModelId: string;
  providerId: string;
  sessionId: string;
  sessionTitle?: string;
  timestampMs: number;
  date: string;
  hour: number;
  tokens: TokenBreakdown;
  cacheDataComplete: boolean;
  costUsd: number;
  costSource: CostSource;
  pricingMatchedKey?: string;
  /** Estimated gross cache read savings for this call (USD) */
  grossCacheSavingsUsd?: number;
  /** Estimated net cache savings after write surcharge for this call (USD) */
  netCacheSavingsUsd?: number;
  agentRole?: string;
  workspaceKey?: string;
  workspaceLabel?: string;
  dedupKey?: string;
}

export interface AgentSummary {
  id: AgentId;
  label: string;
  tokens: TokenBreakdown;
  totalTokens: number;
  costUsd: number;
  cacheMetrics: CacheMetrics;
  messageCount: number;
  sessionCount: number;
  modelCount: number;
  topModels: string[];
  shareOfCost: number;
  shareOfTokens: number;
}

export interface BreakdownRow {
  key: string;
  client: AgentId | null;
  clients: AgentId[];
  clientLabel: string;
  providerId: string;
  providers: string[];
  modelId: string;
  rawModels: string[];
  workspaceLabel?: string;
  tokens: TokenBreakdown;
  totalTokens: number;
  cacheMetrics: CacheMetrics;
  costUsd: number;
  costSource: CostSource;
  pricingMatchedKey?: string;
  unpricedMessages: number;
  messageCount: number;
  sessionCount: number;
  shareOfCost: number;
  shareOfTokens: number;
  dailySparkline: number[];
}

export interface TimelineBucket {
  /** Local wall-clock hour on a single-day axis, absent for daily buckets. */
  hour?: number;
  date: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
  totalTokens: number;
  costUsd: number;
  cacheHitRate: number | null;
  messageCount: number;
  byClient: Record<string, { tokens: number; costUsd: number }>;
}

export interface HourlyBucket {
  hour: number;
  tokens: number;
  costUsd: number;
  messages: number;
  cacheHitRate: number | null;
}

export interface HeatmapDay {
  hour?: number;
  date: string;
  tokens: number;
  costUsd: number;
  messages: number;
  cacheHitRate: number | null;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface SessionSummary {
  sessionId: string;
  sessionTitle?: string;
  client: AgentId;
  clientLabel: string;
  models: string[];
  workspaceLabel?: string;
  firstSeenMs: number;
  lastSeenMs: number;
  date: string;
  tokens: TokenBreakdown;
  totalTokens: number;
  cacheMetrics: CacheMetrics;
  costUsd: number;
  messageCount: number;
}

export interface SourceDiagnostic {
  id: AgentId | 'cursor';
  label: string;
  status: 'active' | 'empty' | 'not-found' | 'policy-disabled';
  pathsScanned: string[];
  filesFound: number;
  filesParsed: number;
  filesSkipped: number;
  messagesExtracted: number;
  duplicatesRemoved: number;
  zeroRiskMethod: string;
  notes?: string;
}

export interface PeriodDelta {
  savingsUsdDiff: number;
  callsDiff: number;
  sessionsDiff: number;
  agentsDiff: number;
  modelsDiff: number;
  reuseDiff: number | null;
  tokensPct: number | null;
  costPct: number | null;
  hitRateDiff: number | null;
}

export interface DashboardSummary {
  totalTokens: number;
  tokens: TokenBreakdown;
  totalCostUsd: number;
  unpricedMessages: number;
  messageCount: number;
  sessionCount: number;
  activeDays: number;
  activeAgents: number;
  activeModels: number;
  cacheMetrics: CacheMetrics;
  previousPeriodDelta: PeriodDelta | null;
}

export interface PrivacyGuarantee {
  localOnly: true;
  zeroOAuth: true;
  zeroCookies: true;
  zeroQuotaPolling: true;
  zeroHooksModified: true;
  zeroTelemetry: true;
  outboundRequestsDuringScan: 0;
  boundHost: string;
  pricingCatalogDate: string;
  pricingCatalogSource: string;
}

export interface DashboardPayload {
  generatedAt: string;
  scanDurationMs: number;
  cacheHitFiles: number;
  reparsedFiles: number;
  privacyGuarantee: PrivacyGuarantee;
  filters: {
    granularity: 'hour' | 'day';
    days: number | 'all';
    since?: string;
    until?: string;
    clients: AgentId[];
    groupBy: GroupByStrategy;
  };
  availableClients: Array<{ id: AgentId; label: string; messages: number }>;
  summary: DashboardSummary;
  agents: AgentSummary[];
  rows: BreakdownRow[];
  timeline: TimelineBucket[];
  hourly: HourlyBucket[];
  heatmap: HeatmapDay[];
  sessions: SessionSummary[];
  sources: SourceDiagnostic[];
}

export interface ModelDetailPayload {
  row: BreakdownRow;
  dailyBreakdown: TimelineBucket[];
  sessions: SessionSummary[];
  rawModelCounts: Array<{ rawModelId: string; count: number; tokens: number; costUsd: number }>;
}

export const AGENT_LABELS: Record<AgentId | 'cursor', string> = {
  claude: 'Claude Code',
  codex: 'Codex CLI',
  antigravity: 'Antigravity IDE',
  'antigravity-cli': 'Antigravity CLI',
  opencode: 'OpenCode',
  dsh: 'DeepSeek Harness',
  gemini: 'Gemini CLI',
  copilot: 'Copilot CLI',
  cline: 'Cline',
  roocode: 'Roo Code',
  kilocode: 'Kilo Code',
  kimi: 'Kimi Code',
  qwen: 'Qwen CLI',
  pi: 'Pi Agent',
  omp: 'Oh My Pi',
  hermes: 'Hermes Agent',
  openclaw: 'OpenClaw',
  zed: 'Zed Agent',
  kiro: 'Kiro',
  zcode: 'ZCode',
  cherrystudio: 'Cherry Studio',
  'cursor-import': 'Cursor (CSV Import)',
  cursor: 'Cursor Cloud',
};

export function sumTokens(t: TokenBreakdown): number {
  return (
    Math.max(0, t.input) +
    Math.max(0, t.output) +
    Math.max(0, t.cacheRead) +
    Math.max(0, t.cacheWrite) +
    Math.max(0, t.reasoning)
  );
}

export function emptyTokenBreakdown(): TokenBreakdown {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    reasoning: 0,
  };
}
