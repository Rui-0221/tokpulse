import fs from 'node:fs';
import path from 'node:path';
import type { AgentId, UnifiedMessage } from '../../shared/types.js';
import { inferProviderFromModel, normalizeModelId } from '../pricing/aliases.js';
import { normalizeWorkspace, toLocalDateAndHour } from '../utils/paths.js';
import {
  clampProtoCount,
  decodeProtoTimestampMs,
  getProtoMessage,
  getProtoString,
  getProtoVarint,
} from '../utils/protobuf.js';
import { sqliteTableExists, withReadOnlySqlite } from '../utils/sqlite.js';

import { SessionTitle } from '../utils/title.js';

const ROUTING_LABELS = new Set(['gemini-default', 'auto']);

const DISPLAY_LABEL_FALLBACKS: Record<string, string> = {
  'Gemini 3.5 Flash (Low)': 'gemini-3.5-flash-extra-low',
  'Gemini 3.5 Flash (Medium)': 'gemini-3.5-flash-medium',
  'Gemini 3.5 Flash (High)': 'gemini-3.5-flash-high',
  'Gemini 4 Neon (XHigh)': 'gemini-4-neon',
  'Gemini 4 Neon (High)': 'gemini-4-neon',
  'Gemini 4 Hydrogen (High)': 'gemini-4-hydrogen',
  'Gemini 4 Hydrogen (Medium)': 'gemini-4-hydrogen',
  'Gemini 4 Hydrogen (Low)': 'gemini-4-hydrogen',
  'Gemini 4 Argon (High)': 'gemini-4-argon',
  'Gemini 4 Carbon (High)': 'gemini-4-carbon',
};

function isRoutingLabel(model: string): boolean {
  return ROUTING_LABELS.has(model.trim().toLowerCase());
}

/**
 * Pure passive read-only SQLite + zero-dep protobuf parser for Antigravity IDE
 * (`~/.gemini/antigravity/conversations/*.db`) and Antigravity CLI
 * (`~/.gemini/antigravity-cli/conversations/*.db`).
 *
 * ZERO risk-control guarantee:
 * - Never inspects running processes or CSRF tokens.
 * - Never calls loopback Language Server Connect-RPC endpoints.
 * - Never reads OAuth tokens or calls `daily-cloudcode-pa.googleapis.com`.
 */
export function parseAntigravityDb(
  dbPath: string,
  client: Extract<AgentId, 'antigravity' | 'antigravity-cli'>,
): UnifiedMessage[] {
  let mtimeMs: number;
  try {
    const st = fs.statSync(dbPath);
    if (!st.isFile() || st.size === 0) return [];
    mtimeMs = Math.floor(st.mtimeMs);
  } catch {
    return [];
  }

  const sessionId = path.basename(dbPath, path.extname(dbPath)) || 'unknown';

  const result = withReadOnlySqlite(dbPath, (db) => {
    if (!sqliteTableExists(db, 'gen_metadata')) {
      return [];
    }

    // 1. Read session-level created-at & workspace URI from `trajectory_metadata_blob`
    const title = new SessionTitle();
    let sessionFallbackMs = mtimeMs > 0 ? mtimeMs : Date.now();
    let workspaceKey: string | undefined;
    let workspaceLabel: string | undefined;

    if (sqliteTableExists(db, 'trajectory_metadata_blob')) {
      try {
        const metaRow = db
          .prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1')
          .get() as { data?: Uint8Array } | undefined;
        if (metaRow?.data) {
          const blob = Buffer.from(metaRow.data);
          const created = decodeProtoTimestampMs(getProtoMessage(blob, 2));
          if (created && created > 0) sessionFallbackMs = created;
          const task = getProtoMessage(blob, 8);
          if (task) title.set(getProtoString(task, 2));
          const folder = getProtoMessage(blob, 1);
          const uri = folder ? getProtoString(folder, 1) : null;
          if (uri) {
            const ws = normalizeWorkspace(uri);
            workspaceKey = ws.key;
            workspaceLabel = ws.label;
          }
        }
      } catch {
        // optional metadata table
      }
    }

    // 2. Read per-turn execution timestamps from `steps` (step_type = 15 = PLANNER_RESPONSE)
    const tsByResponseId = new Map<string, number>();
    const tsByGenIdx = new Map<number, number>();
    if (sqliteTableExists(db, 'steps')) {
      if (!title.value) {
        try {
          // Step 14 contains the user's request at step_payload.19.2. Never use generated output.
          const rows = db.prepare('SELECT step_payload FROM steps WHERE step_type = 14 ORDER BY idx LIMIT 8');
          for (const row of rows.iterate()) {
            if (!(row.step_payload instanceof Uint8Array)) continue;
            const user = getProtoMessage(Buffer.from(row.step_payload), 19);
            if (user) title.user(getProtoString(user, 2));
            if (title.value) break;
          }
        } catch { /* Older schemas may omit step_payload. */ }
      }
      try {
        const stepRows = db
          .prepare('SELECT metadata FROM steps WHERE step_type = 15 AND metadata IS NOT NULL')
          .iterate() as Iterable<{ metadata?: Uint8Array }>;
        for (const sr of stepRows) {
          if (!sr.metadata) continue;
          const blob = Buffer.from(sr.metadata);
          const tsMs = decodeProtoTimestampMs(getProtoMessage(blob, 1));
          if (!tsMs) continue;
          const m9 = getProtoMessage(blob, 9);
          const respId = m9 ? getProtoString(m9, 11) : null;
          if (respId) tsByResponseId.set(respId, tsMs);
          const m20 = getProtoMessage(blob, 20);
          const genIdx = m20 ? getProtoVarint(m20, 3) : null;
          if (genIdx !== null) tsByGenIdx.set(clampProtoCount(genIdx), tsMs);
        }
      } catch {
        // optional steps timestamp enrichment
      }
    }

    // 3. Buffer `gen_metadata` blobs so missing #19 responseModel rows can recover from siblings
    const generations = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx');
    const genRows = () => generations.iterate() as Iterable<{ idx?: number; data?: Uint8Array }>;

    const byDisplayLabel = new Map<string, string | null>();
    const distinctModels = new Set<string>();
    const unresolvedLabels: string[] = [];

    for (const row of genRows()) {
      if (!row.data) continue;
      const chatModel = getProtoMessage(Buffer.from(row.data), 1);
      if (!chatModel) continue;
      const label = getProtoString(chatModel, 21);
      const rawModel = getProtoString(chatModel, 19);
      if (!rawModel || isRoutingLabel(rawModel)) {
        if (label) unresolvedLabels.push(label);
        continue;
      }
      const canon = normalizeModelId(rawModel);
      distinctModels.add(canon);
      if (label) {
        if (!byDisplayLabel.has(label)) {
          byDisplayLabel.set(label, rawModel);
        } else {
          const prev = byDisplayLabel.get(label);
          if (prev && normalizeModelId(prev) !== canon) {
            byDisplayLabel.set(label, null); // ambiguous label across distinct models
          }
        }
      }
    }

    const everyLabelResolved = unresolvedLabels.every((l) => Boolean(byDisplayLabel.get(l)));
    const soleModel =
      distinctModels.size === 1 && everyLabelResolved ? [...distinctModels][0]! : null;

    // 4. Decode each generation row into UnifiedMessage
    const out: UnifiedMessage[] = [];
    const seenRespIds = new Set<string>();

    for (const row of genRows()) {
      if (!row.data) continue;
      const blob = Buffer.from(row.data);
      const chatModel = getProtoMessage(blob, 1);
      if (!chatModel) continue;
      const usage = getProtoMessage(chatModel, 4);
      if (!usage) continue;

      const input = clampProtoCount(getProtoVarint(usage, 2));
      const totalOut = clampProtoCount(getProtoVarint(usage, 3));
      const cacheWrite = clampProtoCount(getProtoVarint(usage, 4));
      const cacheRead = clampProtoCount(getProtoVarint(usage, 5));
      const reasoning = clampProtoCount(getProtoVarint(usage, 9));
      const respOut = clampProtoCount(getProtoVarint(usage, 10));
      const output = respOut > 0 ? respOut : Math.max(0, totalOut - reasoning);

      if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0 && reasoning === 0) {
        continue;
      }

      const respId = getProtoString(usage, 11);
      if (respId) {
        if (seenRespIds.has(respId)) continue;
        seenRespIds.add(respId);
      }

      // Per-generation wall-clock timestamp: chatModel.#9.#4 -> steps by respId -> steps by idx -> session created
      const m9 = getProtoMessage(chatModel, 9);
      const explicitTs = m9 ? decodeProtoTimestampMs(getProtoMessage(m9, 4)) : null;
      const timestampMs =
        explicitTs ??
        (respId ? tsByResponseId.get(respId) : undefined) ??
        (typeof row.idx === 'number' ? tsByGenIdx.get(row.idx) : undefined) ??
        sessionFallbackMs;

      const directModel = getProtoString(chatModel, 19);
      const label = getProtoString(chatModel, 21);

      let rawModel: string | null = null;
      if (directModel && !isRoutingLabel(directModel)) {
        rawModel = directModel;
      } else if (label && byDisplayLabel.get(label)) {
        rawModel = byDisplayLabel.get(label)!;
      } else if (!label && soleModel) {
        rawModel = soleModel;
      } else if (label && DISPLAY_LABEL_FALLBACKS[label]) {
        rawModel = DISPLAY_LABEL_FALLBACKS[label]!;
      } else {
        rawModel = directModel || 'unknown';
      }

      const modelId = normalizeModelId(rawModel);
      const providerId = inferProviderFromModel(modelId);
      const { date, hour } = toLocalDateAndHour(timestampMs);

      out.push({
        client,
        modelId,
        rawModelId: rawModel,
        providerId,
        sessionId,
        sessionTitle: title.value,
        timestampMs,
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
        workspaceKey,
        workspaceLabel,
        dedupKey: respId ? `${client}:resp:${respId}` : `${client}:${sessionId}:idx:${row.idx ?? out.length}`,
      });
    }

    return out;
  });

  return result.ok ? result.value : [];
}
