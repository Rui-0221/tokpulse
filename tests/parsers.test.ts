import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { aggregateDashboard, buildGroupKey } from '../src/server/aggregator.js';
import { parseClineFamilyFile, parseGeminiFile } from '../src/server/parsers/additional.js';
import { parseClaudeFile } from '../src/server/parsers/claude.js';
import { parseCodexFile } from '../src/server/parsers/codex.js';
import { parseDshFile } from '../src/server/parsers/dsh.js';
import { PricingEngine } from '../src/server/pricing/engine.js';
import type { ScanResult } from '../src/server/scanner.js';
import { decompressZstdAllFrames } from '../src/server/utils/zstd.js';
import type { UnifiedMessage } from '../src/shared/types.js';

const tmpDirs: string[] = [];

function makeTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokpulse-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  if (process.env.TOKPULSE_KEEP_ARTIFACTS) return;
  for (const d of tmpDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Parsers & Accounting Correctness', () => {
  it('Claude parser preserves 5m + 1h cache writes when top-level cache_creation_input_tokens is omitted & merges streaming alias chunks', () => {
    const dir = makeTmpDir();
    const fp = path.join(dir, 'session-abc.jsonl');
    const lines = [
      // Early streaming chunk: has message.id, NO requestId yet
      JSON.stringify({
        type: 'assistant',
        sessionId: 'sess-1',
        timestamp: '2026-12-10T10:00:00.000Z',
        cwd: 'C:\\Users\\开发者\\project-alpha',
        message: {
          id: 'msg_01XYZ',
          model: 'claude-sonnet-4-6',
          usage: {
            input_tokens: 1200,
            output_tokens: 50,
            cache_read_input_tokens: 18000,
            cache_creation: {
              ephemeral_5m_input_tokens: 2000,
              ephemeral_1h_input_tokens: 4000,
            },
          },
        },
      }),
      // Final settled chunk: same message.id, NOW carries requestId + final output_tokens
      JSON.stringify({
        type: 'assistant',
        sessionId: 'sess-1',
        requestId: 'req_999',
        timestamp: '2026-12-10T10:00:02.000Z',
        cwd: 'C:\\Users\\开发者\\project-alpha',
        message: {
          id: 'msg_01XYZ',
          model: 'claude-sonnet-4-6',
          usage: {
            input_tokens: 1200,
            output_tokens: 480,
            cache_read_input_tokens: 18000,
            cache_creation: {
              ephemeral_5m_input_tokens: 2000,
              ephemeral_1h_input_tokens: 4000,
            },
          },
        },
      }),
    ];
    fs.writeFileSync(fp, lines.join('\n'), 'utf8');

    const msgs = parseClaudeFile(fp);
    // Must merge into 1 call (zero double counting!)
    expect(msgs).toHaveLength(1);
    const m = msgs[0]!;
    expect(m.tokens.input).toBe(1200);
    expect(m.tokens.output).toBe(480);
    expect(m.tokens.cacheRead).toBe(18000);
    // Must derive 2000 + 4000 = 6000 total cacheWrite and 4000 cacheWrite1h!
    expect(m.tokens.cacheWrite).toBe(6000);
    expect(m.tokens.cacheWrite1h).toBe(4000);
    expect(m.workspaceLabel).toBe('project-alpha');
  });

  it('Codex parser extracts cache_write_input_tokens, subtracts inclusive cached/reasoning, and deduplicates .jsonl vs .jsonl.zst', () => {
    const dir = makeTmpDir();
    const lines = [
      JSON.stringify({
        timestamp: '2026-12-10T11:00:00.000Z',
        type: 'session_meta',
        payload: { id: 'codex-rollout-42', cwd: 'C:\\Users\\开发者\\demo' },
      }),
      JSON.stringify({
        timestamp: '2026-12-10T11:00:01.000Z',
        type: 'turn_context',
        payload: { model: 'gpt-6.2-sol' },
      }),
      JSON.stringify({
        timestamp: '2026-12-10T11:00:05.000Z',
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 10000,
              cached_input_tokens: 7000,
              cache_write_input_tokens: 1500,
              output_tokens: 900,
              reasoning_output_tokens: 300,
            },
          },
        },
      }),
    ].join('\n');

    const jsonlPath = path.join(dir, 'rollout.jsonl');
    const zstPath = path.join(dir, 'rollout.jsonl.zst');
    fs.writeFileSync(jsonlPath, lines, 'utf8');
    fs.writeFileSync(zstPath, zlib.zstdCompressSync(Buffer.from(lines, 'utf8')));

    const m1 = parseCodexFile(jsonlPath);
    const m2 = parseCodexFile(zstPath);
    expect(m1).toHaveLength(1);
    expect(m2).toHaveLength(1);
    // Identical dedupKey across .jsonl and .jsonl.zst!
    expect(m1[0]!.dedupKey).toBe(m2[0]!.dedupKey);
    // Inclusive input 10000 - 7000 cacheRead - 1500 cacheWrite = 1500 fresh input
    expect(m1[0]!.tokens.input).toBe(1500);
    expect(m1[0]!.tokens.cacheRead).toBe(7000);
    expect(m1[0]!.tokens.cacheWrite).toBe(1500);
    // Inclusive output 900 - 300 reasoning = 600 text output + 300 reasoning
    expect(m1[0]!.tokens.output).toBe(600);
    expect(m1[0]!.tokens.reasoning).toBe(300);
  });

  it('Gemini headless JSONL does NOT double-count per-turn tokens with final result.stats', () => {
    const dir = makeTmpDir();
    const fp = path.join(dir, 'headless.jsonl');
    const lines = [
      JSON.stringify({ session_id: 'gem-1', model: 'gemini-2.5-pro', timestamp: '2026-12-10T12:00:00Z' }),
      JSON.stringify({
        timestamp: '2026-12-10T12:00:01Z',
        tokens: { input: 5000, cached: 4000, output: 200, thoughts: 50 },
      }),
      JSON.stringify({
        type: 'result',
        timestamp: '2026-12-10T12:00:02Z',
        stats: { input_tokens: 5000, cached: 4000, output_tokens: 200 },
      }),
    ];
    fs.writeFileSync(fp, lines.join('\n'), 'utf8');

    const msgs = parseGeminiFile(fp);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.tokens.input).toBe(1000);
    expect(msgs[0]!.tokens.cacheRead).toBe(4000);
    expect(msgs[0]!.tokens.output).toBe(200);
    expect(msgs[0]!.tokens.reasoning).toBe(50);
  });

  it('DSH multi-frame Zstd decoder reads all concatenated frames, clamps negatives, and honors seedLength fork boundary', () => {
    const dir = makeTmpDir();
    const fp = path.join(dir, 'session.v4.jsonl.zstd');

    const f1 = zlib.zstdCompressSync(
      Buffer.from(
        JSON.stringify({ type: 'session', id: 'dsh-fork-1', cwd: 'C:\\repo\\app', seedLength: 5 }) + '\n',
        'utf8',
      ),
    );
    // seq=3 < seedLength=5 -> inherited parent turn, MUST be skipped!
    const f2 = zlib.zstdCompressSync(
      Buffer.from(
        JSON.stringify({
          type: 'assistant/message',
          seq: 3,
          time: '2026-12-10T13:00:00Z',
          data: {
            turn: 1,
            step: 1,
            message: { id: 'parent-msg', source: { model: 'deepseek-flash', provider: 'deepseek' } },
            usage: { inputTokens: 99999, outputTokens: 500, cacheReadTokens: 80000 },
          },
        }) + '\n',
        'utf8',
      ),
    );
    // seq=6 >= seedLength=5 -> new child turn, with a corrupted negative value that must clamp to 0
    const f3 = zlib.zstdCompressSync(
      Buffer.from(
        JSON.stringify({
          type: 'assistant/message',
          seq: 6,
          time: '2026-12-10T13:05:00Z',
          data: {
            turn: 2,
            step: 1,
            message: { id: 'child-msg', source: { model: 'deepseek-flash', provider: 'deepseek' } },
            usage: {
              inputTokens: 1000,
              outputTokens: 300,
              reasoningTokens: 100,
              cacheReadTokens: 9000,
              cacheWriteTokens: -50,
            },
          },
        }) + '\n',
        'utf8',
      ),
    );

    const combined = Buffer.concat([f1, f2, f3]);
    const rawDec = decompressZstdAllFrames(combined);
    expect(rawDec.frames).toBe(3);

    fs.writeFileSync(fp, combined);
    const msgs = parseDshFile(fp);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.tokens.input).toBe(1000);
    expect(msgs[0]!.tokens.cacheRead).toBe(9000);
    expect(msgs[0]!.tokens.cacheWrite).toBe(0);
    expect(msgs[0]!.tokens.output).toBe(200);
    expect(msgs[0]!.tokens.reasoning).toBe(100);
  });

  it('Cline parser does not corrupt Anthropic net tokens regardless of date', () => {
    const dir = makeTmpDir();
    const fp = path.join(dir, 'ui_messages.json');
    fs.writeFileSync(
      fp,
      JSON.stringify([
        {
          ts: Date.parse('2025-10-01T00:00:00Z'),
          say: 'api_req_started',
          text: JSON.stringify({
            model: 'claude-sonnet-4-5',
            apiProvider: 'anthropic',
            tokensIn: 500,
            tokensOut: 200,
            cacheReads: 10000,
            cacheWrites: 1000,
          }),
        },
      ]),
      'utf8',
    );
    const msgs = parseClineFamilyFile(fp, 'cline');
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.tokens.input).toBe(500);
    expect(msgs[0]!.tokens.cacheRead).toBe(10000);
  });
});

describe('Aggregator — Collision-Free Grouping & Non-Contagious Cache Metrics', () => {
  it('avoids colon delimiter collisions on Windows CJK paths and colon-tagged models, isolates sessions by client, and keeps grand cache hitRate non-contagious', () => {
    const pricing = new PricingEngine();
    const baseMsg = (overrides: Partial<UnifiedMessage>): UnifiedMessage => ({
      client: 'claude',
      modelId: 'qwen2.5:32b',
      rawModelId: 'qwen2.5:32b',
      providerId: 'qwen',
      sessionId: 'shared-session-id',
      timestampMs: Date.parse('2026-12-10T10:00:00Z'),
      date: '2026-12-10',
      hour: 10,
      tokens: { input: 1000, output: 100, cacheRead: 9000, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0 },
      cacheDataComplete: true,
      costUsd: 1.0,
      costSource: 'provider',
      workspaceKey: 'c:/users/开发者/项目a',
      workspaceLabel: '项目a',
      ...overrides,
    });

    const m1 = baseMsg({ client: 'claude', modelId: 'qwen2.5:32b', cacheDataComplete: true });
    // Second agent with the EXACT same sessionId + incomplete cache telemetry (like legacy Hermes)
    const m2 = baseMsg({
      client: 'hermes',
      modelId: 'claude-sonnet-4-5',
      cacheDataComplete: false,
      tokens: { input: 5000, output: 200, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, reasoning: 0 },
      workspaceKey: 'c:/users/开发者/项目b',
      workspaceLabel: '项目b',
    });

    // Keys must be JSON tuples, never corrupted by ':' in 'C:\' or 'qwen2.5:32b'
    expect(buildGroupKey(m1, 'workspace,model')).toBe(
      JSON.stringify(['c:/users/开发者/项目a', 'qwen2.5:32b']),
    );
    expect(buildGroupKey(m1, 'workspace,model')).not.toBe(buildGroupKey(m2, 'workspace,model'));

    const scan: ScanResult = {
      messages: [m1, m2],
      sources: [],
      scanDurationMs: 5,
      cacheHitFiles: 0,
      reparsedFiles: 2,
      pricingSnapshotDate: pricing.snapshotDate,
      pricingSnapshotSource: pricing.snapshotSource,
    };

    const payload = aggregateDashboard(scan, { days: 'all', groupBy: 'client,model' });

    // Cross-client session collision fix: 2 distinct sessions even though sessionId string is identical!
    expect(payload.summary.sessionCount).toBe(2);

    // Non-contagious cache completeness: m2's incomplete flag must NOT wipe m1's 90% hit rate in grand summary!
    expect(payload.summary.cacheMetrics.hitRate).toBeCloseTo(0.9, 5);
    expect(payload.summary.cacheMetrics.reuseMultiplier).toBeCloseTo(10.0, 5);
    expect(payload.summary.cacheMetrics.incomplete).toBe(true);

    // Meanwhile, hermes's own row has 0 complete records -> BOTH hitRate and reuseMultiplier are null!
    const hermesRow = payload.rows.find((r) => r.client === 'hermes')!;
    expect(hermesRow.cacheMetrics.hitRate).toBeNull();
    expect(hermesRow.cacheMetrics.reuseMultiplier).toBeNull();
  });
});
