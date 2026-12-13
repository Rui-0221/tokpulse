import { describe, expect, it } from 'vitest';
import { inferProviderFromModel, normalizeModelId } from '../src/server/pricing/aliases.js';
import { PricingEngine } from '../src/server/pricing/engine.js';

describe('PricingEngine & Aliases', () => {
  const engine = new PricingEngine();

  it('normalizes real-world model variants and strips reasoning/experiment suffixes safely', () => {
    expect(normalizeModelId('claude-sonnet-4.6-high')).toBe('claude-sonnet-4-6');
    expect(normalizeModelId('anthropic/claude-4-6-sonnet')).toBe('claude-sonnet-4-6');
    expect(normalizeModelId('gemini-4-hydrogen-tiered-high')).toBe('gemini-4-hydrogen');
    expect(normalizeModelId('gemini-3.8-flash-tiered')).toBe('gemini-3.8-flash');
    expect(normalizeModelId('gemini-3.8-flash-exp-a')).toBe('gemini-3.8-flash');
    expect(normalizeModelId('gemini-3p7-flash-exp-d')).toBe('gemini-3.7-flash');
    expect(normalizeModelId('gemini-4-argon-trial')).toBe('gemini-4-argon');
    expect(normalizeModelId('dsv4-flash-vision')).toBe('deepseek-v4-flash');
    expect(normalizeModelId('deepseek-v4.1-flash')).toBe('deepseek-v4-flash');

    expect(inferProviderFromModel('gemini-4-neon')).toBe('google');
    expect(inferProviderFromModel('claude-opus-5-5')).toBe('anthropic');
    expect(inferProviderFromModel('gpt-6.2-sol')).toBe('openai');
    expect(inferProviderFromModel('deepseek-flash')).toBe('deepseek');
  });

  it('prices Anthropic >200k requests using WHOLE-REQUEST tiering (fixing tokscale marginal/per-bucket bug)', () => {
    // Claude Sonnet 4.5 / 4.6 standard vs >200k rates:
    // Standard: in=$3/M, out=$15/M, cr=$0.30/M
    // >200k:    in=$6/M, out=$22.50/M, cr=$0.60/M
    // Case: 5k fresh input + 210k cache read = 215k total context (>200k!), plus 10k output.
    // Under tokscale's buggy per-bucket marginal math:
    //   input=5k (<200k -> billed at $3/M!), cacheRead=200k@$0.30 + 10k@$0.60, output=10k (<200k -> billed at $15/M!).
    // Under real Anthropic whole-request billing (TokPulse):
    //   ALL buckets switch to >200k tier: 5k@$6/M ($0.03) + 210k@$0.60/M ($0.126) + 10k@$22.50/M ($0.225) = $0.381.
    const est = engine.estimateCall('claude-sonnet-4-5', 'anthropic', {
      input: 5_000,
      output: 10_000,
      cacheRead: 210_000,
      cacheWrite: 0,
      cacheWrite1h: 0,
      reasoning: 0,
    });

    expect(est.costSource).toBe('builtin');
    expect(est.costUsd).toBeCloseTo(0.381, 5);
    // Gross cache read savings at active >200k tier: 210k * ($6 - $0.60)/M = $1.134
    expect(est.grossCacheSavingsUsd).toBeCloseTo(1.134, 5);
    expect(est.netCacheSavingsUsd).toBeCloseTo(1.134, 5);
  });

  it('prices 5m and 1h Claude cache writes distinctly and computes net cache savings accurately', () => {
    // Claude Sonnet 4.5 below 200k: in=$3/M, out=$15/M, cr=$0.30/M, cw5m=$3.75/M, cw1h=$6/M
    const est = engine.estimateCall('claude-sonnet-4-5', 'anthropic', {
      input: 10_000,
      output: 1_000,
      cacheRead: 100_000,
      cacheWrite: 30_000,
      cacheWrite1h: 10_000, // 20k at 5m + 10k at 1h
      reasoning: 0,
    });

    // input: 0.03, output: 0.015, cr: 0.03, cw5m: 20k*3.75/M=0.075, cw1h: 10k*6/M=0.06 -> total = 0.21
    expect(est.costUsd).toBeCloseTo(0.21, 5);
    // Gross read savings: 100k * (3 - 0.3)/M = 0.27
    // Write surcharge: 20k * (3.75 - 3)/M = 0.015 + 10k * (6 - 3)/M = 0.030 -> 0.045
    // Net cache savings: 0.27 - 0.045 = 0.225
    expect(est.grossCacheSavingsUsd).toBeCloseTo(0.27, 5);
    expect(est.netCacheSavingsUsd).toBeCloseTo(0.225, 5);
  });

  it('works 100% offline on cold start with embedded pricing catalog (never $0.00)', () => {
    const models = ['gemini-4-neon', 'gpt-6.2-sol', 'claude-opus-5-5', 'deepseek-flash'];
    for (const m of models) {
      const est = engine.estimateCall(m, undefined, {
        input: 100_000,
        output: 10_000,
        cacheRead: 500_000,
        cacheWrite: 0,
        cacheWrite1h: 0,
        reasoning: 0,
      });
      expect(est.costSource).toBe('builtin');
      expect(est.costUsd).toBeGreaterThan(0);
    }
  });
});
