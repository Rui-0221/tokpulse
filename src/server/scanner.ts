import fs from 'node:fs';
import path from 'node:path';
import {
  AGENT_LABELS,
  sumTokens,
  type AgentId,
  type SourceDiagnostic,
  type UnifiedMessage,
} from '../shared/types.js';
import { parseAntigravityDb } from './parsers/antigravity.js';
import {
  parseClineFamilyFile,
  parseCopilotOtelFile,
  parseCopilotSessionDb,
  parseCursorOfflineCsv,
  parseGeminiFile,
  parseGenericAgentJsonl,
  parseHermesDb,
} from './parsers/additional.js';
import { parseClaudeFile } from './parsers/claude.js';
import { parseCodexFile } from './parsers/codex.js';
import { dshVersionRank, parseDshFile } from './parsers/dsh.js';
import { parseOpenCodeLegacyJson, parseOpenCodeSqlite } from './parsers/opencode.js';
import { PricingEngine } from './pricing/engine.js';
import {
  getHomeDir,
  getTokPulseConfigDir,
  walkFilesSafe,
  writeFileAtomic,
} from './utils/paths.js';

import { logLines, parseObject } from './utils/log.js';
import { cleanTitle } from './utils/title.js';

const SCAN_CACHE_VERSION = 6;

function fileSignature(file: string, client: AgentId): string {
  const paths = [file];
  if (/\.db$/i.test(file)) paths.push(file + '-wal', file + '-shm');
  if (client === 'claude') paths.push(file.replace(/\.jsonl$/i, '.meta.json'));
  return paths.map(p => {
    const st = fs.statSync(p, {bigint:true, throwIfNoEntry:false});
    return st ? [st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':') : '-';
  }).join('|');
}

function readCodexTitles(root: string) {
  const titles = new Map<string,string>();
  const file = path.join(root, 'session_index.jsonl');
  try {
    if (!fs.lstatSync(file, {throwIfNoEntry:false})?.isFile()) return titles;
  } catch { return titles; }
  for (const line of logLines(file)) {
    const row = parseObject(line);
    const title = cleanTitle(row?.thread_name ?? row?.title);
    if (typeof row?.id === 'string' && title) titles.set(row.id, title);
  }
  return titles;
}

function validMessages(value: unknown, id: AgentId): value is UnifiedMessage[] {
  return Array.isArray(value) && value.every(m => m?.client === id && typeof m.sessionId === 'string'
    && typeof m.modelId === 'string' && typeof m.providerId === 'string' && typeof m.rawModelId === 'string'
    && Number.isFinite(m.timestampMs) && Number.isFinite(m.costUsd) && typeof m.date === 'string'
    && Number.isInteger(m.hour) && m.hour >= 0 && m.hour < 24
    && ['input','output','cacheRead','cacheWrite','cacheWrite1h','reasoning']
      .every(k => Number.isSafeInteger(m.tokens?.[k]) && m.tokens[k] >= 0));
}

interface CachedFileEntry {
  signature: string;
  /** Parsed usage metadata, with one bounded local title per session. */
  titles: Record<string, string>;
  messages: UnifiedMessage[];
}

interface DiskScanCache {
  version: number;
  timeZone?: string;
  files: Record<string, CachedFileEntry>;
}

export interface ScanResult {
  messages: UnifiedMessage[];
  sources: SourceDiagnostic[];
  scanDurationMs: number;
  cacheHitFiles: number;
  reparsedFiles: number;
  pricingSnapshotDate: string;
  pricingSnapshotSource: string;
}

export interface ScanOptions {
  homeDir?: string;
  useDiskCache?: boolean;
  pricingEngine?: PricingEngine;
}

interface SourceSpec {
  id: AgentId;
  roots: string[];
  zeroRiskMethod: string;
  discoverFiles: (roots: string[]) => string[];
  parseFile: (filePath: string) => UnifiedMessage[];
  notes?: string;
}

function getAppDataRoots(homeDir: string): string[] {
  const roots: string[] = [];
  const push = (p?: string) => {
    if (p && !roots.includes(p)) roots.push(p);
  };
  if (process.platform === 'win32') {
    push((homeDir === getHomeDir() && process.env.APPDATA) || path.join(homeDir, 'AppData', 'Roaming'));
    push((homeDir === getHomeDir() && process.env.LOCALAPPDATA) || path.join(homeDir, 'AppData', 'Local'));
  } else if (process.platform === 'darwin') {
    push(path.join(homeDir, 'Library', 'Application Support'));
  } else {
    push((homeDir === getHomeDir() && process.env.XDG_CONFIG_HOME) || path.join(homeDir, '.config'));
    push((homeDir === getHomeDir() && process.env.XDG_DATA_HOME) || path.join(homeDir, '.local', 'share'));
  }
  return roots;
}

function buildSourceSpecs(homeDir: string): SourceSpec[] {
  const appDataRoots = getAppDataRoots(homeDir);
  const cfgDir = getTokPulseConfigDir(homeDir);
  const local = homeDir === getHomeDir();

  const vscodeGlobalStorageRoots = (extId: string): string[] => {
    const out: string[] = [];
    const editors = ['Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium'];
    for (const base of appDataRoots) {
      for (const ed of editors) {
        const candidate = path.join(base, ed, 'User', 'globalStorage', extId, 'tasks');
        if (fs.existsSync(candidate)) out.push(candidate);
      }
    }
    return out;
  };

  const claudeRoots = [
    ...(local && process.env.CLAUDE_CONFIG_DIR ? [path.join(process.env.CLAUDE_CONFIG_DIR, 'projects')] : []),
    path.join(homeDir, '.claude', 'projects'),
    path.join(homeDir, '.config', 'claude', 'projects'),
  ];

  const codexHome = (local && process.env.CODEX_HOME) || path.join(homeDir, '.codex');
  const codexRoots = [
    path.join(codexHome, 'sessions'),
    path.join(codexHome, 'archived_sessions'),
  ];

  const openCodeRoots = [
    ...(local && process.env.XDG_DATA_HOME ? [path.join(process.env.XDG_DATA_HOME, 'opencode')] : []),
    path.join(homeDir, '.local', 'share', 'opencode'),
    ...(process.platform === 'win32'
      ? [path.join((homeDir === getHomeDir() && process.env.APPDATA) || path.join(homeDir, 'AppData', 'Roaming'), 'opencode')]
      : []),
  ];

  const dshRoots = [
    ...(local && process.env.DSH_HOME ? [path.join(process.env.DSH_HOME, 'sessions')] : []),
    path.join(homeDir, '.dsh', 'sessions'),
  ];

  return [
    {
      id: 'claude',
      roots: claudeRoots,
      zeroRiskMethod: 'Read-only scan of ~/.claude/projects/**/*.jsonl (zero OAuth /api/oauth/usage polling)',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (fp, name) => name.toLowerCase().endsWith('.jsonl')),
      parseFile: parseClaudeFile,
    },
    {
      id: 'codex',
      roots: codexRoots,
      zeroRiskMethod: 'Read-only scan of ~/.codex/sessions & archived_sessions (.jsonl / .jsonl.zst, zero auth.json writes)',
      discoverFiles: (roots) =>
        collectUniqueFiles(
          roots,
          (_fp, name) => {
            const l = name.toLowerCase();
            return l.endsWith('.jsonl') || l.endsWith('.jsonl.zst') || l.endsWith('.jsonl.zstd');
          },
        ),
      parseFile: parseCodexFile,
    },
    {
      id: 'antigravity',
      roots: [path.join(homeDir, '.gemini', 'antigravity', 'conversations')],
      zeroRiskMethod: 'Read-only SQLite + local protobuf decode (zero RPC, zero CSRF sniffing, zero Google OAuth)',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase().endsWith('.db')),
      parseFile: (fp) => parseAntigravityDb(fp, 'antigravity'),
    },
    {
      id: 'antigravity-cli',
      roots: [path.join(homeDir, '.gemini', 'antigravity-cli', 'conversations')],
      zeroRiskMethod: 'Read-only SQLite + local protobuf decode (zero RPC, zero Google cloud calls)',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase().endsWith('.db')),
      parseFile: (fp) => parseAntigravityDb(fp, 'antigravity-cli'),
    },
    {
      id: 'opencode',
      roots: openCodeRoots,
      zeroRiskMethod: 'Read-only SQLite (PRAGMA query_only=ON) on opencode*.db + legacy JSON',
      discoverFiles: (roots) => {
        const files: string[] = [];
        for (const root of roots) {
          if (!fs.existsSync(root)) continue;
          try {
            const entries = fs.readdirSync(root, { withFileTypes: true });
            for (const e of entries) {
              if (e.isFile() && /^opencode.*\.db$/i.test(e.name)) {
                files.push(path.join(root, e.name));
              }
            }
          } catch {
            // ignore
          }
          const legacyDir = path.join(root, 'storage', 'message');
          if (fs.existsSync(legacyDir)) {
            files.push(
              ...walkFilesSafe(legacyDir, {
                maxDepth: 4,
                predicate: (_fp, name) => name.toLowerCase().endsWith('.json'),
              }),
            );
          }
        }
        return dedupePaths(files);
      },
      parseFile: (fp) =>
        fp.toLowerCase().endsWith('.db') ? parseOpenCodeSqlite(fp) : parseOpenCodeLegacyJson(fp),
    },
    {
      id: 'dsh',
      roots: dshRoots,
      zeroRiskMethod: 'Read-only RFC 8878 multi-frame Zstd / JSONL parse of ~/.dsh/sessions',
      discoverFiles: (roots) => {
        const all = collectUniqueFiles(roots, (_fp, name) => {
          const l = name.toLowerCase();
          return l.startsWith('session.') && (l.endsWith('.jsonl') || l.endsWith('.jsonl.zstd') || l.endsWith('.jsonl.zst'));
        });
        // Within each session directory, keep ONLY the highest schema version (e.g., session.v4 over session.v3/session.jsonl)
        const bestByDir = new Map<string, { file: string; rank: number }>();
        for (const f of all) {
          const dir = process.platform === 'win32' ? path.dirname(f).toLowerCase() : path.dirname(f);
          const rank = dshVersionRank(f);
          const cur = bestByDir.get(dir);
          if (!cur || rank > cur.rank) {
            bestByDir.set(dir, { file: f, rank });
          }
        }
        return Array.from(bestByDir.values()).map((x) => x.file);
      },
      parseFile: parseDshFile,
    },
    {
      id: 'gemini',
      roots: [path.join(homeDir, '.gemini', 'tmp')],
      zeroRiskMethod: 'Read-only scan of ~/.gemini/tmp/**/chats/*.{json,jsonl} (zero Cloud Code API calls)',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (fp, name) => {
          const l = name.toLowerCase();
          return (
            (l.endsWith('.json') || l.endsWith('.jsonl')) &&
            (fp.toLowerCase().includes(`${path.sep}chats${path.sep}`) || l.startsWith('session-'))
          );
        }),
      parseFile: parseGeminiFile,
    },
    {
      id: 'copilot',
      roots: [path.join(homeDir, '.copilot')],
      zeroRiskMethod: 'Read-only scan of ~/.copilot/otel/*.jsonl & session-store.db (zero GitHub API calls)',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (fp, name) => {
          const l = name.toLowerCase();
          return (
            l === 'session-store.db' ||
            (l.endsWith('.jsonl') && fp.toLowerCase().includes(`${path.sep}otel${path.sep}`))
          );
        }),
      parseFile: (fp) =>
        fp.toLowerCase().endsWith('.db') ? parseCopilotSessionDb(fp) : parseCopilotOtelFile(fp),
    },
    {
      id: 'cline',
      roots: vscodeGlobalStorageRoots('saoudrizwan.claude-dev'),
      zeroRiskMethod: 'Read-only scan of Cline task ui_messages.json',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase() === 'ui_messages.json'),
      parseFile: (fp) => parseClineFamilyFile(fp, 'cline'),
    },
    {
      id: 'roocode',
      roots: vscodeGlobalStorageRoots('rooveterinaryinc.roo-cline'),
      zeroRiskMethod: 'Read-only scan of Roo Code task ui_messages.json',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase() === 'ui_messages.json'),
      parseFile: (fp) => parseClineFamilyFile(fp, 'roocode'),
    },
    {
      id: 'kilocode',
      roots: vscodeGlobalStorageRoots('kilocode.kilo-code'),
      zeroRiskMethod: 'Read-only scan of Kilo Code task ui_messages.json',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase() === 'ui_messages.json'),
      parseFile: (fp) => parseClineFamilyFile(fp, 'kilocode'),
    },
    {
      id: 'kimi',
      roots: [path.join(homeDir, '.kimi', 'sessions')],
      zeroRiskMethod: 'Read-only scan of ~/.kimi/sessions/**/wire.jsonl (zero OAuth refresh)',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase() === 'wire.jsonl'),
      parseFile: (fp) => parseGenericAgentJsonl(fp, 'kimi', 'moonshot'),
    },
    {
      id: 'qwen',
      roots: [path.join(homeDir, '.qwen', 'projects')],
      zeroRiskMethod: 'Read-only scan of ~/.qwen/projects/**/*.jsonl',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase().endsWith('.jsonl')),
      parseFile: (fp) => parseGenericAgentJsonl(fp, 'qwen', 'qwen'),
    },
    {
      id: 'pi',
      roots: [path.join(homeDir, '.pi', 'agent', 'sessions')],
      zeroRiskMethod: 'Read-only scan of ~/.pi/agent/sessions/**/*.jsonl',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase().endsWith('.jsonl')),
      parseFile: (fp) => parseGenericAgentJsonl(fp, 'pi'),
    },
    {
      id: 'omp',
      roots: [path.join(homeDir, '.omp', 'agent', 'sessions')],
      zeroRiskMethod: 'Read-only scan of ~/.omp/agent/sessions/**/*.jsonl',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase().endsWith('.jsonl')),
      parseFile: (fp) => parseGenericAgentJsonl(fp, 'omp'),
    },
    {
      id: 'hermes',
      roots: [path.join(homeDir, '.hermes')],
      zeroRiskMethod: 'Read-only SQLite scan of ~/.hermes/state.db',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase() === 'state.db'),
      parseFile: parseHermesDb,
    },
    {
      id: 'openclaw',
      roots: [path.join(homeDir, '.openclaw', 'agents')],
      zeroRiskMethod: 'Read-only scan of ~/.openclaw/agents/**/*.jsonl',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase().endsWith('.jsonl')),
      parseFile: (fp) => parseGenericAgentJsonl(fp, 'openclaw'),
    },
    {
      id: 'cursor-import',
      roots: [path.join(cfgDir, 'imports', 'cursor')],
      zeroRiskMethod: 'Offline user-exported CSV import only (zero Cursor cookies / zero API scraping)',
      discoverFiles: (roots) =>
        collectUniqueFiles(roots, (_fp, name) => name.toLowerCase().endsWith('.csv')),
      parseFile: parseCursorOfflineCsv,
      notes: 'Optional: drop CSV exported manually from Cursor dashboard into imports/cursor/.',
    },
  ];
}

function collectUniqueFiles(
  roots: string[],
  predicate: (filePath: string, fileName: string) => boolean,
): string[] {
  const collected: string[] = [];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    collected.push(...walkFilesSafe(r, { maxDepth: 8, predicate }));
  }
  return dedupePaths(collected);
}

function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const key = process.platform === 'win32' ? p.toLowerCase() : p;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(p);
    }
  }
  return out;
}

function loadDiskCache(cachePath: string, timeZone: string): DiskScanCache {
  if (!fs.existsSync(cachePath)) return { version: SCAN_CACHE_VERSION, files: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as DiskScanCache;
    if (parsed && parsed.version === SCAN_CACHE_VERSION && parsed.timeZone === timeZone && parsed.files && typeof parsed.files === 'object') {
      return parsed;
    }
  } catch {
    // Recreate clean cache if corrupted
  }
  return { version: SCAN_CACHE_VERSION, files: {} };
}

/**
 * Scan all passive local AI agent logs with zero outbound network calls,
 * zero credential reads, and incremental mtime/size disk caching.
 */
export function scanAllLocalAgents(options: ScanOptions = {}): ScanResult {
  const start = performance.now();
  const homeDir = getHomeDir(options.homeDir);
  const useDiskCache = options.useDiskCache ?? true;
  const pricing = options.pricingEngine ?? new PricingEngine(homeDir);
  const cfgDir = getTokPulseConfigDir(homeDir);
  const cachePath = path.join(cfgDir, 'scan-cache-v1.json');

  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const diskCache = useDiskCache ? loadDiskCache(cachePath, timeZone) : { version: SCAN_CACHE_VERSION, files: {} };
  const nextCacheFiles: Record<string, CachedFileEntry> = {};

  const specs = buildSourceSpecs(homeDir);
  const allMessages: UnifiedMessage[] = [];
  const globalDedup = new Map<string,number>();
  const sources: SourceDiagnostic[] = [];

  let cacheHitFiles = 0;
  let reparsedFiles = 0;
  let cacheDirty = false;

  for (const spec of specs) {
    const existingRoots = spec.roots.filter((r) => fs.existsSync(r));
    if (existingRoots.length === 0) {
      sources.push({
        id: spec.id,
        label: AGENT_LABELS[spec.id],
        status: 'not-found',
        pathsScanned: spec.roots,
        filesFound: 0,
        filesParsed: 0,
        filesSkipped: 0,
        messagesExtracted: 0,
        duplicatesRemoved: 0,
        zeroRiskMethod: spec.zeroRiskMethod,
        notes: spec.notes,
      });
      continue;
    }

    const files = spec.discoverFiles(existingRoots).sort();
    const codexTitles = spec.id === 'codex' ? readCodexTitles(path.dirname(existingRoots[0]!)) : undefined;
    let filesParsed = 0;
    let filesSkipped = 0;
    let messagesExtracted = 0;
    let duplicatesRemoved = 0;

    for (const filePath of files) {
      const cacheKey = spec.id + '::' + (process.platform === 'win32' ? filePath.toLowerCase() : filePath);
      let rawMessages: UnifiedMessage[];
      let titles: Record<string,string> = Object.create(null);
      try {
        const signature = useDiskCache ? fileSignature(filePath, spec.id) : '';
        const cached = diskCache.files[cacheKey];
        if (cached && cached.signature === signature && cached.titles
            && Object.values(cached.titles).every(t => typeof t === 'string' && t.length <= 144)
            && validMessages(cached.messages, spec.id)) {
          rawMessages = cached.messages;
          titles = cached.titles;
          cacheHitFiles++;
          nextCacheFiles[cacheKey] = cached;
        } else {
          rawMessages = spec.parseFile(filePath);
          reparsedFiles++;
          // Do not persist a transient empty DB read or the result of a changing file.
          if (useDiskCache && (rawMessages.length || !/\.db$/i.test(filePath))
              && signature === fileSignature(filePath, spec.id)) {
            const messages = rawMessages.map(({sessionTitle, ...message}) => {
              if (sessionTitle) titles[message.sessionId] = sessionTitle;
              return message;
            });
            nextCacheFiles[cacheKey] = {signature, titles, messages};
            cacheDirty = true;
          }
        }
      } catch {
        filesSkipped++;
        continue;
      }

      filesParsed++;

      for (const msg of rawMessages) {
        const previous = msg.dedupKey ? globalDedup.get(msg.dedupKey) : undefined;
        if (previous !== undefined) {
          duplicatesRemoved++;
          const prior = allMessages[previous]!;
          if (msg.client !== 'claude' || sumTokens(prior.tokens) >= sumTokens(msg.tokens)) continue;
        }
        // Price every message using our offline-capable whole-request tiered pricing engine
        const providerReported = msg.costSource === 'provider' && msg.costUsd > 0 ? msg.costUsd : undefined;
        const est = pricing.estimateCall(msg.rawModelId, msg.providerId, msg.tokens, providerReported);

        const priced: UnifiedMessage = {
          ...msg,
          sessionTitle: codexTitles?.get(msg.sessionId) ?? msg.sessionTitle ??
            (Object.hasOwn(titles, msg.sessionId) ? titles[msg.sessionId] : undefined),
          costUsd: est.costUsd,
          costSource: est.costSource,
          pricingMatchedKey: est.matchedKey,
          grossCacheSavingsUsd: est.grossCacheSavingsUsd,
          netCacheSavingsUsd: est.netCacheSavingsUsd,
        };
        if (previous === undefined) {
          if (msg.dedupKey) globalDedup.set(msg.dedupKey, allMessages.length);
          allMessages.push(priced);
          messagesExtracted++;
        } else {
          priced.sessionTitle ??= allMessages[previous]!.sessionTitle;
          allMessages[previous] = priced;
        }
      }
    }

    sources.push({
      id: spec.id,
      label: AGENT_LABELS[spec.id],
      status: messagesExtracted > 0 ? 'active' : 'empty',
      pathsScanned: existingRoots,
      filesFound: files.length,
      filesParsed,
      filesSkipped,
      messagesExtracted,
      duplicatesRemoved,
      zeroRiskMethod: spec.zeroRiskMethod,
      notes: spec.notes,
    });
  }

  // Explicit Zero-Risk policy entry explaining why Cursor Cloud scraping is intentionally disabled
  sources.push({
    id: 'cursor',
    label: AGENT_LABELS.cursor,
    status: 'policy-disabled',
    pathsScanned: [],
    filesFound: 0,
    filesParsed: 0,
    filesSkipped: 0,
    messagesExtracted: 0,
    duplicatesRemoved: 0,
    zeroRiskMethod: 'Blocked by Zero-Risk Policy (never reads state.vscdb cookies or scrapes cursor.com API)',
    notes: 'Cursor does not store token ledgers locally. To include Cursor safely, export CSV from Cursor Web Dashboard into imports/cursor/.',
  });

  // Persist compact metadata scan cache atomically
  if (useDiskCache && (cacheDirty || Object.keys(nextCacheFiles).length !== Object.keys(diskCache.files).length)) {
    try {
      writeFileAtomic(
        cachePath,
        JSON.stringify({ version: SCAN_CACHE_VERSION, timeZone, files: nextCacheFiles }),
      );
    } catch {
      // Cache write failure is non-fatal
    }
  }

  // Sort deterministically by timestamp ascending
  allMessages.sort((a, b) => a.timestampMs - b.timestampMs || a.client.localeCompare(b.client) || a.sessionId.localeCompare(b.sessionId));

  return {
    messages: allMessages,
    sources,
    scanDurationMs: Math.round(performance.now() - start),
    cacheHitFiles,
    reparsedFiles,
    pricingSnapshotDate: pricing.snapshotDate,
    pricingSnapshotSource: pricing.snapshotSource,
  };
}
