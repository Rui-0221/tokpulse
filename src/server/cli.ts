#!/usr/bin/env node
import type { AgentId, GroupByStrategy } from '../shared/types.js';
import { aggregateDashboard } from './aggregator.js';
import { createTokPulseServer } from './http.js';
import { PricingEngine } from './pricing/engine.js';
import { scanAllLocalAgents } from './scanner.js';

/** Strip ASCII control chars & ANSI/OSC escapes so untrusted model/path strings cannot inject terminal sequences. */
function sanitizeTerminal(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function fmtUsd(usd: number): string {
  if (usd >= 100) return `$${usd.toFixed(2)}`;
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  if (usd >= 0.01) return `$${usd.toFixed(3)}`;
  if (usd === 0) return '$0.00';
  return `$${usd.toFixed(4)}`;
}

function fmtHitRate(rate: number | null): string {
  if (rate === null) return '  N/A ';
  return `${(rate * 100).toFixed(1)}%`.padStart(6);
}

function parseFlags(argv: string[]): {
  command: string;
  flags: Record<string, string | boolean>;
} {
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'models';
  const startIdx = argv[0] && !argv[0].startsWith('-') ? 1 : 0;
  const flags: Record<string, string | boolean> = {};

  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || !arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq > 0) {
      flags[arg.slice(2, eq)] = arg.slice(eq + 1);
    } else {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { command, flags };
}

function parseFiltersFromFlags(flags: Record<string, string | boolean>) {
  const daysRaw = typeof flags.days === 'string' ? flags.days : undefined;
  const days: number | 'all' =
    daysRaw === 'all' ? 'all' : daysRaw && /^\d+$/.test(daysRaw) ? Number(daysRaw) : 30;
  const since = typeof flags.since === 'string' ? flags.since : undefined;
  const until = typeof flags.until === 'string' ? flags.until : undefined;
  const clients =
    typeof flags.client === 'string'
      ? (flags.client
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean) as AgentId[])
      : [];
  const groupBy = (
    typeof flags['group-by'] === 'string' ? flags['group-by'] : 'client,model'
  ) as GroupByStrategy;

  return { days, since, until, clients, groupBy };
}

function printHelp(): void {
  console.log(`
TokPulse — Zero-Risk Multi-Agent Token & Prompt Cache Analytics (100% Local Offline)

Usage:
  tokpulse web [--port 4790] [--host 127.0.0.1]     Launch local web dashboard (strictly loopback)
  tokpulse models [--days 30|all] [--group-by client,model|client,provider,model|model|workspace,model]
                  [--client claude,codex,...] [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--json]
  tokpulse daily  [--days 30|all] [--client ...] [--json]
  tokpulse sources [--no-cache] [--json]            Show discovered local sources & zero-risk status
  tokpulse audit-privacy                            Print verifiable zero-risk & privacy manifest
  tokpulse refresh-pricing                          Opt-in fetch of public LiteLLM JSON (no credentials)
`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return;
  }

  const { command, flags } = parseFlags(argv);
  const asJson = Boolean(flags.json);
  const useDiskCache = !Boolean(flags['no-cache']);

  if (command === 'refresh-pricing') {
    console.log('Fetching public LiteLLM pricing catalog (zero credentials, zero telemetry)...');
    const res = await PricingEngine.refreshPublicPricingCache();
    console.log(`Saved ${res.modelCount} model pricing entries to ${res.savedPath}`);
    return;
  }

  if (command === 'audit-privacy') {
    const manifest = {
      project: 'TokPulse',
      networkMode: '100% offline by default (zero outbound requests during scan or web serving)',
      zeroRiskControls: [
        'Zero OAuth token reads or refresh-token writes (Claude, Codex, Kimi, Antigravity, Cursor)',
        'Zero browser/VSCode cookie extraction (Cursor Cloud scraping disabled by policy)',
        'Zero private quota-endpoint polling (Anthropic OAuth usage & Google Cloud Code endpoints never called)',
        'Zero process inspection, zero CSRF sniffing, zero Connect-RPC probing',
        'Zero IDE/CLI hook or settings mutations',
        'Strict read-only SQLite (PRAGMA query_only = ON, busy_timeout = 1000ms)',
        'Loopback-only HTTP server (127.0.0.1) with Host header DNS-rebinding guard',
        'Opt-in pricing refresh strictly allowlisted to public LiteLLM GitHub JSON',
      ],
    };
    console.log(JSON.stringify(manifest, null, 2));
    return;
  }

  if (command === 'web') {
    const port = typeof flags.port === 'string' && /^\d+$/.test(flags.port) ? Number(flags.port) : 4790;
    const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
    if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
      console.error(`Refusing to bind non-loopback host "${sanitizeTerminal(host)}". TokPulse is strictly local.`);
      process.exitCode = 1;
      return;
    }

    const { server, rescan } = createTokPulseServer({ port, host, useDiskCache });
    const initial = rescan();
    server.listen(port, host, () => {
      const activeCount = initial.sources.filter((s) => s.status === 'active').length;
      console.log(
        `TokPulse listening at http://${host}:${port} (100% local · ${initial.messages.length.toLocaleString()} calls across ${activeCount} agents · scanned in ${initial.scanDurationMs}ms)`,
      );
    });
    return;
  }

  const scan = scanAllLocalAgents({ useDiskCache });

  if (command === 'sources') {
    if (asJson) {
      console.log(JSON.stringify(scan.sources, null, 2));
      return;
    }
    console.log(`\nTokPulse Local Sources (scanned in ${scan.scanDurationMs}ms · cache hits: ${scan.cacheHitFiles}, reparsed: ${scan.reparsedFiles})\n`);
    console.log(
      `${'Agent'.padEnd(20)} ${'Status'.padEnd(16)} ${'Files'.padStart(6)} ${'Calls'.padStart(8)} ${'Dedup'.padStart(6)}  Zero-Risk Method`,
    );
    console.log('-'.repeat(110));
    for (const s of scan.sources) {
      if (s.status === 'not-found' && !flags.all) continue;
      console.log(
        `${sanitizeTerminal(s.label).padEnd(20)} ${s.status.padEnd(16)} ${String(s.filesFound).padStart(6)} ${String(s.messagesExtracted).padStart(8)} ${String(s.duplicatesRemoved).padStart(6)}  ${sanitizeTerminal(s.zeroRiskMethod)}`,
      );
    }
    return;
  }

  const filters = parseFiltersFromFlags(flags);
  const payload = aggregateDashboard(scan, filters);

  if (command === 'daily') {
    if (asJson) {
      console.log(JSON.stringify(payload.timeline, null, 2));
      return;
    }
    console.log(
      `\nTokPulse Daily Cadence (${payload.filters.days === 'all' ? 'All Time' : `Last ${payload.filters.days}d`})\n`,
    );
    console.log(
      `${'Date'.padEnd(12)} ${'Fresh In'.padStart(10)} ${'Cache Rd'.padStart(10)} ${'Cache Wr'.padStart(10)} ${'Out+Reas'.padStart(10)} ${'Hit %'.padStart(7)} ${'Cost'.padStart(10)}`,
    );
    console.log('-'.repeat(76));
    for (const d of payload.timeline) {
      if (d.totalTokens === 0) continue;
      console.log(
        `${d.date.padEnd(12)} ${fmtTokens(d.input).padStart(10)} ${fmtTokens(d.cacheRead).padStart(10)} ${fmtTokens(d.cacheWrite).padStart(10)} ${fmtTokens(d.output + d.reasoning).padStart(10)} ${fmtHitRate(d.cacheHitRate).padStart(7)} ${fmtUsd(d.costUsd).padStart(10)}`,
      );
    }
    return;
  }

  // Default: `models`
  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(
    `\nTokPulse Breakdown · Group: ${payload.filters.groupBy} · Window: ${payload.filters.days === 'all' ? 'All Time' : `${payload.filters.days}d`} · Scanned in ${payload.scanDurationMs}ms (0 outbound requests)\n`,
  );
  console.log(
    `${'Agent'.padEnd(18)} ${'Model'.padEnd(32)} ${'Fresh In'.padStart(9)} ${'Cache Rd'.padStart(9)} ${'Cache Wr'.padStart(9)} ${'Output'.padStart(9)} ${'Hit %'.padStart(7)} ${'Reuse'.padStart(6)} ${'Cost'.padStart(10)}`,
  );
  console.log('-'.repeat(118));
  for (const r of payload.rows) {
    const reuse = r.cacheMetrics.reuseMultiplier ? `${r.cacheMetrics.reuseMultiplier.toFixed(1)}x` : '  N/A';
    console.log(
      `${sanitizeTerminal(r.clientLabel).slice(0, 17).padEnd(18)} ${sanitizeTerminal(r.modelId).slice(0, 31).padEnd(32)} ${fmtTokens(r.tokens.input).padStart(9)} ${fmtTokens(r.tokens.cacheRead).padStart(9)} ${fmtTokens(r.tokens.cacheWrite).padStart(9)} ${fmtTokens(r.tokens.output + r.tokens.reasoning).padStart(9)} ${fmtHitRate(r.cacheMetrics.hitRate).padStart(7)} ${reuse.padStart(6)} ${fmtUsd(r.costUsd).padStart(10)}`,
    );
  }
  console.log('-'.repeat(118));
  const sum = payload.summary;
  const grandReuse = sum.cacheMetrics.reuseMultiplier
    ? `${sum.cacheMetrics.reuseMultiplier.toFixed(1)}x`
    : '  N/A';
  console.log(
    `${'TOTAL'.padEnd(18)} ${`${sum.activeAgents} agents · ${sum.activeModels} models`.padEnd(32)} ${fmtTokens(sum.tokens.input).padStart(9)} ${fmtTokens(sum.tokens.cacheRead).padStart(9)} ${fmtTokens(sum.tokens.cacheWrite).padStart(9)} ${fmtTokens(sum.tokens.output + sum.tokens.reasoning).padStart(9)} ${fmtHitRate(sum.cacheMetrics.hitRate).padStart(7)} ${grandReuse.padStart(6)} ${fmtUsd(sum.totalCostUsd).padStart(10)}`,
  );
  console.log(
    `Net Cache Savings: ${fmtUsd(sum.cacheMetrics.netCacheSavingsUsd)} (Gross Read Savings: ${fmtUsd(sum.cacheMetrics.grossReadSavingsUsd)}) · Unpriced Calls: ${sum.unpricedMessages}\n`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
