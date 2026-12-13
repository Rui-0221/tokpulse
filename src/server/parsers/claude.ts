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

interface PendingEntry {
  key: string;
  hasCache: boolean;
  msgId?: string;
  reqId?: string;
  rawModel: string;
  modelId: string;
  providerId: string;
  sessionId: string;
  timestampMs: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  reasoning: number;
  agentRole?: string;
  workspaceKey?: string;
  workspaceLabel?: string;
}

function isWorkflowJournal(filePath: string): boolean {
  if (path.basename(filePath).toLowerCase() !== 'journal.jsonl') return false;
  return filePath.split(/[\\/]/).some((seg) => seg.toLowerCase() === 'subagents');
}

function readSidechainRole(filePath: string): string | undefined {
  const stem = path.basename(filePath, path.extname(filePath));
  const metaPath = path.join(path.dirname(filePath), `${stem}.meta.json`);
  try {
    if (fs.existsSync(metaPath)) {
      const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { agentType?: string };
      if (parsed.agentType?.trim()) return parsed.agentType.trim();
    }
  } catch {
    // ignore malformed sidecar
  }
  return undefined;
}

/**
 * Parse a Claude Code `.jsonl` transcript file safely and accurately.
 *
 * Audit fixes implemented over tokscale:
 * 1. Parses BOTH `ephemeral_5m_input_tokens` and `ephemeral_1h_input_tokens` inside
 *    `usage.cache_creation`, deriving total `cacheWrite = max(cache_creation_input_tokens, e5m + e1h)`
 *    so omitted top-level `cache_creation_input_tokens` never zeroes 1h/5m cache writes.
 * 2. Maintains a per-file `msgId -> pendingKey` alias index so an early streaming chunk
 *    missing `requestId` merges into a later chunk carrying both `message.id` and `requestId`
 *    instead of double-counting.
 * 3. Bounded file size + line length caps to prevent OOM on huge base64 tool outputs.
 */
export function parseClaudeFile(filePath: string): UnifiedMessage[] {
  if (isWorkflowJournal(filePath)) return [];

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return [];
  }
  if (!stat.isFile() || stat.size === 0) return [];
  const title = new SessionTitle();
  const fallbackTs = stat.mtimeMs > 0 ? Math.floor(stat.mtimeMs) : Date.now();
  const stemSessionId = path.basename(filePath, '.jsonl') || 'unknown';
  const sidechainRole = readSidechainRole(filePath);
  const inferredProjectDir = extractClaudeProjectLabel(filePath);

  const pendingByKey = new Map<string, PendingEntry>();
  const requestKeys = new Map<string,string>();
  const msgIdToKey = new Map<string, string>();
  const order: string[] = [];

  let lineIdx = 0;
  let customTitle = false;
  let aiTitle = false;
  for (const rawLine of logLines(filePath)) {
    lineIdx++;
    const entry = parseObject(rawLine);
    if (!entry) continue;
    if (entry.type === 'custom-title') {
      title.set(entry.customTitle);
      customTitle = true;
    } else if (!customTitle && entry.type === 'ai-title') {
      title.set(entry.aiTitle);
      aiTitle = true;
    } else if (!customTitle && !aiTitle && entry.type === 'summary') title.set(entry.summary);
    const msg = entry.message as Record<string, unknown> | undefined;
    if (!msg || typeof msg !== 'object') continue;
    if (entry.type === 'user' && !entry.isMeta) title.user(msg.content);
    const usage = msg.usage as Record<string, unknown> | undefined;
    if (!usage || typeof usage !== 'object') continue;

    const rawModel = typeof msg.model === 'string' ? msg.model.trim() : '';
    if (!rawModel || isPlaceholderOrSyntheticModel(rawModel)) continue;

    const input = safeNonNegInt(usage.input_tokens);
    const rawOutput = safeNonNegInt(usage.output_tokens);
    const hasCache = usage.cache_read_input_token_count != null || usage.cache_read_input_tokens != null;
    const cacheRead = safeNonNegInt(usage.cache_read_input_token_count ?? usage.cache_read_input_tokens);

    // Fix 2.1: Read both ephemeral_5m and ephemeral_1h inside nested cache_creation
    const ccObj = usage.cache_creation as Record<string, unknown> | undefined;
    const e5m = ccObj ? safeNonNegInt(ccObj.ephemeral_5m_input_tokens) : 0;
    const e1h = ccObj ? safeNonNegInt(ccObj.ephemeral_1h_input_tokens) : 0;
    const reportedCc = safeNonNegInt(usage.cache_creation_input_tokens);
    const cacheWrite = Math.max(reportedCc, e5m + e1h);
    const cacheWrite1h = Math.min(cacheWrite, e1h);

    // Anthropic output_tokens already includes thinking tokens when output_tokens_details is present
    const outDetails = usage.output_tokens_details as Record<string, unknown> | undefined;
    const thinking = outDetails ? safeNonNegInt(outDetails.thinking_tokens) : 0;
    const output = rawOutput; // Merge cumulative counters before separating reasoning.

    if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && thinking === 0) {
      continue;
    }

    const tsMs = parseTimestampMs(entry.timestamp) ?? fallbackTs;
    const sessionId =
      (typeof entry.sessionId === 'string' && entry.sessionId.trim()) || stemSessionId;
    const msgId = typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim() : undefined;
    const reqId =
      typeof entry.requestId === 'string' && entry.requestId.trim()
        ? entry.requestId.trim()
        : undefined;
    const uuid = typeof entry.uuid === 'string' && entry.uuid.trim() ? entry.uuid.trim() : undefined;

    // Early streaming chunks may carry only one of the two identifiers.
    const requestKey = reqId ? requestKeys.get(reqId) : undefined;
    const linked = requestKey && pendingByKey.get(requestKey);
    const canonicalKey = (msgId && msgIdToKey.get(msgId)) ||
      (requestKey && (!msgId || !linked || !linked.msgId || linked.msgId === msgId) && requestKey) ||
      JSON.stringify(msgId ? ['msg',msgId] : reqId ? ['req',reqId] : uuid ? ['uuid',uuid] : ['line',sessionId,lineIdx]);
    if (msgId) msgIdToKey.set(msgId, canonicalKey);
    if (reqId) requestKeys.set(reqId, canonicalKey);

    const explicitProvider =
      (typeof msg.providerId === 'string' && msg.providerId) ||
      (typeof msg.provider === 'string' && msg.provider) ||
      (typeof entry.providerId === 'string' && entry.providerId) ||
      (typeof entry.provider === 'string' && entry.provider) ||
      undefined;

    const modelId = normalizeModelId(rawModel);
    const providerId = inferProviderFromModel(modelId, explicitProvider);

    const cwd = typeof entry.cwd === 'string' ? entry.cwd : undefined;
    const ws = cwd ? normalizeWorkspace(cwd) : inferredProjectDir;

    const isSidechain = entry.isSidechain === true;
    const agentRole = isSidechain
      ? sidechainRole ||
        (typeof entry.agentId === 'string' && entry.agentId.trim()
          ? `subagent:${entry.agentId.trim()}`
          : 'claude-subagent')
      : undefined;

    const existing = pendingByKey.get(canonicalKey);
    if (existing) {
      // Streaming updates monotonically increase token usage; take the final/max snapshot
      existing.msgId ??= msgId;
      existing.hasCache ||= hasCache;
      existing.input = Math.max(existing.input, input);
      existing.output = Math.max(existing.output, output);
      existing.cacheRead = Math.max(existing.cacheRead, cacheRead);
      existing.cacheWrite = Math.max(existing.cacheWrite, cacheWrite);
      existing.cacheWrite1h = Math.max(existing.cacheWrite1h, cacheWrite1h);
      existing.reasoning = Math.max(existing.reasoning, thinking);
      existing.timestampMs = Math.max(existing.timestampMs, tsMs);
      if (!existing.reqId && reqId) existing.reqId = reqId;
      if (!existing.workspaceKey && ws.key) {
        existing.workspaceKey = ws.key;
        existing.workspaceLabel = ws.label;
      }
    } else {
      order.push(canonicalKey);
      pendingByKey.set(canonicalKey, {
        key: canonicalKey,
        hasCache,
        msgId,
        reqId,
        rawModel,
        modelId,
        providerId,
        sessionId,
        timestampMs: tsMs,
        input,
        output,
        cacheRead,
        cacheWrite,
        cacheWrite1h,
        reasoning: thinking,
        agentRole,
        workspaceKey: ws.key,
        workspaceLabel: ws.label,
      });
    }
  }

  const out: UnifiedMessage[] = [];
  for (const key of order) {
    const p = pendingByKey.get(key)!;
    const { date, hour } = toLocalDateAndHour(p.timestampMs);
    const dedupKey = JSON.stringify(['claude', p.msgId ? ['message',p.msgId] :
      p.reqId ? ['request',p.reqId] : [p.sessionId,p.key]]);

    out.push({
      client: 'claude',
      modelId: p.modelId,
      rawModelId: p.rawModel,
      providerId: p.providerId,
      sessionId: p.sessionId,
      sessionTitle: title.value,
      timestampMs: p.timestampMs,
      date,
      hour,
      tokens: {
        input: p.input,
        output: Math.max(0, p.output - p.reasoning),
        cacheRead: p.cacheRead,
        cacheWrite: p.cacheWrite,
        cacheWrite1h: p.cacheWrite1h,
        reasoning: p.reasoning,
      },
      cacheDataComplete: p.hasCache,
      costUsd: 0,
      costSource: 'unpriced',
      agentRole: p.agentRole,
      workspaceKey: p.workspaceKey,
      workspaceLabel: p.workspaceLabel,
      dedupKey,
    });
  }

  return out;
}

function extractClaudeProjectLabel(filePath: string): { key?: string; label?: string } {
  const parts = filePath.split(/[\\/]/);
  const idx = parts.findIndex((p) => p.toLowerCase() === 'projects');
  if (idx >= 0 && idx + 1 < parts.length) {
    const slug = parts[idx + 1]!;
    if (slug && !slug.endsWith('.jsonl')) {
      const tokens = slug.split('-').filter(Boolean);
      const leaf = tokens[tokens.length - 1] || slug;
      return { key: `claude-project:${slug.toLowerCase()}`, label: leaf };
    }
  }
  return {};
}
