import fs from 'node:fs';
import path from 'node:path';
import type { UnifiedMessage } from '../../shared/types.js';
import { inferProviderFromModel, isPlaceholderOrSyntheticModel, normalizeModelId } from '../pricing/aliases.js';
import {
  normalizeWorkspace,
  parseTimestampMs,
  safeNonNegInt,
  toLocalDateAndHour,
} from '../utils/paths.js';

import { logLines, parseObject } from '../utils/log.js';
import { SessionTitle } from '../utils/title.js';

interface CodexCumulative {
  hasCache: boolean;
  input: number;
  output: number;
  cached: number;
  cacheWrite: number;
  reasoning: number;
}

function readCodexUsage(u: Record<string, unknown> | undefined): CodexCumulative | null {
  if (!u || typeof u !== 'object') return null;
  const hasAny =
    u.input_tokens != null ||
    u.output_tokens != null ||
    u.cached_input_tokens != null ||
    u.cache_read_input_tokens != null ||
    u.cache_write_input_tokens != null ||
    u.cache_creation_input_tokens != null ||
    u.reasoning_output_tokens != null;
  if (!hasAny) return null;

  return {
    hasCache: u.cached_input_tokens != null || u.cache_read_input_tokens != null,
    input: safeNonNegInt(u.input_tokens),
    output: safeNonNegInt(u.output_tokens),
    cached: Math.max(
      safeNonNegInt(u.cached_input_tokens),
      safeNonNegInt(u.cache_read_input_tokens),
    ),
    // Fix over tokscale: deserialize cache_write_input_tokens instead of hardcoding 0!
    cacheWrite: Math.max(
      safeNonNegInt(u.cache_write_input_tokens),
      safeNonNegInt(u.cache_creation_input_tokens),
    ),
    reasoning: safeNonNegInt(u.reasoning_output_tokens),
  };
}

function subtractCumulative(curr: CodexCumulative, prev: CodexCumulative): CodexCumulative | null {
  if (
    curr.input < prev.input ||
    curr.output < prev.output ||
    curr.cached < prev.cached ||
    curr.cacheWrite < prev.cacheWrite ||
    curr.reasoning < prev.reasoning
  ) {
    return null;
  }
  return {
    hasCache: curr.hasCache && prev.hasCache,
    input: curr.input - prev.input,
    output: curr.output - prev.output,
    cached: curr.cached - prev.cached,
    cacheWrite: curr.cacheWrite - prev.cacheWrite,
    reasoning: curr.reasoning - prev.reasoning,
  };
}

function normalizeCodexDelta(delta: CodexCumulative) {
  // OpenAI / Codex `input_tokens` is INCLUSIVE of `cached_input_tokens` (and any `cache_write_input_tokens`)
  const cacheRead = Math.min(delta.input, delta.cached);
  const remainingAfterRead = Math.max(0, delta.input - cacheRead);
  const cacheWrite = Math.min(remainingAfterRead, delta.cacheWrite);
  const freshInput = Math.max(0, remainingAfterRead - cacheWrite);

  // OpenAI `output_tokens` is INCLUSIVE of `reasoning_output_tokens`
  const reasoning = Math.min(delta.output, delta.reasoning);
  const textOutput = Math.max(0, delta.output - reasoning);

  return {
    input: freshInput,
    output: textOutput,
    cacheRead,
    cacheWrite,
    cacheWrite1h: 0,
    reasoning,
  };
}

function inferCodexAgentRole(source: unknown, threadSource?: string): string {
  if (threadSource === 'guardian_review') return 'Codex Guardian';
  if (source && typeof source === 'object') {
    const sub = (source as Record<string, unknown>).subagent;
    if (sub) {
      if (typeof sub === 'object' && (sub as Record<string, unknown>).other === 'guardian') {
        return 'Codex Guardian';
      }
      return 'Codex Subagent';
    }
  }
  if (source === 'exec' || threadSource === 'exec') return 'Codex Headless';
  return 'Codex';
}

/**
 * Parse a Codex CLI / Codex Desktop `.jsonl` or `.jsonl.zst` rollout file.
 *
 * Key properties:
 * - Reads both plain `.jsonl` and Zstd-compressed `.jsonl.zst` archives.
 * - Uses in-file `session_meta.id` for dedup keys so identical rollouts present
 *   in both `sessions/` and `archived_sessions/` (or both `.jsonl` and `.jsonl.zst`)
 *   are counted strictly once!
 * - Properly extracts `cache_write_input_tokens` (fixing tokscale's hardcoded 0).
 * - Normalizes inclusive `input_tokens` and `output_tokens` so cache & reasoning
 *   tokens are NEVER double-counted.
 */
export function parseCodexFile(filePath: string): UnifiedMessage[] {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return [];
  }
  if (!stat.isFile() || stat.size === 0) return [];
  const title = new SessionTitle();
  const fallbackTs = stat.mtimeMs > 0 ? Math.floor(stat.mtimeMs) : Date.now();
  const baseName = path.basename(filePath).replace(/\.jsonl(\.zst|\.zstd)?$/i, '');
  let sessionId = baseName || 'unknown';
  let currentModel = '';
  let modelProvider = 'openai';
  let agentRole = 'Codex';
  let workspaceKey: string | undefined;
  let workspaceLabel: string | undefined;
  let prevTotal: CodexCumulative | null = null;
  let isForked = false;
  let sawPostForkUserOrTask = false;
  let turnCounter = 0;

  const messages: UnifiedMessage[] = [];
  const seenResponseIds = new Set<string>();
  let pendingUsageRecord: {
    responseId?: string;
    usage: CodexCumulative;
    tsMs: number;
    model: string;
  } | null = null;

  const emitCall = (
    delta: CodexCumulative,
    tsMs: number,
    rawModel: string,
    dedupSuffix: string,
  ) => {
    const norm = normalizeCodexDelta(delta);
    const total = norm.input + norm.output + norm.cacheRead + norm.cacheWrite + norm.reasoning;
    if (total === 0) return;

    const effectiveRaw = rawModel && !isPlaceholderOrSyntheticModel(rawModel) ? rawModel : 'unknown';
    const modelId = normalizeModelId(effectiveRaw);
    const providerId = inferProviderFromModel(modelId, modelProvider);
    const { date, hour } = toLocalDateAndHour(tsMs);

    messages.push({
      client: 'codex',
      modelId,
      rawModelId: effectiveRaw,
      providerId,
      sessionId,
      timestampMs: tsMs,
      date,
      hour,
      tokens: norm,
      cacheDataComplete: delta.hasCache,
      costUsd: 0,
      costSource: 'unpriced',
      agentRole,
      workspaceKey,
      workspaceLabel,
      dedupKey: `codex:${sessionId}:${dedupSuffix}`,
    });
  };

  const flushPendingRecord = () => {
    if (!pendingUsageRecord) return;
    const rec = pendingUsageRecord;
    pendingUsageRecord = null;
    const key = rec.responseId ? `resp:${rec.responseId}` : `rec:${rec.tsMs}:${rec.usage.input}:${rec.usage.output}`;
    if (rec.responseId && seenResponseIds.has(rec.responseId)) return;
    if (rec.responseId) seenResponseIds.add(rec.responseId);
    emitCall(rec.usage, rec.tsMs, rec.model, key);
  };

  let replay = false;
  let forkStart = 0;
  let ordinal = -1;
  let historyBoundary = 0;
  let epoch = 0;
  for (const rawLine of logLines(filePath)) {
    ordinal++;
    if (historyBoundary) {
      if (ordinal < historyBoundary) continue;
      sawPostForkUserOrTask = true;
    }
    // Ignore bulky tool results once the task title is known.
    const head = rawLine.slice(0, 256);
    if (head.includes('"response_item"') && (title.value || head.includes('"function_call_output"')
      || head.includes('"custom_tool_call_output"') || head.includes('"reasoning"'))) continue;
    const entry = parseObject(rawLine);
    if (!entry) continue;
    const entryType = typeof entry.type === 'string' ? entry.type : '';
    const payload = (entry.payload as Record<string, unknown> | undefined) ?? {};
    const payloadType = typeof payload.type === 'string' ? payload.type : '';
    const tsMs = parseTimestampMs(entry.timestamp) ?? fallbackTs;

    if (entryType === 'session_meta') {
      // Fork rollouts may embed a second session_meta belonging to the parent.
      if (isForked && payload.id !== sessionId) { replay = true; continue; }
      historyBoundary = payload.forked_from_id ? safeNonNegInt(payload.subagent_history_start_ordinal) : 0;
      if (typeof payload.agent_path === 'string') {
        const task = payload.agent_path.split('/').at(-1);
        if (task && task !== 'root') title.set('子任务 · ' + task.replaceAll('_', ' '));
      }
      title.set(payload.thread_name ?? payload.title);
      if (typeof payload.id === 'string' && payload.id.trim()) {
        sessionId = payload.id.trim();
      }
      if (typeof payload.model_provider === 'string' && payload.model_provider.trim()) {
        modelProvider = payload.model_provider.trim();
      }
      if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
        const ws = normalizeWorkspace(payload.cwd);
        workspaceKey = ws.key;
        workspaceLabel = ws.label;
      }
      if (typeof payload.forked_from_id === 'string' && payload.forked_from_id.trim()) {
        isForked = true;
        forkStart = parseTimestampMs(payload.timestamp ?? entry.timestamp) ?? 0;
      }
      agentRole = inferCodexAgentRole(
        payload.source,
        typeof payload.thread_source === 'string' ? payload.thread_source : undefined,
      );
      continue;
    }

    // Track model changes across turn_context, world_state, thread_settings_applied
    if (isForked && !historyBoundary) {
      if (payloadType === 'task_started') {
        const started = parseTimestampMs(payload.started_at) ?? tsMs;
        replay = started < Math.floor(forkStart / 1000) * 1000;
      }
      if (entryType === 'token_usage_record' && payload.thread_id === sessionId) {
        replay = false;
        sawPostForkUserOrTask = true;
      }
      if (replay || tsMs < forkStart) continue;
    }
    if (entryType === 'response_item' && payload.role === 'user') {
      title.user(payload.content);
      if (title.value) sawPostForkUserOrTask = true;
      continue;
    }
    if (entryType === 'turn_context') {
      const m =
        (typeof payload.model === 'string' && payload.model) ||
        (typeof payload.model_name === 'string' && payload.model_name) ||
        ((payload.model_info as Record<string, unknown> | undefined)?.slug as string | undefined);
      if (typeof m === 'string' && m.trim()) currentModel = m.trim();
      if (typeof payload.cwd === 'string' && !workspaceKey) {
        const ws = normalizeWorkspace(payload.cwd);
        workspaceKey = ws.key;
        workspaceLabel = ws.label;
      }
      continue;
    }

    if (entryType === 'world_state' && payload.state && typeof payload.state === 'object') {
      const m = (payload.state as Record<string, unknown>).model;
      if (typeof m === 'string' && m.trim()) currentModel = m.trim();
      continue;
    }

    if (entryType === 'event_msg' && payloadType === 'thread_settings_applied') {
      const settings = payload.thread_settings as Record<string, unknown> | undefined;
      if (settings && typeof settings.model_provider_id === 'string' && settings.model_provider_id.trim()) {
        modelProvider = settings.model_provider_id.trim();
      }
      continue;
    }

    if (entryType === 'event_msg' && (payloadType === 'task_started' || payloadType === 'user_message')) {
      if (payloadType === 'user_message') title.user(payload.message);
      if (isForked) {
        // Real human message or new task marks end of replayed parent history
        const msgText = typeof payload.message === 'string' ? payload.message.trim() : '';
        if (payloadType === 'task_started' || (msgText && !msgText.startsWith('<'))) {
          sawPostForkUserOrTask = true;
        }
      }
      continue;
    }

    // `token_usage_record` — buffer in case a matching `token_count` follows immediately
    if (entryType === 'token_usage_record' || payloadType === 'token_usage_record') {
      flushPendingRecord();
      const u = readCodexUsage(payload.usage as Record<string, unknown> | undefined);
      if (!u) continue;
      if (isForked && !sawPostForkUserOrTask) continue;
      const m =
        (typeof payload.model === 'string' && payload.model.trim()) ||
        (typeof payload.model_name === 'string' && payload.model_name.trim()) ||
        currentModel;
      pendingUsageRecord = {
        responseId: typeof payload.response_id === 'string' ? payload.response_id.trim() : undefined,
        usage: u,
        tsMs,
        model: m,
      };
      continue;
    }

    // `event_msg` -> `token_count`
    if (entryType === 'event_msg' && payloadType === 'token_count') {
      const info = payload.info as Record<string, unknown> | undefined;
      if (!info || typeof info !== 'object') continue;

      let infoModel =
        (typeof info.model === 'string' && info.model.trim()) ||
        (typeof info.model_name === 'string' && info.model_name.trim()) ||
        (typeof payload.model === 'string' && payload.model.trim()) ||
        currentModel;
      if (infoModel) currentModel = infoModel;

      const totalUsage = readCodexUsage(info.total_token_usage as Record<string, unknown> | undefined);
      const lastUsage = readCodexUsage(info.last_token_usage as Record<string, unknown> | undefined);

      // For forked sessions, establish baseline from replayed prefix without counting it twice
      if (isForked && !sawPostForkUserOrTask) {
        if (totalUsage) prevTotal = totalUsage;
        continue;
      }

      let delta: CodexCumulative | null = null;
      let dedupSuffix = '';

      if (totalUsage) {
        if (prevTotal) {
          // Exact duplicate cumulative snapshot (Codex frequently emits repeat token_count frames)
          if (
            totalUsage.input === prevTotal.input &&
            totalUsage.output === prevTotal.output &&
            totalUsage.cached === prevTotal.cached &&
            totalUsage.cacheWrite === prevTotal.cacheWrite &&
            totalUsage.reasoning === prevTotal.reasoning
          ) {
            continue;
          }
          const sub = subtractCumulative(totalUsage, prevTotal);
          if (sub) {
            delta = sub;
          } else {
            epoch++;
            // Cumulative counter reset (e.g., new sub-turn or compaction reset): fall back to lastUsage or totalUsage
            delta = lastUsage ?? totalUsage;
          }
        } else {
          delta = lastUsage ?? totalUsage;
        }
        prevTotal = totalUsage;
        dedupSuffix = `cum:${epoch}:${totalUsage.input}:${totalUsage.output}:${totalUsage.cached}:${totalUsage.cacheWrite}:${totalUsage.reasoning}`;
      } else if (lastUsage) {
        turnCounter += 1;
        delta = lastUsage;
        dedupSuffix = `last:${tsMs}:${turnCounter}:${lastUsage.input}:${lastUsage.output}`;
      }

      if (!delta) continue;

      // Drop matching pendingUsageRecord so we never double-count the same response
      if (
        pendingUsageRecord &&
        pendingUsageRecord.usage.input === delta.input &&
        pendingUsageRecord.usage.output === delta.output
      ) {
        infoModel = pendingUsageRecord.model || infoModel;
        if (pendingUsageRecord.usage.hasCache && !delta.hasCache) delta = pendingUsageRecord.usage;
        if (pendingUsageRecord.responseId) {
          if (seenResponseIds.has(pendingUsageRecord.responseId)) {
            pendingUsageRecord = null;
            continue;
          }
          seenResponseIds.add(pendingUsageRecord.responseId);
          dedupSuffix = `resp:${pendingUsageRecord.responseId}`;
        }
        pendingUsageRecord = null;
      } else {
        flushPendingRecord();
      }

      emitCall(delta, tsMs, infoModel || currentModel, dedupSuffix);
    }
  }

  flushPendingRecord();
  return title.apply(messages);
}
