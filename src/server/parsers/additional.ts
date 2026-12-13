import fs from 'node:fs';
import path from 'node:path';
import type { AgentId, UnifiedMessage } from '../../shared/types.js';
import { inferProviderFromModel, isPlaceholderOrSyntheticModel, normalizeModelId } from '../pricing/aliases.js';
import {
  normalizeWorkspace,
  parseTimestampMs,
  safeNonNegInt,
  toLocalDateAndHour,
} from '../utils/paths.js';
import { sqliteTableExists, withReadOnlySqlite } from '../utils/sqlite.js';

const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_LINE_CHARS = 16 * 1024 * 1024;

function readSmallTextFile(filePath: string): { content: string; mtimeMs: number } | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE_BYTES) return null;
    return {
      content: fs.readFileSync(filePath, 'utf8'),
      mtimeMs: Math.floor(stat.mtimeMs),
    };
  } catch {
    return null;
  }
}

/**
 * Parse Gemini CLI session `.json` or headless `.jsonl` transcripts.
 *
 * Audit fix over tokscale:
 * - Mutual exclusion in `.jsonl` headless streams: if per-turn `tokens` messages exist,
 *   ignore the summary `result.stats` block so tokens are NEVER double-counted!
 * - Deterministic dedup keys using sessionId + messageId/index.
 * - Safe inclusive cached subtraction only when `cached <= input`.
 */
export function parseGeminiFile(filePath: string): UnifiedMessage[] {
  const file = readSmallTextFile(filePath);
  if (!file) return [];

  const ext = path.extname(filePath).toLowerCase();
  const stem = path.basename(filePath, ext) || 'gemini-session';

  if (ext === '.jsonl') {
    return parseGeminiJsonl(file.content, stem, file.mtimeMs);
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(file.content) as Record<string, unknown>;
  } catch {
    return [];
  }

  const sessionId =
    (typeof parsed.sessionId === 'string' && parsed.sessionId.trim()) ||
    (typeof parsed.id === 'string' && parsed.id.trim()) ||
    stem;
  const ws = normalizeWorkspace(
    typeof parsed.projectRoot === 'string'
      ? parsed.projectRoot
      : typeof parsed.cwd === 'string'
        ? parsed.cwd
        : undefined,
  );

  const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
  const out: UnifiedMessage[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i] as Record<string, unknown>;
    if (!m || typeof m !== 'object') continue;
    if (m.type !== 'gemini' && m.role !== 'model' && m.role !== 'assistant') continue;

    const tok = m.tokens as Record<string, unknown> | undefined;
    if (!tok || typeof tok !== 'object') continue;

    const rawModel =
      (typeof m.model === 'string' && m.model.trim()) ||
      (typeof parsed.model === 'string' && parsed.model.trim()) ||
      'gemini-2.5-pro';
    if (isPlaceholderOrSyntheticModel(rawModel)) continue;

    const rawInput = safeNonNegInt(tok.input ?? tok.inputTokens ?? tok.promptTokenCount);
    const cached = safeNonNegInt(tok.cached ?? tok.cachedTokens ?? tok.cachedContentTokenCount);
    const output = safeNonNegInt(tok.output ?? tok.outputTokens ?? tok.candidatesTokenCount);
    const reasoning = safeNonNegInt(tok.thoughts ?? tok.thoughtsTokenCount ?? tok.reasoning);
    const tool = safeNonNegInt(tok.tool ?? tok.toolUsePromptTokenCount);

    // Gemini CLI `input` is typically inclusive of `cached` when cached <= input
    const freshInput = cached <= rawInput ? rawInput - cached : rawInput;
    const totalOut = output + tool;
    if (freshInput === 0 && totalOut === 0 && cached === 0 && reasoning === 0) continue;

    const tsMs = parseTimestampMs(m.timestamp ?? m.createdAt ?? parsed.lastUpdated) ?? file.mtimeMs;
    const { date, hour } = toLocalDateAndHour(tsMs);
    const modelId = normalizeModelId(rawModel);
    const providerId = inferProviderFromModel(modelId, 'google');
    const msgId = typeof m.id === 'string' && m.id.trim() ? m.id.trim() : `idx-${i}`;
    const dedupKey = `gemini:${sessionId}:${msgId}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    out.push({
      client: 'gemini',
      modelId,
      rawModelId: rawModel,
      providerId,
      sessionId,
      timestampMs: tsMs,
      date,
      hour,
      tokens: {
        input: freshInput,
        output: totalOut,
        cacheRead: cached,
        cacheWrite: 0,
        cacheWrite1h: 0,
        reasoning,
      },
      cacheDataComplete: true,
      costUsd: 0,
      costSource: 'unpriced',
      workspaceKey: ws.key,
      workspaceLabel: ws.label,
      dedupKey,
    });
  }

  return out;
}

function parseGeminiJsonl(content: string, fallbackSessionId: string, fallbackTs: number): UnifiedMessage[] {
  const perTurn: UnifiedMessage[] = [];
  const summaryFallback: UnifiedMessage[] = [];
  let sessionId = fallbackSessionId;
  let lastModel = 'gemini-2.5-pro';

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > MAX_LINE_CHARS) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof obj.session_id === 'string' && obj.session_id.trim()) sessionId = obj.session_id.trim();
    if (typeof obj.sessionId === 'string' && obj.sessionId.trim()) sessionId = obj.sessionId.trim();
    if (typeof obj.model === 'string' && obj.model.trim()) lastModel = obj.model.trim();

    const tsMs = parseTimestampMs(obj.timestamp ?? obj.time) ?? fallbackTs;
    const { date, hour } = toLocalDateAndHour(tsMs);

    // Per-turn token record
    if (obj.tokens && typeof obj.tokens === 'object') {
      const tok = obj.tokens as Record<string, unknown>;
      const rawInput = safeNonNegInt(tok.input ?? tok.inputTokens);
      const cached = safeNonNegInt(tok.cached ?? tok.cachedTokens);
      const output = safeNonNegInt(tok.output ?? tok.outputTokens);
      const reasoning = safeNonNegInt(tok.thoughts ?? tok.reasoning);
      const freshInput = cached <= rawInput ? rawInput - cached : rawInput;
      if (freshInput === 0 && output === 0 && cached === 0 && reasoning === 0) continue;

      const modelId = normalizeModelId(lastModel);
      perTurn.push({
        client: 'gemini',
        modelId,
        rawModelId: lastModel,
        providerId: inferProviderFromModel(modelId, 'google'),
        sessionId,
        timestampMs: tsMs,
        date,
        hour,
        tokens: {
          input: freshInput,
          output,
          cacheRead: cached,
          cacheWrite: 0,
          cacheWrite1h: 0,
          reasoning,
        },
        cacheDataComplete: true,
        costUsd: 0,
        costSource: 'unpriced',
        dedupKey: `gemini:${sessionId}:turn:${i}:${tsMs}`,
      });
      continue;
    }

    // Final headless `result.stats` — ONLY used if zero per-turn token events were emitted!
    if (obj.type === 'result' && obj.stats && typeof obj.stats === 'object') {
      const stats = obj.stats as Record<string, unknown>;
      const modelsObj = stats.models as Record<string, Record<string, unknown>> | undefined;
      if (modelsObj && typeof modelsObj === 'object') {
        for (const [mName, mStat] of Object.entries(modelsObj)) {
          const tok = (mStat?.tokens as Record<string, unknown> | undefined) ?? mStat;
          if (!tok || typeof tok !== 'object') continue;
          const rawInput = safeNonNegInt(tok.prompt ?? tok.input ?? tok.input_tokens);
          const cached = safeNonNegInt(tok.cached ?? tok.cache_read_input_tokens);
          const output = safeNonNegInt(tok.candidates ?? tok.output ?? tok.output_tokens);
          const reasoning = safeNonNegInt(tok.thoughts);
          const freshInput = cached <= rawInput ? rawInput - cached : rawInput;
          if (freshInput === 0 && output === 0 && cached === 0 && reasoning === 0) continue;
          const modelId = normalizeModelId(mName);
          summaryFallback.push({
            client: 'gemini',
            modelId,
            rawModelId: mName,
            providerId: inferProviderFromModel(modelId, 'google'),
            sessionId,
            timestampMs: tsMs,
            date,
            hour,
            tokens: {
              input: freshInput,
              output,
              cacheRead: cached,
              cacheWrite: 0,
              cacheWrite1h: 0,
              reasoning,
            },
            cacheDataComplete: true,
            costUsd: 0,
            costSource: 'unpriced',
            dedupKey: `gemini:${sessionId}:stats:${modelId}`,
          });
        }
      } else {
        const rawInput = safeNonNegInt(stats.input_tokens ?? stats.input);
        const cached = safeNonNegInt(stats.cached ?? stats.cached_input_tokens);
        const output = safeNonNegInt(stats.output_tokens ?? stats.output);
        const freshInput = cached <= rawInput ? rawInput - cached : rawInput;
        if (freshInput > 0 || output > 0 || cached > 0) {
          const modelId = normalizeModelId(lastModel);
          summaryFallback.push({
            client: 'gemini',
            modelId,
            rawModelId: lastModel,
            providerId: inferProviderFromModel(modelId, 'google'),
            sessionId,
            timestampMs: tsMs,
            date,
            hour,
            tokens: {
              input: freshInput,
              output,
              cacheRead: cached,
              cacheWrite: 0,
              cacheWrite1h: 0,
              reasoning: 0,
            },
            cacheDataComplete: true,
            costUsd: 0,
            costSource: 'unpriced',
            dedupKey: `gemini:${sessionId}:stats-flat:${modelId}`,
          });
        }
      }
    }
  }

  return perTurn.length > 0 ? perTurn : summaryFallback;
}

/**
 * Parse GitHub Copilot CLI local OTEL JSONL (`~/.copilot/otel/*.jsonl`) or `session-store.db`.
 * Strictly passive read-only — never touches GitHub tokens or Copilot APIs.
 */
export function parseCopilotOtelFile(filePath: string): UnifiedMessage[] {
  const file = readSmallTextFile(filePath);
  if (!file) return [];

  const out: UnifiedMessage[] = [];
  const seen = new Set<string>();
  const lines = file.content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > MAX_LINE_CHARS) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    const attrs = (obj.attributes as Record<string, unknown> | undefined) ?? obj;
    const rawModel =
      (typeof attrs['gen_ai.response.model'] === 'string' && attrs['gen_ai.response.model']) ||
      (typeof attrs['gen_ai.request.model'] === 'string' && attrs['gen_ai.request.model']) ||
      (typeof attrs.model === 'string' && attrs.model) ||
      '';
    if (!rawModel || isPlaceholderOrSyntheticModel(rawModel)) continue;

    const rawInput = safeNonNegInt(attrs['gen_ai.usage.input_tokens'] ?? attrs.input_tokens);
    const output = safeNonNegInt(attrs['gen_ai.usage.output_tokens'] ?? attrs.output_tokens);
    const cacheRead = safeNonNegInt(
      attrs['gen_ai.usage.cache_read.input_tokens'] ??
        attrs['gen_ai.usage.cache_read_input_tokens'] ??
        attrs.cache_read_tokens,
    );
    const cacheWrite = safeNonNegInt(
      attrs['gen_ai.usage.cache_creation.input_tokens'] ??
        attrs['gen_ai.usage.cache_creation_input_tokens'] ??
        attrs.cache_write_tokens,
    );
    const reasoning = safeNonNegInt(attrs['gen_ai.usage.reasoning_tokens']);

    const freshInput = cacheRead + cacheWrite <= rawInput ? rawInput - cacheRead - cacheWrite : rawInput;
    if (freshInput === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && reasoning === 0) continue;

    const tsMs =
      parseTimestampMs(obj.endTimeUnixNano ? Number(obj.endTimeUnixNano) / 1_000_000 : obj.timestamp) ??
      file.mtimeMs;
    const { date, hour } = toLocalDateAndHour(tsMs);
    const modelId = normalizeModelId(rawModel);
    const spanId =
      (typeof obj.spanId === 'string' && obj.spanId) ||
      (typeof obj.id === 'string' && obj.id) ||
      `${path.basename(filePath)}:${i}`;
    const sessionId =
      (typeof attrs['session.id'] === 'string' && attrs['session.id']) ||
      (typeof obj.traceId === 'string' && obj.traceId) ||
      path.basename(filePath, '.jsonl');
    const dedupKey = `copilot:${spanId}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    out.push({
      client: 'copilot',
      modelId,
      rawModelId: rawModel,
      providerId: inferProviderFromModel(modelId),
      sessionId,
      timestampMs: tsMs,
      date,
      hour,
      tokens: {
        input: freshInput,
        output,
        cacheRead,
        cacheWrite,
        cacheWrite1h: 0,
        reasoning,
      },
      cacheDataComplete: true,
      costUsd: 0,
      costSource: 'unpriced',
      dedupKey,
    });
  }

  return out;
}

export function parseCopilotSessionDb(dbPath: string): UnifiedMessage[] {
  const res = withReadOnlySqlite(dbPath, (db) => {
    const out: UnifiedMessage[] = [];
    if (!sqliteTableExists(db, 'turns')) return out;

    const cols = db.prepare('PRAGMA table_info(turns)').all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name.toLowerCase()));
    if (!colNames.has('input_tokens') && !colNames.has('usage_json')) return out;

    const rows = db.prepare('SELECT * FROM turns').all() as Array<Record<string, unknown>>;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r) continue;
      const rawModel = typeof r.model === 'string' ? r.model.trim() : '';
      if (!rawModel || isPlaceholderOrSyntheticModel(rawModel)) continue;
      const input = safeNonNegInt(r.input_tokens);
      const output = safeNonNegInt(r.output_tokens);
      const cacheRead = safeNonNegInt(r.cache_read_tokens ?? r.cached_input_tokens);
      const cacheWrite = safeNonNegInt(r.cache_write_tokens);
      if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) continue;

      const tsMs = parseTimestampMs(r.created_at ?? r.timestamp) ?? Date.now();
      const { date, hour } = toLocalDateAndHour(tsMs);
      const modelId = normalizeModelId(rawModel);
      const sessionId = String(r.session_id ?? 'copilot-db');
      out.push({
        client: 'copilot',
        modelId,
        rawModelId: rawModel,
        providerId: inferProviderFromModel(modelId),
        sessionId,
        timestampMs: tsMs,
        date,
        hour,
        tokens: { input, output, cacheRead, cacheWrite, cacheWrite1h: 0, reasoning: 0 },
        cacheDataComplete: colNames.has('cache_read_tokens') || colNames.has('cached_input_tokens'),
        costUsd: typeof r.cost === 'number' && Number.isFinite(r.cost) && r.cost > 0 ? r.cost : 0,
        costSource: typeof r.cost === 'number' && r.cost > 0 ? 'provider' : 'unpriced',
        dedupKey: `copilot-db:${sessionId}:${String(r.id ?? i)}`,
      });
    }
    return out;
  });

  return res.ok ? res.value : [];
}

/**
 * Parse Cline / Roo Code / Kilo Code `ui_messages.json` task logs.
 *
 * Audit fix over tokscale:
 * - Replaces brittle hardcoded `2025-11-02` date cliff with schema/invariant detection:
 *   only subtracts `cacheReads + cacheWrites` from `tokensIn` when provider is OpenAI/Gemini/OpenRouter-style
 *   inclusive accounting OR when `tokensIn >= cacheReads + cacheWrites` AND `totalTokens` (if present) confirms it.
 */
export function parseClineFamilyFile(
  filePath: string,
  client: 'cline' | 'roocode' | 'kilocode',
): UnifiedMessage[] {
  const file = readSmallTextFile(filePath);
  if (!file) return [];

  let items: unknown;
  try {
    items = JSON.parse(file.content);
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];

  const sessionId = path.basename(path.dirname(filePath)) || 'task';
  const out: UnifiedMessage[] = [];

  for (let i = 0; i < items.length; i++) {
    const entry = items[i] as Record<string, unknown>;
    if (!entry || typeof entry !== 'object') continue;
    if (entry.say !== 'api_req_started' || typeof entry.text !== 'string') continue;

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(entry.text) as Record<string, unknown>;
    } catch {
      continue;
    }

    const rawIn = safeNonNegInt(payload.tokensIn);
    const outTok = safeNonNegInt(payload.tokensOut);
    const cacheRead = safeNonNegInt(payload.cacheReads);
    const cacheWrite = safeNonNegInt(payload.cacheWrites);
    const reportedCost =
      typeof payload.cost === 'number' && Number.isFinite(payload.cost) && payload.cost > 0
        ? payload.cost
        : 0;

    if (rawIn === 0 && outTok === 0 && cacheRead === 0 && cacheWrite === 0) continue;

    const rawModel =
      (typeof payload.model === 'string' && payload.model.trim()) ||
      (typeof payload.apiModelId === 'string' && payload.apiModelId.trim()) ||
      'unknown';
    if (rawModel === 'unknown' || isPlaceholderOrSyntheticModel(rawModel)) continue;

    const modelId = normalizeModelId(rawModel);
    const providerId = inferProviderFromModel(
      modelId,
      typeof payload.apiProvider === 'string' ? payload.apiProvider : undefined,
    );

    // Schema-aware net vs inclusive check (never blindly corrupt Anthropic net tokens!)
    let freshInput = rawIn;
    const totalTokensHint = safeNonNegInt(payload.totalTokens);
    if (totalTokensHint > 0 && rawIn + outTok === totalTokensHint && cacheRead + cacheWrite <= rawIn) {
      freshInput = rawIn - cacheRead - cacheWrite;
    } else if (
      providerId !== 'anthropic' &&
      cacheRead > 0 &&
      cacheWrite === 0 &&
      rawIn >= cacheRead
    ) {
      freshInput = rawIn - cacheRead;
    }

    const tsMs = parseTimestampMs(entry.ts) ?? file.mtimeMs;
    const { date, hour } = toLocalDateAndHour(tsMs);

    out.push({
      client,
      modelId,
      rawModelId: rawModel,
      providerId,
      sessionId,
      timestampMs: tsMs,
      date,
      hour,
      tokens: {
        input: freshInput,
        output: outTok,
        cacheRead,
        cacheWrite,
        cacheWrite1h: 0,
        reasoning: 0,
      },
      cacheDataComplete: true,
      costUsd: reportedCost,
      costSource: reportedCost > 0 ? 'provider' : 'unpriced',
      dedupKey: `${client}:${sessionId}:${tsMs}:${i}`,
    });
  }

  return out;
}

/**
 * Generic safe JSONL usage parser for Pi Agent, Oh My Pi, Kimi Code, Qwen CLI, OpenClaw.
 */
export function parseGenericAgentJsonl(
  filePath: string,
  client: 'kimi' | 'qwen' | 'pi' | 'omp' | 'openclaw',
  defaultProvider?: string,
): UnifiedMessage[] {
  const file = readSmallTextFile(filePath);
  if (!file) return [];

  const sessionId = path.basename(filePath, path.extname(filePath)) || client;
  const out: UnifiedMessage[] = [];
  const seen = new Set<string>();
  const lines = file.content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > MAX_LINE_CHARS) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    // Locate usage object across common local agent JSONL shapes
    const msg = (obj.message as Record<string, unknown> | undefined) ?? obj;
    const payload = (obj.payload as Record<string, unknown> | undefined) ?? msg;
    const usage =
      (msg.usage as Record<string, unknown> | undefined) ??
      (payload.usage as Record<string, unknown> | undefined) ??
      (payload.token_usage as Record<string, unknown> | undefined);
    if (!usage || typeof usage !== 'object') continue;

    const rawModel =
      (typeof msg.model === 'string' && msg.model.trim()) ||
      (typeof payload.model === 'string' && payload.model.trim()) ||
      (typeof obj.model === 'string' && obj.model.trim()) ||
      (typeof obj.model_id === 'string' && obj.model_id.trim()) ||
      '';
    if (!rawModel || isPlaceholderOrSyntheticModel(rawModel)) continue;

    const rawInput = safeNonNegInt(
      usage.input ?? usage.input_tokens ?? usage.inputTokens ?? usage.prompt_tokens ?? usage.input_other,
    );
    const output = safeNonNegInt(
      usage.output ?? usage.output_tokens ?? usage.outputTokens ?? usage.completion_tokens,
    );
    const cacheRead = safeNonNegInt(
      usage.cacheRead ??
        usage.cache_read ??
        usage.cache_read_input_tokens ??
        usage.input_cache_read ??
        usage.cached_tokens,
    );
    const cacheWrite = safeNonNegInt(
      usage.cacheWrite ??
        usage.cache_write ??
        usage.cache_creation_input_tokens ??
        usage.input_cache_creation,
    );
    const reasoning = safeNonNegInt(usage.reasoning_tokens ?? usage.reasoningTokens ?? usage.thoughts);

    if (rawInput === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && reasoning === 0) continue;

    const modelId = normalizeModelId(rawModel);
    const rawProvider =
      (typeof msg.provider === 'string' && msg.provider) ||
      (typeof obj.provider === 'string' && obj.provider) ||
      defaultProvider;
    const providerId = inferProviderFromModel(modelId, rawProvider);

    const tsMs = parseTimestampMs(obj.timestamp ?? msg.timestamp ?? obj.created_at) ?? file.mtimeMs;
    const { date, hour } = toLocalDateAndHour(tsMs);

    const costObj = usage.cost as Record<string, unknown> | number | undefined;
    const reportedCost =
      typeof costObj === 'number' && Number.isFinite(costObj) && costObj > 0
        ? costObj
        : costObj && typeof costObj === 'object' && typeof costObj.total === 'number' && costObj.total > 0
          ? costObj.total
          : 0;

    const idPart =
      (typeof obj.id === 'string' && obj.id) ||
      (typeof msg.id === 'string' && msg.id) ||
      `${i}:${tsMs}`;
    const dedupKey = `${client}:${sessionId}:${idPart}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    out.push({
      client,
      modelId,
      rawModelId: rawModel,
      providerId,
      sessionId,
      timestampMs: tsMs,
      date,
      hour,
      tokens: {
        input: rawInput,
        output,
        cacheRead,
        cacheWrite,
        cacheWrite1h: 0,
        reasoning,
      },
      cacheDataComplete: true,
      costUsd: reportedCost,
      costSource: reportedCost > 0 ? 'provider' : 'unpriced',
      dedupKey,
    });
  }

  return out;
}

/**
 * Parse Hermes Agent SQLite (`~/.hermes/state.db`) read-only.
 * Marks `cacheDataComplete: false` when cache counters are absent so cache hit rate is never distorted.
 */
export function parseHermesDb(dbPath: string): UnifiedMessage[] {
  const res = withReadOnlySqlite(dbPath, (db) => {
    const out: UnifiedMessage[] = [];
    if (!sqliteTableExists(db, 'sessions')) return out;
    const rows = db.prepare('SELECT * FROM sessions').all() as Array<Record<string, unknown>>;
    for (const r of rows) {
      const rawModel = typeof r.model === 'string' ? r.model.trim() : '';
      if (!rawModel || isPlaceholderOrSyntheticModel(rawModel)) continue;
      const input = safeNonNegInt(r.input_tokens);
      const output = safeNonNegInt(r.output_tokens);
      const cacheRead = safeNonNegInt(r.cache_read_tokens);
      const cacheWrite = safeNonNegInt(r.cache_write_tokens);
      const reasoning = safeNonNegInt(r.reasoning_tokens);
      if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) continue;

      const tsMs = parseTimestampMs(r.started_at ?? r.ended_at) ?? Date.now();
      const { date, hour } = toLocalDateAndHour(tsMs);
      const modelId = normalizeModelId(rawModel);
      const hasCacheCols = r.cache_read_tokens !== undefined || r.cache_write_tokens !== undefined;

      out.push({
        client: 'hermes',
        modelId,
        rawModelId: rawModel,
        providerId: inferProviderFromModel(modelId),
        sessionId: String(r.id ?? 'hermes'),
        timestampMs: tsMs,
        date,
        hour,
        tokens: { input, output, cacheRead, cacheWrite, cacheWrite1h: 0, reasoning },
        cacheDataComplete: hasCacheCols,
        costUsd:
          typeof r.estimated_cost_usd === 'number' && r.estimated_cost_usd > 0
            ? r.estimated_cost_usd
            : 0,
        costSource:
          typeof r.estimated_cost_usd === 'number' && r.estimated_cost_usd > 0
            ? 'provider'
            : 'unpriced',
        dedupKey: `hermes:${String(r.id ?? tsMs)}`,
      });
    }
    return out;
  });
  return res.ok ? res.value : [];
}

/**
 * Parse user-exported offline Cursor CSV (`<config>/imports/cursor/*.csv`).
 * ZERO Cursor cookies, ZERO `state.vscdb`, ZERO cloud API scraping!
 */
export function parseCursorOfflineCsv(filePath: string): UnifiedMessage[] {
  const file = readSmallTextFile(filePath);
  if (!file) return [];

  const lines = file.content.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headerLine = lines[0];
  if (!headerLine) return [];
  const headers = splitCsvLine(headerLine).map((h) => h.trim().toLowerCase());
  const idx = (names: string[]) => headers.findIndex((h) => names.includes(h));

  const iDate = idx(['date', 'timestamp', 'time']);
  const iModel = idx(['model', 'model_id', 'model name']);
  const iIn = idx(['input (w/o cache write)', 'input tokens', 'input_tokens', 'input']);
  const iCacheWrite = idx(['input (w/ cache write)', 'cache write', 'cache_write_tokens']);
  const iCacheRead = idx(['cache read', 'cache_read_tokens', 'cached tokens']);
  const iOut = idx(['output tokens', 'output_tokens', 'output']);
  const iCost = idx(['cost', 'cost (usd)', 'cost_usd']);

  if (iModel < 0) return [];

  const out: UnifiedMessage[] = [];
  for (let r = 1; r < lines.length; r++) {
    const rowLine = lines[r];
    if (!rowLine) continue;
    const cols = splitCsvLine(rowLine);
    const rawModel = (cols[iModel] ?? '').trim();
    if (!rawModel || isPlaceholderOrSyntheticModel(rawModel)) continue;

    const input = iIn >= 0 ? safeNonNegInt(cols[iIn]) : 0;
    const cacheWrite = iCacheWrite >= 0 ? safeNonNegInt(cols[iCacheWrite]) : 0;
    const cacheRead = iCacheRead >= 0 ? safeNonNegInt(cols[iCacheRead]) : 0;
    const output = iOut >= 0 ? safeNonNegInt(cols[iOut]) : 0;
    if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) continue;

    const tsMs = (iDate >= 0 ? parseTimestampMs(cols[iDate]) : null) ?? file.mtimeMs;
    const { date, hour } = toLocalDateAndHour(tsMs);
    const rawCostStr = iCost >= 0 ? (cols[iCost] ?? '').replace(/[$,\s]/g, '') : '';
    const reportedCost = Number.isFinite(Number(rawCostStr)) && Number(rawCostStr) > 0 ? Number(rawCostStr) : 0;
    const modelId = normalizeModelId(rawModel);

    out.push({
      client: 'cursor-import',
      modelId,
      rawModelId: rawModel,
      providerId: inferProviderFromModel(modelId),
      sessionId: path.basename(filePath, '.csv'),
      timestampMs: tsMs,
      date,
      hour,
      tokens: { input, output, cacheRead, cacheWrite, cacheWrite1h: 0, reasoning: 0 },
      cacheDataComplete: iCacheRead >= 0,
      costUsd: reportedCost,
      costSource: reportedCost > 0 ? 'provider' : 'unpriced',
      dedupKey: `cursor-csv:${path.basename(filePath)}:${r}:${tsMs}:${modelId}`,
    });
  }

  return out;
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result;
}
