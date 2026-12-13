import fs from 'node:fs';
import { parseObject } from '../utils/log.js';
import { cleanTitle } from '../utils/title.js';
import type { UnifiedMessage } from '../../shared/types.js';
import { inferProviderFromModel, isPlaceholderOrSyntheticModel, normalizeModelId } from '../pricing/aliases.js';
import {
  normalizeWorkspace,
  parseTimestampMs,
  safeNonNegInt,
  toLocalDateAndHour,
} from '../utils/paths.js';
import { sqliteTableExists, withReadOnlySqlite } from '../utils/sqlite.js';

function parseOpenCodePayload(
  rawObj: Record<string, unknown>,
  fallbackId: string,
  fallbackSessionId: string,
  fallbackTsMs: number,
  sessionDirectory?: string | null,
): UnifiedMessage | null {
  const role = typeof rawObj.role === 'string' ? rawObj.role : undefined;
  if (role && role !== 'assistant') return null;

  const tokensObj = rawObj.tokens as Record<string, unknown> | undefined;
  if (!tokensObj || typeof tokensObj !== 'object') return null;

  const modelObj = rawObj.model as Record<string, unknown> | undefined;
  const rawModel =
    (typeof rawObj.modelID === 'string' && rawObj.modelID.trim()) ||
    (typeof rawObj.modelId === 'string' && rawObj.modelId.trim()) ||
    (modelObj && typeof modelObj.modelID === 'string' && modelObj.modelID.trim()) ||
    (modelObj && typeof modelObj.id === 'string' && modelObj.id.trim()) ||
    '';
  if (!rawModel || isPlaceholderOrSyntheticModel(rawModel)) return null;

  const rawProvider =
    (typeof rawObj.providerID === 'string' && rawObj.providerID.trim()) ||
    (typeof rawObj.providerId === 'string' && rawObj.providerId.trim()) ||
    (modelObj && typeof modelObj.providerID === 'string' && modelObj.providerID.trim()) ||
    undefined;

  const cacheObj = tokensObj.cache as Record<string, unknown> | undefined;
  const input = safeNonNegInt(tokensObj.input);
  const output = safeNonNegInt(tokensObj.output);
  const reasoning = safeNonNegInt(tokensObj.reasoning);
  const cacheRead = cacheObj ? safeNonNegInt(cacheObj.read) : 0;
  const cacheWrite = cacheObj ? safeNonNegInt(cacheObj.write) : 0;
  const cacheDataComplete = cacheObj != null;

  if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && reasoning === 0) {
    return null;
  }

  const timeObj = rawObj.time as Record<string, unknown> | undefined;
  const tsMs =
    parseTimestampMs(timeObj?.created) ??
    parseTimestampMs(rawObj.created) ??
    fallbackTsMs;

  const msgId = (typeof rawObj.id === 'string' && rawObj.id.trim()) || fallbackId;
  const sessionId =
    (typeof rawObj.sessionID === 'string' && rawObj.sessionID.trim()) ||
    (typeof rawObj.session_id === 'string' && rawObj.session_id.trim()) ||
    fallbackSessionId;

  const pathObj = rawObj.path as Record<string, unknown> | undefined;
  const wsRaw =
    (pathObj && typeof pathObj.root === 'string' && !/^(?:[A-Za-z]:)?[\\/]?$/.test(pathObj.root) && pathObj.root) ||
    (pathObj && typeof pathObj.cwd === 'string' && pathObj.cwd) ||
    sessionDirectory ||
    undefined;
  const ws = normalizeWorkspace(wsRaw);

  const agentRole =
    (typeof rawObj.agent === 'string' && rawObj.agent.trim()) ||
    (typeof rawObj.mode === 'string' && rawObj.mode.trim()) ||
    undefined;

  const reportedCost =
    typeof rawObj.cost === 'number' && Number.isFinite(rawObj.cost) && rawObj.cost > 0
      ? rawObj.cost
      : 0;

  const modelId = normalizeModelId(rawModel);
  const providerId = inferProviderFromModel(modelId, rawProvider);
  const { date, hour } = toLocalDateAndHour(tsMs);

  return {
    client: 'opencode',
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
    cacheDataComplete,
    costUsd: reportedCost,
    costSource: reportedCost > 0 ? 'provider' : 'unpriced',
    agentRole,
    workspaceKey: ws.key,
    workspaceLabel: ws.label,
    dedupKey: JSON.stringify(['opencode',sessionId,msgId]),
  };
}

/** Parse OpenCode SQLite (`opencode.db`, `opencode-stable.db`, etc.) strictly read-only. */
export function parseOpenCodeSqlite(dbPath: string): UnifiedMessage[] {
  const res = withReadOnlySqlite(dbPath, (db) => {
    const out: UnifiedMessage[] = [];
    const columns = (table: string) => new Set(db.prepare('PRAGMA table_info(' + table + ')')
      .all().map(c => c.name));
    const sessions = new Map<string, {directory?:string; title?:string}>();
    const sc = columns('session');
    if (sc.has('id')) {
      const fields = ['id','directory','title'].filter(f => sc.has(f));
      for (const r of db.prepare('SELECT ' + fields.join(',') + ' FROM session').iterate()) {
        sessions.set(String(r.id), { directory: typeof r.directory === 'string' ? r.directory : undefined,
          title: cleanTitle(r.title) });
      }
    }
    const fallback = Math.floor(fs.statSync(dbPath).mtimeMs);
    for (const table of ['message','session_message']) {
      if (!sqliteTableExists(db, table)) continue;
      const cols = columns(table);
      if (!cols.has('data')) continue;
      const fields = ['id','session_id','time_created','data'].filter(f => cols.has(f));
      const where = cols.has('type') ? " WHERE type = 'assistant'" : '';
      const rows = db.prepare('SELECT ' + fields.join(',') + ' FROM ' + table + where).iterate();
      for (const r of rows) {
        const parsed = typeof r.data === 'string' ? parseObject(r.data) : undefined;
        if (!parsed) continue;
        const id = String(r.session_id ?? parsed.sessionID ?? 'unknown');
        const session = sessions.get(id);
        const msg = parseOpenCodePayload(parsed, String(r.id ?? table + out.length), id,
          parseTimestampMs(r.time_created) ?? fallback, session?.directory);
        if (msg) out.push({...msg, sessionTitle: session?.title ?? cleanTitle(parsed.sessionTitle)});
      }
    }
    return out;
  });

  return res.ok ? res.value : [];
}

/** Parse legacy OpenCode JSON message file (`storage/message/*.json`). */
export function parseOpenCodeLegacyJson(filePath: string): UnifiedMessage[] {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > 16 * 1024 * 1024) return [];
  } catch {
    return [];
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
    if (parsed.role !== 'assistant') return [];
    const msg = parseOpenCodePayload(
      parsed,
      `legacy:${filePath}`,
      'unknown',
      Math.floor(stat.mtimeMs),
    );
    return msg ? [{...msg, sessionTitle:cleanTitle(parsed.sessionTitle)}] : [];
  } catch {
    return [];
  }
}
