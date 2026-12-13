import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createTokPulseServer, isAllowedLoopbackHostHeader } from '../src/server/http.js';
import { scanAllLocalAgents } from '../src/server/scanner.js';
import { aggregateDashboard } from '../src/server/aggregator.js';
import { escapeCsvCell } from '../src/web/utils/format.js';

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectSourceFiles(full));
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe('Zero-Risk Security & Anti-风控 Invariants', () => {
  it('contains ZERO forbidden OAuth/quota-polling/cookie-scraping/shell-exec patterns in executable server code', () => {
    const serverFiles = collectSourceFiles(path.resolve(process.cwd(), 'src/server'));
    expect(serverFiles.length).toBeGreaterThan(5);

    const forbiddenPatterns: Array<{ name: string; re: RegExp }> = [
      { name: 'Anthropic private OAuth usage endpoint', re: /api\.anthropic\.com\/api\/oauth/i },
      { name: 'Google Cloud Code private quota endpoint', re: /daily-cloudcode-pa\.googleapis\.com/i },
      { name: 'Cursor session token cookie', re: /WorkosCursorSessionToken/i },
      { name: 'Cursor web dashboard scraper URL', re: /cursor\.com\/api\/dashboard/i },
      { name: 'Windows cmd /C start injection', re: /cmd\s+\/c\s+start/i },
      { name: 'TLS verification bypass', re: /danger_accept_invalid_certs|rejectUnauthorized\s*:\s*false/i },
      { name: 'Shell / child_process execution', re: /from\s+['"]node:child_process['"]|execSync|spawnSync/ },
      { name: 'OS keychain / credential store access', re: /keytar|SecKeychain|CredRead/i },
    ];

    for (const file of serverFiles) {
      // Strip single-line comments and policy string comments when checking URLs/APIs
      const raw = fs.readFileSync(file, 'utf8');
      const stripped = raw
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');

      for (const pat of forbiddenPatterns) {
        expect(stripped, `Forbidden pattern "${pat.name}" found in ${file}`).not.toMatch(pat.re);
      }
    }
  });

  it('rejects non-loopback Host headers (DNS-rebinding protection) and accepts loopback hosts', () => {
    expect(isAllowedLoopbackHostHeader('127.0.0.1:4790')).toBe(true);
    expect(isAllowedLoopbackHostHeader('localhost:4790')).toBe(true);
    expect(isAllowedLoopbackHostHeader('[::1]:4790')).toBe(true);
    expect(isAllowedLoopbackHostHeader('evil.attacker.com:4790')).toBe(false);
    expect(isAllowedLoopbackHostHeader('192.168.1.50:4790')).toBe(false);
    expect(isAllowedLoopbackHostHeader('127.0.0.1.evil.com')).toBe(false);
  });

  it('enforces Host guard, security headers, and path traversal containment on live loopback HTTP server', async () => {
    const { server } = createTokPulseServer({
      homeDir: path.resolve(process.cwd(), 'tests', '__nonexistent_home__'),
      useDiskCache: false,
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Expected AddressInfo');

    const req = (reqPath: string, hostHeader: string) =>
      new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
        const r = http.request(
          {
            hostname: '127.0.0.1',
            port: addr.port,
            path: reqPath,
            method: 'GET',
            headers: { Host: hostHeader },
          },
          (res) => {
            let body = '';
            res.on('data', (c) => (body += c));
            res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
          },
        );
        r.on('error', reject);
        r.end();
      });

    try {
      const okHealth = await req('/api/health', `127.0.0.1:${addr.port}`);
      expect(okHealth.status).toBe(200);
      expect(okHealth.headers['x-content-type-options']).toBe('nosniff');
      expect(okHealth.headers['referrer-policy']).toBe('no-referrer');
      expect(okHealth.headers['x-frame-options']).toBe('DENY');

      const rebind = await req('/api/health', 'attacker.invalid:4790');
      expect(rebind.status).toBe(403);

      const traversal = await req('/../../package.json', `127.0.0.1:${addr.port}`);
      expect([403, 404]).toContain(traversal.status);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('neutralizes CSV spreadsheet formula injection characters', () => {
    expect(escapeCsvCell('=CMD("calc")')).toBe('"\'=CMD(""calc"")"');
    expect(escapeCsvCell('+1+2')).toBe("'+1+2");
    expect(escapeCsvCell('-SUM(A1)')).toBe("'-SUM(A1)");
    expect(escapeCsvCell('@evil')).toBe("'@evil");
    expect(escapeCsvCell('normal-model')).toBe('normal-model');
  });
});

it('never invokes fetch on a passive scan or aggregation and only defines one explicit public download', () => {
  const request = vi.fn(() => { throw Error('Network disabled for this test'); });
  vi.stubGlobal('fetch', request);
  try {
    const homeDir = path.join(process.cwd(), 'tests', '__nonexistent_home__');
    const scan = scanAllLocalAgents({homeDir,useDiskCache:false});
    aggregateDashboard(scan,{days:1});
    expect(request).not.toHaveBeenCalled();
    const files = collectSourceFiles(path.join(process.cwd(),'src/server'));
    const fetchSites = files.flatMap(f => fs.readFileSync(f,'utf8').match(/\bfetch\s*\(\w+/g) ?? []);
    expect(fetchSites).toEqual(['fetch(PUBLIC_LITELLM_URL']);
  } finally { vi.unstubAllGlobals(); }
});
