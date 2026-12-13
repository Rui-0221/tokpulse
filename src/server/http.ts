import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DashboardPayload } from '../shared/types.js';
import { parseFilters } from './filters.js';
import { aggregateDashboard, getModelDetail, type AggregationFilters } from './aggregator.js';
import { scanAllLocalAgents, type ScanResult } from './scanner.js';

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
  return !!hostHeader && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(hostHeader);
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
  if (!LOOPBACK_HOSTS.has(boundHost)) throw new Error('Loopback hosts only');
  const staticDir = path.resolve(options.staticDir ?? resolveDefaultStaticDir());

  let cachedScan: ScanResult | null = null;
  let latest: {key: string; dashboard: DashboardPayload} | undefined;
  const rescan = (): ScanResult => {
    latest = undefined;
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
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      return sendJson(res, 400, {error:'Invalid URL'});
    }
    const pathname = url.pathname;

    if (pathname === '/api/health' && method === 'GET') {
      sendJson(res, 200, { ok: true, localOnly: true, app: 'TokPulse' });
      return;
    }

    if (pathname === '/api/privacy' && method === 'GET') {
      let scan: ScanResult;
      try { scan = getScan(); } catch { return sendJson(res, 500, {error: 'Scan failed'}); }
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

    const refresh = pathname === '/api/refresh';
    const detail = pathname === '/api/model';
    if (refresh || detail || pathname === '/api/dashboard') {
      if (method !== (refresh ? 'POST' : 'GET')) return sendJson(res, 405, {error:'Method not allowed'});
      const key = url.searchParams.get('key');
      if (detail && !key) return sendJson(res, 400, {error:'Missing model key'});
      let filters: AggregationFilters;
      try {
        filters = parseFilters(Object.fromEntries(url.searchParams));
      } catch (error) {
        return sendJson(res, 400, {error: error instanceof Error ? error.message : 'Invalid filters'});
      }
      try {
        const scan = refresh ? rescan() : getScan();
        const queryKey = JSON.stringify(filters);
        if (detail && key) {
          // Reuse exactly the snapshot shown to the user, without rebuilding every group on a click.
          const snapshot = latest?.key === queryKey && latest.dashboard.generatedAt === url.searchParams.get('asOf')
            ? latest.dashboard : undefined;
          const result = getModelDetail(scan, filters, key, snapshot);
          return result ? sendJson(res, 200, result) : sendJson(res, 404, {error:'Model group not found'});
        }
        const dashboard = aggregateDashboard(scan, filters, boundHost);
        latest = {key: queryKey, dashboard};
        sendJson(res, 200, dashboard);
      } catch {
        sendJson(res, 500, {error:'Local scan or aggregation failed'});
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
          const stream = fs.createReadStream(target);
          stream.on('error', () => res.destroy());
          res.on('close', () => stream.destroy());
          stream.pipe(res);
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
