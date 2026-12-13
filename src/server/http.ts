import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentId, GroupByStrategy } from '../shared/types.js';
import { aggregateDashboard, getModelDetail, type AggregationFilters } from './aggregator.js';
import { scanAllLocalAgents, type ScanResult } from './scanner.js';

const VALID_GROUPS = new Set<GroupByStrategy>([
  'client,model',
  'client,provider,model',
  'model',
  'workspace,model',
]);

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export interface ServerOptions {
  port?: number;
  host?: string;
  homeDir?: string;
  staticDir?: string;
  useDiskCache?: boolean;
}

export function isAllowedLoopbackHostHeader(hostHeader?: string): boolean {
  if (!hostHeader) return true;
  const trimmed = hostHeader.trim().toLowerCase();
  // Strip port: handle IPv6 [::1]:4790 and IPv4/hostname localhost:4790
  let hostname = trimmed;
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    hostname = close >= 0 ? trimmed.slice(0, close + 1) : trimmed;
  } else {
    const colon = trimmed.indexOf(':');
    hostname = colon >= 0 ? trimmed.slice(0, colon) : trimmed;
  }
  return LOOPBACK_HOSTS.has(hostname);
}

function parseQueryFilters(url: URL): AggregationFilters {
  const daysRaw = url.searchParams.get('days');
  let days: number | 'all' | undefined;
  if (daysRaw === 'all') {
    days = 'all';
  } else if (daysRaw && /^\d+$/.test(daysRaw)) {
    days = Math.max(1, Math.min(3650, Number(daysRaw)));
  } else {
    days = 30;
  }

  const since = url.searchParams.get('since') || undefined;
  const until = url.searchParams.get('until') || undefined;

  const clientsParam = url.searchParams.get('clients');
  const clients = clientsParam
    ? (clientsParam
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean) as AgentId[])
    : [];

  const groupRaw = url.searchParams.get('groupBy') as GroupByStrategy | null;
  const groupBy: GroupByStrategy =
    groupRaw && VALID_GROUPS.has(groupRaw) ? groupRaw : 'client,model';

  return { days, since, until, clients, groupBy };
}

function setSecurityHeaders(res: http.ServerResponse, isHtml = false): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (isHtml) {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  setSecurityHeaders(res, false);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(json);
}

function resolveDefaultStaticDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '../web'),
    path.resolve(process.cwd(), 'dist/web'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'index.html'))) return c;
  }
  return candidates[0] ?? path.resolve(process.cwd(), 'dist/web');
}

export function createTokPulseServer(options: ServerOptions = {}): {
  server: http.Server;
  rescan: () => ScanResult;
  getScan: () => ScanResult;
} {
  const boundHost = options.host ?? '127.0.0.1';
  const staticDir = path.resolve(options.staticDir ?? resolveDefaultStaticDir());

  let cachedScan: ScanResult | null = null;
  const rescan = (): ScanResult => {
    cachedScan = scanAllLocalAgents({
      homeDir: options.homeDir,
      useDiskCache: options.useDiskCache ?? true,
    });
    return cachedScan;
  };
  const getScan = (): ScanResult => cachedScan ?? rescan();

  const server = http.createServer((req, res) => {
    // Reject DNS-rebinding attempts from non-loopback Host headers
    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      sendJson(res, 403, { error: 'Forbidden Host header (TokPulse accepts loopback requests only).' });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${boundHost}`);
    const pathname = url.pathname;

    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, { ok: true, localOnly: true });
      return;
    }

    if (pathname === '/api/privacy' && method === 'GET') {
      const scan = getScan();
      sendJson(res, 200, {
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
        sources: scan.sources,
      });
      return;
    }

    if (pathname === '/api/refresh' && method === 'POST') {
      try {
        const fresh = rescan();
        const filters = parseQueryFilters(url);
        const payload = aggregateDashboard(fresh, filters, boundHost);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : 'Scan failed' });
      }
      return;
    }

    if (pathname === '/api/dashboard' && method === 'GET') {
      try {
        const scan = getScan();
        const filters = parseQueryFilters(url);
        const payload = aggregateDashboard(scan, filters, boundHost);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : 'Aggregation failed' });
      }
      return;
    }

    if (pathname === '/api/model' && method === 'GET') {
      const key = url.searchParams.get('key');
      if (!key) {
        sendJson(res, 400, { error: 'Missing required query parameter: key' });
        return;
      }
      try {
        const scan = getScan();
        const filters = parseQueryFilters(url);
        const detail = getModelDetail(scan, filters, key);
        if (!detail) {
          sendJson(res, 404, { error: 'Model group not found for current filters' });
          return;
        }
        sendJson(res, 200, detail);
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : 'Model detail failed' });
      }
      return;
    }

    if (pathname.startsWith('/api/')) {
      sendJson(res, 404, { error: 'Unknown API route' });
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    // Reject path traversal sequences on raw URL before URL normalization
    const rawUrl = req.url ?? '/';
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)|%2e%2e/i.test(rawUrl)) {
      sendJson(res, 403, { error: 'Path traversal denied' });
      return;
    }

    // Serve static frontend assets safely confined inside staticDir
    const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidate = path.resolve(staticDir, relPath);
    const safePrefix = staticDir.endsWith(path.sep) ? staticDir : `${staticDir}${path.sep}`;

    if (candidate !== staticDir && !candidate.startsWith(safePrefix)) {
      sendJson(res, 403, { error: 'Path traversal denied' });
      return;
    }

    const serveFile = (target: string): boolean => {
      if (!fs.existsSync(target)) return false;
      try {
        const st = fs.statSync(target);
        if (!st.isFile()) return false;
        const ext = path.extname(target).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
        const isHtml = ext === '.html';
        setSecurityHeaders(res, isHtml);
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': isHtml ? 'no-cache' : 'public, max-age=31536000, immutable',
        });
        if (method === 'HEAD') {
          res.end();
        } else {
          fs.createReadStream(target).pipe(res);
        }
        return true;
      } catch {
        return false;
      }
    };

    if (serveFile(candidate)) return;

    // SPA fallback to index.html ONLY for extensionless client routes
    if (!path.extname(pathname)) {
      const indexHtml = path.join(staticDir, 'index.html');
      if (serveFile(indexHtml)) return;
    }

    setSecurityHeaders(res, false);
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('TokPulse web assets not built yet. Run `pnpm run build` first.');
  });

  return { server, rescan, getScan };
}
