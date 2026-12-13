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
import { decompressZstdAllFrames, isZstdBuffer } from '../utils/zstd.js';

const MAX_FILE_BYTES = 128 * 1024 * 1024;
const MAX_LINE_CHARS = 16 * 1024 * 1024;

/** Extract DSH version priority from filename so session.v4 wins over session.v3 / session.jsonl. */
export function dshVersionRank(filePath: string): number {
  const name = path.basename(filePath).toLowerCase();
  const m = name.match(/^session\.v(\d+)\.jsonl/);
  if (m) return Number(m[1]);
  if (name.startsWith('session.jsonl')) return 1;
  return 0;
}

/**
 * Parse a DeepSeek Harness (`session*.jsonl` or multi-frame `session*.jsonl.zstd`) transcript.
 *
 * Key improvements & audit fixes:
 * 1. Uses RFC 8878 multi-frame Zstandard decoder (Node 24's built-in zstd stops at frame 1!).
 * 2. Clamps ALL token fields to >= 0 via `safeNonNegInt` (fixing tokscale's missing clamps in dsh.rs:599-602).
 * 3. Respects `seedLength` fork boundary so forked child transcripts never double-count parent turns.
 * 4. Handles `(turn, step)` replacement vs `llm/retry-started` separate-call semantics and
 *    `compaction/summary` + `session/title-llm-request` calls.
 */
export function parseDshFile(filePath: string): UnifiedMessage[] {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return [];
  }
  if (!stat.isFile() || stat.size === 0 || stat.size > MAX_FILE_BYTES) return [];

  let text: string;
  try {
    const buf = fs.readFileSync(filePath);
    if (isZstdBuffer(buf)) {
      const dec = decompressZstdAllFrames(buf);
      text = dec.buffer.toString('utf8');
    } else {
      text = buf.toString('utf8');
    }
  } catch {
    return [];
  }

  let sessionId = path.basename(path.dirname(filePath)) || 'unknown';
  let workspaceKey: string | undefined;
  let workspaceLabel: string | undefined;
  let seedLength = 0;
  let fallbackProvider = 'deepseek';
  let fallbackModel = '';

  const messages: UnifiedMessage[] = [];
  let lastSettlement: { turn: number; step: number; index: number } | null = null;
  const seenKeys = new Set<string>();

  const lines = text.split(/\r?\n/);
  for (const rawLine of lines) {
    if (!rawLine || rawLine.length > MAX_LINE_CHARS) continue;
    let ev: Record<string, unknown>;
    try {
      ev = JSON.parse(rawLine) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = typeof ev.type === 'string' ? ev.type : '';
    const data = (ev.data as Record<string, unknown> | undefined) ?? {};

    if (type === 'session') {
      if (typeof ev.id === 'string' && ev.id.trim()) sessionId = ev.id.trim();
      if (typeof ev.cwd === 'string' && ev.cwd.trim()) {
        const ws = normalizeWorkspace(ev.cwd);
        workspaceKey = ws.key;
        workspaceLabel = ws.label;
      }
      const sl = safeNonNegInt(ev.seedLength);
      if (sl > 0) seedLength = sl;
      continue;
    }

    if (type === 'request/header') {
      const header = data.header as Record<string, unknown> | undefined;
      const cfg = header?.config as Record<string, unknown> | undefined;
      if (cfg) {
        if (typeof cfg.provider === 'string' && cfg.provider.trim()) {
          fallbackProvider = cfg.provider.trim();
        }
        if (typeof cfg.model === 'string' && cfg.model.trim()) {
          fallbackModel = cfg.model.trim();
        }
      }
      continue;
    }

    if (type === 'llm/retry-started') {
      const turn = typeof data.turn === 'number' ? data.turn : null;
      const step = typeof data.step === 'number' ? data.step : null;
      if (lastSettlement && lastSettlement.turn === turn && lastSettlement.step === step) {
        lastSettlement = null;
      }
      continue;
    }

    if (type !== 'assistant/message' && type !== 'assistant/attempt' && type !== 'compaction/summary') {
      continue;
    }

    // Fork boundary guard: inherited parent rows have seq < seedLength
    if (seedLength > 0 && typeof ev.seq === 'number' && ev.seq < seedLength) {
      continue;
    }

    const usage =
      (data.usage as Record<string, unknown> | undefined) ??
      ((data.message as Record<string, unknown> | undefined)?.usage as Record<string, unknown> | undefined);
    if (!usage || typeof usage !== 'object') continue;

    // Fix: clamp ALL token buckets to non-negative integers
    const input = safeNonNegInt(usage.inputTokens);
    const rawOutput = safeNonNegInt(usage.outputTokens);
    const reasoning = safeNonNegInt(usage.reasoningTokens);
    const output = rawOutput >= reasoning ? rawOutput - reasoning : rawOutput;
    const cacheRead = safeNonNegInt(usage.cacheReadTokens);
    const cacheWrite = safeNonNegInt(usage.cacheWriteTokens);

    if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && reasoning === 0) {
      continue;
    }

    const tsMs = parseTimestampMs(ev.time);
    if (!tsMs) continue;

    // Resolve authoritative responseModel over configured source.model
    const msgObj = data.message as Record<string, unknown> | undefined;
    const sourceObj = (msgObj?.source ?? data.source) as Record<string, unknown> | undefined;
    const replayResp = (sourceObj?.replayState as Record<string, unknown> | undefined)?.response as
      | Record<string, unknown>
      | undefined;

    const rawModel =
      (typeof replayResp?.responseModel === 'string' && replayResp.responseModel.trim()) ||
      (typeof replayResp?.model === 'string' && replayResp.model.trim()) ||
      (typeof sourceObj?.model === 'string' && sourceObj.model.trim()) ||
      fallbackModel ||
      'deepseek-chat';

    if (isPlaceholderOrSyntheticModel(rawModel)) continue;

    const rawProvider =
      (typeof sourceObj?.provider === 'string' && sourceObj.provider.trim()) || fallbackProvider;

    const modelId = normalizeModelId(rawModel);
    const providerId = inferProviderFromModel(modelId, rawProvider);
    const { date, hour } = toLocalDateAndHour(tsMs);

    const turn = typeof data.turn === 'number' ? data.turn : null;
    const step = typeof data.step === 'number' ? data.step : null;
    const msgId = typeof msgObj?.id === 'string' && msgObj.id.trim() ? msgObj.id.trim() : null;
    const dedupKey = msgId
      ? `dsh:${sessionId}:msg:${msgId}`
      : turn !== null && step !== null
        ? `dsh:${sessionId}:${type}:${turn}:${step}:${tsMs}`
        : `dsh:${sessionId}:${type}:${tsMs}:${input}:${output}:${cacheRead}`;

    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const unified: UnifiedMessage = {
      client: 'dsh',
      modelId,
      rawModelId: rawModel,
      providerId,
      sessionId,
      timestampMs: tsMs,
      date,
      hour,
      tokens: {
        input,
        output,
        cacheRead,
        cacheWrite,
        cacheWrite1h: 0,
        reasoning,
      },
      cacheDataComplete: true,
      costUsd: 0,
      costSource: 'unpriced',
      agentRole: type === 'compaction/summary' ? 'compaction' : undefined,
      workspaceKey,
      workspaceLabel,
      dedupKey,
    };

    if (
      type !== 'compaction/summary' &&
      turn !== null &&
      step !== null &&
      lastSettlement &&
      lastSettlement.turn === turn &&
      lastSettlement.step === step
    ) {
      // Later settlement sample for the same (turn, step) replaces the earlier one
      messages[lastSettlement.index] = unified;
    } else {
      const idx = messages.length;
      messages.push(unified);
      if (type !== 'compaction/summary' && turn !== null && step !== null) {
        lastSettlement = { turn, step, index: idx };
      }
    }
  }

  return messages;
}
