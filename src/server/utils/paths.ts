import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export function getHomeDir(overrideHome?: string): string {
  return overrideHome ? path.resolve(overrideHome) : os.homedir();
}

export function getTokPulseConfigDir(homeDir: string = getHomeDir()): string {
  if (process.env.TOKPULSE_CONFIG_DIR?.trim()) {
    return path.resolve(process.env.TOKPULSE_CONFIG_DIR.trim());
  }
  if (process.platform === 'win32') {
    const appData = (homeDir === getHomeDir() && process.env.APPDATA) || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'tokpulse');
  }
  const xdg = (homeDir === getHomeDir() && process.env.XDG_CONFIG_HOME) || path.join(homeDir, '.config');
  return path.join(xdg, 'tokpulse');
}

/**
 * Safely walk a directory tree while refusing to follow symlinks that could
 * cause infinite loops or escape into unintended system directories.
 */
export function walkFilesSafe(
  rootDir: string,
  options: {
    maxDepth?: number;
    maxFiles?: number;
    predicate?: (filePath: string, fileName: string) => boolean;
  } = {},
): string[] {
  const maxDepth = options.maxDepth ?? 8;
  const maxFiles = options.maxFiles ?? 50_000;
  const results: string[] = [];

  if (!fs.existsSync(rootDir)) return results;

  let rootReal: string;
  try {
    rootReal = fs.realpathSync(rootDir);
  } catch {
    return results;
  }

  const visitedDirs = new Set<string>([rootReal]);
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];

  while (stack.length > 0 && results.length < maxFiles) {
    const current = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      // Never follow symlinks during passive scan to eliminate traversal & loop attacks
      if (entry.isSymbolicLink()) continue;

      const fullPath = path.join(current.dir, entry.name);
      if (entry.isDirectory()) {
        if (current.depth < maxDepth) {
          try {
            const real = fs.realpathSync(fullPath);
            if (!visitedDirs.has(real)) {
              visitedDirs.add(real);
              stack.push({ dir: fullPath, depth: current.depth + 1 });
            }
          } catch {
            // Skip unreadable directory
          }
        }
      } else if (entry.isFile()) {
        if (!options.predicate || options.predicate(fullPath, entry.name)) {
          results.push(fullPath);
        }
      }
    }
  }

  return results;
}

/** Normalize a workspace path into a clean canonical key & short display label. */
export function normalizeWorkspace(rawPath?: string | null): {
  key?: string;
  label?: string;
} {
  if (!rawPath || typeof rawPath !== 'string') return {};
  let cleaned = rawPath.trim();
  if (!cleaned) return {};

  // Decode file:// URI (e.g. Antigravity trajectory_metadata_blob)
  if (cleaned.startsWith('file://')) {
    try {
      const url = new URL(cleaned);
      cleaned = decodeURIComponent(url.pathname);
      // Windows /C:/Users/... -> C:/Users/...
      if (/^\/[A-Za-z]:/.test(cleaned)) {
        cleaned = cleaned.slice(1);
      }
    } catch {
      cleaned = cleaned.replace(/^file:\/+/, '');
    }
  }

  // Normalize slashes and trim trailing slash
  cleaned = cleaned.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!cleaned) return {};

  const parts = cleaned.split('/').filter(Boolean);
  const last = parts[parts.length - 1];
  if (!last) return { key: cleaned, label: cleaned };

  // Keep parent/leaf if leaf is too generic (e.g., "app", "src", "web")
  const genericNames = new Set(['app', 'src', 'web', 'api', 'client', 'server', 'workspace']);
  const label =
    genericNames.has(last.toLowerCase()) && parts.length >= 2
      ? `${parts[parts.length - 2]}/${last}`
      : last;

  return {
    key: /^(?:[a-z]:|\/\/)/i.test(cleaned) ? cleaned.toLowerCase() : cleaned,
    label,
  };
}

/** Parse ISO string, epoch seconds, or epoch milliseconds into safe epoch ms. */
export function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Reject absurd future/past years
    const ms = raw >= 1_000_000_000_000 ? Math.floor(raw) : Math.floor(raw * 1000);
    return ms >= 1_577_836_800_000 && ms <= 4_102_444_800_000 ? ms : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      return parseTimestampMs(Number(trimmed));
    }
    // Date.parse normalizes 29 February on non-leap years to the next month.
    const calendar = /^(\d{4}-\d\d-\d\d)(?:T|\s|$)/.exec(trimmed)?.[1];
    if (calendar && (!Number.isFinite(Date.parse(calendar)) ||
        new Date(calendar).toISOString().slice(0, 10) !== calendar)) return null;
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed >= 1_577_836_800_000 && parsed <= 4_102_444_800_000) {
      return parsed;
    }
  }
  return null;
}

/** Format an epoch ms timestamp into local YYYY-MM-DD and 0..23 hour. */
export function toLocalDateAndHour(timestampMs: number): { date: string; hour: number } {
  const d = new Date(timestampMs);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return {
    date: `${year}-${month}-${day}`,
    hour: d.getHours(),
  };
}

/** Atomic write via temp file + rename so crashes never corrupt local cache. */
export function writeFileAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, {encoding:'utf8', flag:'wx', mode:0o600});
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function safeNonNegInt(val: unknown): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val > 0 ? Math.min(Math.floor(val), Number.MAX_SAFE_INTEGER) : 0;
  }
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), Number.MAX_SAFE_INTEGER) : 0;
  }
  return 0;
}
