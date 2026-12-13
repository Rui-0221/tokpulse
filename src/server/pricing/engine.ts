import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CostSource, TokenBreakdown } from '../../shared/types.js';
import { getTokPulseConfigDir, writeFileAtomic } from '../utils/paths.js';
import { normalizeModelId } from './aliases.js';

export interface ModelRateRow {
  /** USD per token (fresh non-cached input) */
  in: number;
  /** USD per token (output & reasoning) */
  out: number;
  /** USD per token (cache read / cached input) */
  cr?: number;
  /** USD per token (5-minute cache creation) */
  cw?: number;
  /** USD per token (1-hour ephemeral cache creation) */
  cw1h?: number;
  // Whole-request long-context tiers
  in100k?: number;
  out100k?: number;
  cr100k?: number;
  cw100k?: number;
  cw1h100k?: number;
  in128k?: number;
  out128k?: number;
  in200k?: number;
  out200k?: number;
  cr200k?: number;
  cw200k?: number;
  cw1h200k?: number;
  in256k?: number;
  out256k?: number;
  in272k?: number;
  out272k?: number;
  cr272k?: number;
}

interface BuiltinPricingFile {
  snapshotDate: string;
  source: string;
  models: Record<string, ModelRateRow>;
}

export interface CostEstimate {
  costUsd: number;
  costSource: CostSource;
  matchedKey?: string;
  /** Gross USD saved from cache reads vs paying full fresh input rate */
  grossCacheSavingsUsd: number;
  /** Net USD saved after subtracting cache creation surcharge over fresh input rate */
  netCacheSavingsUsd: number;
}

const PUBLIC_LITELLM_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

const PROVIDER_PREFIXES = [
  'anthropic/',
  'openai/',
  'gemini/',
  'google/',
  'deepseek/',
  'moonshot/',
  'zhipu/',
  'zai/',
  'qwen/',
  'xai/',
  'minimax/',
  'hunyuan/',
];

const DATED_SUFFIX_RE = /-\d{8}$|-\d{4}-\d{2}-\d{2}$|-preview(-\d{2}-\d{4})?$|-latest$/;

export class PricingEngine {
  readonly snapshotDate: string;
  readonly snapshotSource: string;
  private builtin = new Map<string, ModelRateRow>();
  private litellmCache = new Map<string, ModelRateRow>();
  private customOverrides = new Map<string, ModelRateRow>();
  private lookupMemo = new Map<string, { row: ModelRateRow; source: CostSource; key: string } | null>();

  constructor(homeDir?: string) {
    const builtinData = this.loadBuiltinCatalog();
    this.snapshotDate = builtinData.snapshotDate;
    this.snapshotSource = builtinData.source;
    for (const [k, v] of Object.entries(builtinData.models)) {
      this.builtin.set(k.toLowerCase(), v);
    }

    const cfgDir = getTokPulseConfigDir(homeDir);
    this.loadOptionalLiteLLMCache(path.join(cfgDir, 'litellm-pricing-cache.json'));
    this.loadCustomOverrides(path.join(cfgDir, 'pricing-overrides.json'));
  }

  private loadBuiltinCatalog(): BuiltinPricingFile {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(here, '../data/builtin-pricing.json'),
      path.resolve(process.cwd(), 'src/server/data/builtin-pricing.json'),
      path.resolve(process.cwd(), 'dist/server/data/builtin-pricing.json'),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        try {
          return JSON.parse(fs.readFileSync(candidate, 'utf8')) as BuiltinPricingFile;
        } catch {
          // try next
        }
      }
    }
    return {
      snapshotDate: 'unknown',
      source: 'empty',
      models: {},
    };
  }

  private loadOptionalLiteLLMCache(cachePath: string): void {
    if (!fs.existsSync(cachePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8')) as {
        models?: Record<string, ModelRateRow>;
      };
      if (parsed && parsed.models && typeof parsed.models === 'object') {
        for (const [k, v] of Object.entries(parsed.models)) {
          if (isValidRow(v)) {
            this.litellmCache.set(k.toLowerCase(), v);
          }
        }
      }
    } catch {
      // Ignore malformed optional cache; builtin baseline stays intact
    }
  }

  private loadCustomOverrides(overridePath: string): void {
    if (!fs.existsSync(overridePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(overridePath, 'utf8')) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        const normalized = normalizeCustomRow(v);
        if (normalized) {
          this.customOverrides.set(k.toLowerCase(), normalized);
        }
      }
    } catch {
      // Ignore malformed override file
    }
  }

  /**
   * Deterministic pricing lookup:
   * Priority: Custom Overrides -> Optional Local LiteLLM Cache -> Embedded Builtin Baseline.
   * Deliberately avoids reckless fuzzy substring matching that caused cross-vendor
   * mispricing in tokscale.
   */
  resolve(
    modelId: string,
    providerId?: string,
  ): { row: ModelRateRow; source: CostSource; key: string } | null {
    const canonical = normalizeModelId(modelId);
    const memoKey = `${providerId ?? ''}\0${canonical}`;
    if (this.lookupMemo.has(memoKey)) {
      return this.lookupMemo.get(memoKey) ?? null;
    }

    const candidates = buildCandidateKeys(canonical, modelId.toLowerCase(), providerId?.toLowerCase());

    const layers: Array<{ map: Map<string, ModelRateRow>; source: CostSource }> = [
      { map: this.customOverrides, source: 'custom' },
      { map: this.litellmCache, source: 'litellm-cache' },
      { map: this.builtin, source: 'builtin' },
    ];

    let resolved: { row: ModelRateRow; source: CostSource; key: string } | null = null;
    for (const layer of layers) {
      for (const key of candidates) {
        const hit = layer.map.get(key);
        if (hit) {
          resolved = { row: hit, source: layer.source, key };
          break;
        }
      }
      if (resolved) break;
    }

    this.lookupMemo.set(memoKey, resolved);
    return resolved;
  }

  /**
   * Calculate exact per-request cost using **whole-request long-context tiering**
   * (fixing tokscale's CRITICAL Anthropic >200k marginal/per-bucket undercounting bug).
   *
   * Whole-request context = `input + cacheRead + cacheWrite`.
   * When total request context exceeds a model's published threshold (100k / 128k /
   * 200k / 256k / 272k), ALL token buckets for that request switch to the high-tier
   * tariff (matching Anthropic, Google Gemini, xAI, and OpenAI billing rules).
   */
  estimateCall(
    modelId: string,
    providerId: string | undefined,
    tokens: TokenBreakdown,
    providerReportedCost?: number,
  ): CostEstimate {
    const resolved = this.resolve(modelId, providerId);

    const input = Math.max(0, tokens.input);
    const outputAndReasoning = Math.max(0, tokens.output) + Math.max(0, tokens.reasoning);
    const cacheRead = Math.max(0, tokens.cacheRead);
    const cacheWriteTotal = Math.max(0, tokens.cacheWrite);
    const cacheWrite1h = Math.min(cacheWriteTotal, Math.max(0, tokens.cacheWrite1h));
    const cacheWrite5m = Math.max(0, cacheWriteTotal - cacheWrite1h);

    if (!resolved) {
      if (typeof providerReportedCost === 'number' && Number.isFinite(providerReportedCost) && providerReportedCost > 0) {
        return {
          costUsd: providerReportedCost,
          costSource: 'provider',
          grossCacheSavingsUsd: 0,
          netCacheSavingsUsd: 0,
        };
      }
      return {
        costUsd: 0,
        costSource: 'unpriced',
        grossCacheSavingsUsd: 0,
        netCacheSavingsUsd: 0,
      };
    }

    const row = resolved.row;
    const totalContextInput = input + cacheRead + cacheWriteTotal;

    // Select active whole-request tier rates
    let inRate = row.in;
    let outRate = row.out;
    let crRate = row.cr ?? (inRate === 0 ? 0 : inRate * 0.1);
    let cw5mRate = row.cw ?? inRate;
    let cw1hRate = row.cw1h ?? (row.cw != null ? row.cw * 1.6 : inRate * 2.0);

    // Check highest matching threshold first (272k -> 256k -> 200k -> 128k -> 100k)
    if (totalContextInput > 272_000 && row.in272k != null) {
      const mult = row.in > 0 ? row.in272k / row.in : 1;
      inRate = row.in272k;
      outRate = row.out272k ?? outRate * mult;
      crRate = row.cr272k ?? crRate * mult;
      cw5mRate = cw5mRate * mult;
      cw1hRate = cw1hRate * mult;
    } else if (totalContextInput > 256_000 && row.in256k != null) {
      const mult = row.in > 0 ? row.in256k / row.in : 1;
      inRate = row.in256k;
      outRate = row.out256k ?? outRate * mult;
      crRate = crRate * mult;
      cw5mRate = cw5mRate * mult;
      cw1hRate = cw1hRate * mult;
    } else if (totalContextInput > 200_000 && row.in200k != null) {
      const mult = row.in > 0 ? row.in200k / row.in : 1;
      inRate = row.in200k;
      outRate = row.out200k ?? outRate * mult;
      crRate = row.cr200k ?? crRate * mult;
      cw5mRate = row.cw200k ?? cw5mRate * mult;
      cw1hRate = row.cw1h200k ?? cw1hRate * mult;
    } else if (totalContextInput > 128_000 && row.in128k != null) {
      const mult = row.in > 0 ? row.in128k / row.in : 1;
      inRate = row.in128k;
      outRate = row.out128k ?? outRate * mult;
      crRate = crRate * mult;
      cw5mRate = cw5mRate * mult;
      cw1hRate = cw1hRate * mult;
    } else if (totalContextInput > 100_000 && row.in100k != null) {
      const mult = row.in > 0 ? row.in100k / row.in : 1;
      inRate = row.in100k;
      outRate = row.out100k ?? outRate * mult;
      crRate = row.cr100k ?? crRate * mult;
      cw5mRate = row.cw100k ?? cw5mRate * mult;
      cw1hRate = row.cw1h100k ?? cw1hRate * mult;
    }

    const inputCost = input * inRate;
    const outputCost = outputAndReasoning * outRate;
    const cacheReadCost = cacheRead * crRate;
    const cacheWriteCost = cacheWrite5m * cw5mRate + cacheWrite1h * cw1hRate;
    const estimatedUsd = inputCost + outputCost + cacheReadCost + cacheWriteCost;

    // Economic value of prompt caching on this call:
    // Gross read savings = cacheRead * max(0, inRate - crRate)
    // Write surcharge = cacheWrite5m * max(0, cw5mRate - inRate) + cacheWrite1h * max(0, cw1hRate - inRate)
    const grossCacheSavingsUsd = cacheRead * Math.max(0, inRate - crRate);
    const writeSurchargeUsd =
      cacheWrite5m * Math.max(0, cw5mRate - inRate) +
      cacheWrite1h * Math.max(0, cw1hRate - inRate);
    const netCacheSavingsUsd = grossCacheSavingsUsd - writeSurchargeUsd;

    if (typeof providerReportedCost === 'number' && Number.isFinite(providerReportedCost) && providerReportedCost > 0) {
      return {
        costUsd: providerReportedCost,
        costSource: 'provider',
        matchedKey: resolved.key,
        grossCacheSavingsUsd,
        netCacheSavingsUsd,
      };
    }

    return {
      costUsd: Number.isFinite(estimatedUsd) ? estimatedUsd : 0,
      costSource: resolved.source,
      matchedKey: resolved.key,
      grossCacheSavingsUsd,
      netCacheSavingsUsd,
    };
  }

  /**
   * Explicit, opt-in public pricing refresh.
   * Strictly allowlisted to LiteLLM's public GitHub JSON with zero credentials,
   * zero auth headers, and zero telemetry. Never called automatically.
   */
  static async refreshPublicPricingCache(homeDir?: string): Promise<{
    savedPath: string;
    modelCount: number;
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(PUBLIC_LITELLM_URL, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching public LiteLLM pricing catalog`);
      }
      const raw = (await res.json()) as Record<string, Record<string, unknown>>;
      const models: Record<string, ModelRateRow> = {};

      for (const [k, v] of Object.entries(raw)) {
        if (!v || typeof v !== 'object') continue;
        const lk = k.toLowerCase();
        if (lk.startsWith('github_copilot/')) continue;
        const inp = v.input_cost_per_token;
        const out = v.output_cost_per_token;
        if (typeof inp !== 'number' || typeof out !== 'number') continue;
        if (!Number.isFinite(inp) || !Number.isFinite(out) || inp < 0 || out < 0) continue;
        if (inp === 0 && out === 0 && !lk.includes('free')) continue;

        const row: ModelRateRow = { in: inp, out };
        if (isNonNegNum(v.cache_read_input_token_cost)) row.cr = v.cache_read_input_token_cost;
        if (isNonNegNum(v.cache_creation_input_token_cost)) row.cw = v.cache_creation_input_token_cost;
        if (isNonNegNum(v.cache_creation_input_token_cost_above_1hr))
          row.cw1h = v.cache_creation_input_token_cost_above_1hr;
        if (isNonNegNum(v.input_cost_per_token_above_100k_tokens))
          row.in100k = v.input_cost_per_token_above_100k_tokens;
        if (isNonNegNum(v.output_cost_per_token_above_100k_tokens))
          row.out100k = v.output_cost_per_token_above_100k_tokens;
        if (isNonNegNum(v.cache_read_input_token_cost_above_100k_tokens))
          row.cr100k = v.cache_read_input_token_cost_above_100k_tokens;
        if (isNonNegNum(v.input_cost_per_token_above_128k_tokens))
          row.in128k = v.input_cost_per_token_above_128k_tokens;
        if (isNonNegNum(v.output_cost_per_token_above_128k_tokens))
          row.out128k = v.output_cost_per_token_above_128k_tokens;
        if (isNonNegNum(v.input_cost_per_token_above_200k_tokens))
          row.in200k = v.input_cost_per_token_above_200k_tokens;
        if (isNonNegNum(v.output_cost_per_token_above_200k_tokens))
          row.out200k = v.output_cost_per_token_above_200k_tokens;
        if (isNonNegNum(v.cache_read_input_token_cost_above_200k_tokens))
          row.cr200k = v.cache_read_input_token_cost_above_200k_tokens;
        if (isNonNegNum(v.cache_creation_input_token_cost_above_200k_tokens))
          row.cw200k = v.cache_creation_input_token_cost_above_200k_tokens;
        if (isNonNegNum(v.cache_creation_input_token_cost_above_1hr_above_200k_tokens))
          row.cw1h200k = v.cache_creation_input_token_cost_above_1hr_above_200k_tokens;
        if (isNonNegNum(v.input_cost_per_token_above_256k_tokens))
          row.in256k = v.input_cost_per_token_above_256k_tokens;
        if (isNonNegNum(v.output_cost_per_token_above_256k_tokens))
          row.out256k = v.output_cost_per_token_above_256k_tokens;
        if (isNonNegNum(v.input_cost_per_token_above_272k_tokens))
          row.in272k = v.input_cost_per_token_above_272k_tokens;
        if (isNonNegNum(v.output_cost_per_token_above_272k_tokens))
          row.out272k = v.output_cost_per_token_above_272k_tokens;
        if (isNonNegNum(v.cache_read_input_token_cost_above_272k_tokens))
          row.cr272k = v.cache_read_input_token_cost_above_272k_tokens;

        models[lk] = row;
      }

      const cfgDir = getTokPulseConfigDir(homeDir);
      const savedPath = path.join(cfgDir, 'litellm-pricing-cache.json');
      writeFileAtomic(
        savedPath,
        JSON.stringify(
          {
            updatedAt: new Date().toISOString(),
            source: PUBLIC_LITELLM_URL,
            models,
          },
          null,
          2,
        ),
      );
      return { savedPath, modelCount: Object.keys(models).length };
    } finally {
      clearTimeout(timer);
    }
  }
}

function buildCandidateKeys(canonical: string, rawLower: string, providerId?: string): string[] {
  const keys: string[] = [];
  const add = (k: string) => {
    if (k && !keys.includes(k)) keys.push(k);
  };

  if (providerId && providerId !== 'unknown') {
    add(`${providerId}/${canonical}`);
    if (providerId === 'google') add(`gemini/${canonical}`);
  }
  add(canonical);
  add(rawLower);

  // Strip provider prefix from raw/canonical if present
  for (const base of [canonical, rawLower]) {
    if (base.includes('/')) {
      const tail = base.slice(base.indexOf('/') + 1);
      add(tail);
    }
  }

  // Try canonical with official vendor prefixes (e.g., gemini/gemini-4-neon, deepseek/deepseek-flash)
  for (const prefix of PROVIDER_PREFIXES) {
    add(`${prefix}${canonical}`);
  }

  // Strip dated snapshot suffix (e.g., claude-sonnet-4-5-20250929 -> claude-sonnet-4-5)
  const undate = canonical.replace(DATED_SUFFIX_RE, '');
  if (undate !== canonical && undate.length >= 4) {
    add(undate);
    if (providerId && providerId !== 'unknown') add(`${providerId}/${undate}`);
    for (const prefix of PROVIDER_PREFIXES) {
      add(`${prefix}${undate}`);
    }
  }

  return keys;
}

function isNonNegNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isValidRow(v: unknown): v is ModelRateRow {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return isNonNegNum(o.in) && isNonNegNum(o.out);
}

function normalizeCustomRow(v: unknown): ModelRateRow | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  // Accept both per-million (recommended user format) and per-token LiteLLM format
  const perM = (key: string) => (isNonNegNum(o[key]) ? (o[key] as number) / 1_000_000 : undefined);
  const perT = (key: string) => (isNonNegNum(o[key]) ? (o[key] as number) : undefined);

  const inp = perM('input_cost_per_million_tokens') ?? perT('input_cost_per_token') ?? perT('in');
  const out = perM('output_cost_per_million_tokens') ?? perT('output_cost_per_token') ?? perT('out');
  if (inp === undefined || out === undefined) return null;

  const row: ModelRateRow = { in: inp, out };
  const cr =
    perM('cache_read_input_token_cost_per_million_tokens') ??
    perT('cache_read_input_token_cost') ??
    perT('cr');
  const cw =
    perM('cache_creation_input_token_cost_per_million_tokens') ??
    perT('cache_creation_input_token_cost') ??
    perT('cw');
  const cw1h =
    perM('cache_creation_1h_cost_per_million_tokens') ??
    perT('cache_creation_input_token_cost_above_1hr') ??
    perT('cw1h');

  if (cr !== undefined) row.cr = cr;
  if (cw !== undefined) row.cw = cw;
  if (cw1h !== undefined) row.cw1h = cw1h;
  return row;
}
