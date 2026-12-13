/**
 * Deterministic model alias resolution & provider inference.
 * Never guesses across unrelated vendors (avoiding tokscale's fuzzy mispricing bugs).
 */

const EXACT_ALIASES: Record<string, string> = {
  // OpenCode / community nicknames
  'big-pickle': 'glm-4.7',
  'big pickle': 'glm-4.7',
  bigpickle: 'glm-4.7',

  // Kimi / Moonshot
  k2p5: 'kimi-k2-thinking',
  'k2-p5': 'kimi-k2-thinking',
  k2p6: 'kimi-k2.6',
  'k2-p6': 'kimi-k2.6',
  'kimi-k2p6': 'kimi-k2.6',
  'kimi-k2.5-thinking': 'kimi-k2-thinking',
  'kimi-for-coding': 'kimi-k2.7-code',
  'kimi-for-coding-highspeed': 'kimi-k2.7-code-highspeed',
  k3: 'kimi-k3',
  'k3-256k': 'kimi-k3',
  'k3.1-pro': 'kimi-k3.1-pro',
  'k3.1-pro-highspeed': 'kimi-k3.1-pro-highspeed',
  'k2d6-agent': 'kimi-k2.6',
  'k3-agent': 'kimi-k3',
  'k3-agent-swarm': 'kimi-k3',
  'kimi-k2.5-nvfp4': 'kimi-k2.5',
  'kimi-k2-instruct-0905': 'kimi-k2.5',

  // Antigravity placeholder & orchestrator mappings (verified against local DBs)
  model_placeholder_m16: 'gemini-3.1-pro',
  model_placeholder_m18: 'gemini-3-flash-preview',
  model_placeholder_m20: 'gemini-3.5-flash-medium',
  model_placeholder_m26: 'claude-opus-4-6',
  model_placeholder_m35: 'claude-sonnet-4-6',
  model_placeholder_m36: 'gemini-3.1-pro',
  model_placeholder_m37: 'gemini-3.1-pro',
  model_placeholder_m47: 'gemini-3-flash-preview',
  model_placeholder_m84: 'gemini-3-flash-preview',
  model_placeholder_m132: 'gemini-3.5-flash-high',
  model_placeholder_m133: 'gemini-3.5-flash-high',
  model_placeholder_m187: 'gemini-3.5-flash-extra-low',
  model_placeholder_m417: 'gemini-4-argon',
  model_placeholder_m418: 'gemini-4-argon',
  model_placeholder_m419: 'gemini-4-argon',
  model_placeholder_m427: 'gemini-4-carbon',
  model_placeholder_m437: 'gemini-4-carbon',
  model_placeholder_m438: 'gemini-4-carbon',
  model_placeholder_m525: 'gemini-4-hydrogen',
  model_placeholder_m526: 'gemini-4-hydrogen',
  model_placeholder_m527: 'gemini-4-hydrogen',
  model_placeholder_m528: 'gemini-4-hydrogen',
  model_placeholder_m532: 'gemini-4-neon',
  model_placeholder_m533: 'gemini-4-neon',
  model_placeholder_m534: 'gemini-4-neon',
  model_placeholder_m535: 'gemini-4-neon',
  model_placeholder_m537: 'gemini-4-neon',
  model_placeholder_m667: 'gemini-4-carbon',
  model_placeholder_m668: 'gemini-4-argon',
  model_placeholder_m669: 'gemini-4-hydrogen',
  model_placeholder_m681: 'gemini-4-argon',

  'gemini-pro-default': 'gemini-3.1-pro',
  'gemini-pro-agent': 'gemini-3.1-pro',
  'gemini-3-flash-agent': 'gemini-3.5-flash-high',
  'gemini-3-flash-a': 'gemini-3.5-flash-high',
  'gemini-3-flash-b': 'gemini-3.5-flash-high',
  'gemini-3-flash-c': 'gemini-3-flash-preview',
  'gemini-3-flash': 'gemini-3-flash-preview',
  'gemini-3.5-flash-low': 'gemini-3.5-flash-medium',
  'gemini-flash-worker-agy': 'gemini-4-hydrogen',
  'gemini-pro-orchestrator-neon': 'gemini-4-neon',
  'gemini-pro-orchestrator-g1-pro': 'gemini-4-argon',
  'gemini-pro-orchestrator-argon': 'gemini-4-argon',
  'gemini-pro-orchestrator': 'gemini-4-carbon',
  'gemini-4-hydrogen-tiered-high': 'gemini-4-hydrogen',
  'gemini-4-hydrogen-tiered-medium': 'gemini-4-hydrogen',
  'gemini-4-hydrogen-tiered-low': 'gemini-4-hydrogen',
  'gemini-4-neon-xhigh': 'gemini-4-neon',
  'gemini-4-neon-high': 'gemini-4-neon',
  'gemini-4-neon-medium': 'gemini-4-neon',
  'gemini-4-argon-high': 'gemini-4-argon',
  'gemini-4-argon-trial': 'gemini-4-argon',
  'gemini-4-carbon-high': 'gemini-4-carbon',
  'gemini-3.8-flash-n': 'gemini-3.8-flash',
  'gemini-3.8-flash-tiered': 'gemini-3.8-flash',
  'gemini-3.8-flash-control': 'gemini-3.8-flash',
  'gemini-3.8-flash-exp-a': 'gemini-3.8-flash',
  'gemini-3p7-flash-exp-d': 'gemini-3.7-flash',

  // DeepSeek aliases
  'dsv4-flash-vision': 'deepseek-v4-flash',
  'deepseek-v4.1-flash': 'deepseek-v4-flash',

  // Anthropic Claude canonical spellings
  'claude-opus-4-0': 'claude-opus-4',
  'claude-sonnet-4-0': 'claude-sonnet-4',
  'claude-opus-41': 'claude-opus-4-1',
  'claude-opus-4.5': 'claude-opus-4-5',
  'claude-sonnet-4.5': 'claude-sonnet-4-5',
  'claude-haiku-4.5': 'claude-haiku-4-5',
  'claude-opus-4.6': 'claude-opus-4-6',
  'claude-sonnet-4.6': 'claude-sonnet-4-6',
  'claude-haiku-4.6': 'claude-haiku-4-6',
  'claude-opus-4.7': 'claude-opus-4-7',
  'claude-opus-4.8': 'claude-opus-4-8',
  'claude-opus-5.5': 'claude-opus-5-5',
  'claude-sonnet-5.5': 'claude-sonnet-5-5',
  'claude-haiku-5.5': 'claude-haiku-5-5',
  'claude-fable-5.1': 'claude-fable-5-1',
  'claude-fable-5.2': 'claude-fable-5-2',
  'claude-mythos-5.1': 'claude-mythos-5-1',
  'claude-mythos-5.2': 'claude-mythos-5-2',

  // OpenAI / Codex
  'daybreak-blue-latest': 'gpt-5.6-sol',
  'gpt-daybreak-blue-latest': 'gpt-5.6-sol',
  model_openai_gpt_oss_120b_medium: 'gpt-oss-120b-medium',

  // Stealth / free preview models
  'ox-alpha': 'opencode-go/ox-alpha-free',
  'stealth/ox-alpha': 'opencode-go/ox-alpha-free',
  'x-preview-f-free': 'opencode/x-preview-f-free',

  // MiniMax
  'minimax-m3': 'minimax/minimax-m3',
};

const KNOWN_CLIENT_PREFIXES = [
  'kimi-code/',
  'qoder/',
  'qoder-cn/',
  'anthropic/',
  'openai/',
  'google/',
  'gemini/',
  'deepseek/',
  'moonshot/',
  'moonshotai/',
  'zhipu/',
  'zai/',
  'z-ai/',
  'xai/',
  'x-ai/',
  'qwen/',
  'minimax/',
  'xiaomi/',
  'mimo/',
  'tencent/',
  'hunyuan/',
  'openrouter/',
];

const EFFORT_SUFFIX_RE =
  /-(?:thinking|xhigh|high|medium|low|minimal|fast|tiered(?:-(?:high|medium|low))?|trial|control|exp-[a-z0-9]+)$/i;

export function normalizeModelId(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'unknown';

  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(EXACT_ALIASES, lower)) return EXACT_ALIASES[lower]!;

  // Strip known provider prefix to check alias table
  for (const prefix of KNOWN_CLIENT_PREFIXES) {
    if (lower.startsWith(prefix)) {
      const bare = lower.slice(prefix.length);
      if (Object.hasOwn(EXACT_ALIASES, bare)) return EXACT_ALIASES[bare]!;
      // Re-normalize Anthropic dotted variants like anthropic/claude-4-6-sonnet
      const claudeFlipped = bare.match(/^claude-(\d+)[.-](\d+)-(opus|sonnet|haiku)$/);
      if (claudeFlipped) {
        return `claude-${claudeFlipped[3]}-${claudeFlipped[1]}-${claudeFlipped[2]}`;
      }
      // Strip reasoning-effort suffix on well-known families (claude/gemini/grok)
      const stripped = stripKnownEffortSuffix(bare);
      if (Object.hasOwn(EXACT_ALIASES, stripped)) return EXACT_ALIASES[stripped]!;
      return stripped;
    }
  }

  // Flip claude-4-6-sonnet -> claude-sonnet-4-6
  const claudeFlipped = lower.match(/^claude-(\d+)[.-](\d+)-(opus|sonnet|haiku)$/);
  if (claudeFlipped) {
    return `claude-${claudeFlipped[3]}-${claudeFlipped[1]}-${claudeFlipped[2]}`;
  }

  // Normalize dotted Claude minor version (claude-sonnet-4.6-high -> claude-sonnet-4-6)
  const stripped = stripKnownEffortSuffix(lower);
  if (Object.hasOwn(EXACT_ALIASES, stripped)) return EXACT_ALIASES[stripped]!;

  const claudeDotted = stripped.match(/^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)\.(\d+)$/);
  if (claudeDotted) {
    return `claude-${claudeDotted[1]}-${claudeDotted[2]}-${claudeDotted[3]}`;
  }

  return stripped;
}

function stripKnownEffortSuffix(model: string): string {
  // Only strip effort/thinking suffixes on families that encode effort in IDs
  // (never blindly strip -mini, -flash, -pro, -codex, etc.)
  if (
    model.startsWith('claude-') ||
    model.startsWith('gemini-3.1-') ||
    model.startsWith('gemini-3.7-') ||
    model.startsWith('gemini-3.8-') ||
    model.startsWith('gemini-3-pro-') ||
    model.startsWith('gemini-4-') ||
    model.startsWith('cursor-grok-')
  ) {
    let cur = model;
    for (let i = 0; i < 2; i++) {
      const next = cur.replace(EFFORT_SUFFIX_RE, '');
      if (next === cur) break;
      cur = next;
    }
    return cur;
  }
  return model;
}

export function inferProviderFromModel(modelId: string, explicitProvider?: string | null): string {
  const exp = explicitProvider?.trim().toLowerCase();
  if (exp && exp !== 'unknown' && exp !== 'default' && exp !== 'auto') {
    if (exp === 'x-ai') return 'xai';
    if (exp === 'z-ai' || exp === 'zai') return 'zhipu';
    if (exp === 'moonshotai' || exp === 'kimi-code') return 'moonshot';
    if (exp === 'deepseek-official') return 'deepseek';
    if (exp === 'gemini' || exp === 'google-vertex' || exp === 'google-ai-studio') return 'google';
    if (exp === 'openai-codex') return 'openai';
    return exp;
  }

  const m = modelId.toLowerCase();
  if (m.includes('/')) {
    const prefix = m.split('/')[0]!;
    if (prefix) return inferProviderFromModel(m.slice(prefix.length + 1), prefix);
  }
  if (m.startsWith('claude-')) return 'anthropic';
  if (m.startsWith('gpt-') || m.startsWith('o1') || m.startsWith('o3') || m.startsWith('o4') || m.includes('codex')) {
    return 'openai';
  }
  if (m.startsWith('gemini-') || m.startsWith('gemma-')) return 'google';
  if (m.startsWith('deepseek-')) return 'deepseek';
  if (m.startsWith('kimi-') || m.startsWith('moonshot-')) return 'moonshot';
  if (m.startsWith('glm-')) return 'zhipu';
  if (m.startsWith('qwen')) return 'qwen';
  if (m.startsWith('grok-')) return 'xai';
  if (m.startsWith('minimax-')) return 'minimax';
  if (m.startsWith('mimo-')) return 'xiaomi';
  if (m.startsWith('hy3') || m.startsWith('hy4') || m.startsWith('hunyuan')) return 'tencent';
  if (m.startsWith('mistral') || m.startsWith('codestral') || m.startsWith('devstral')) return 'mistral';
  if (m.startsWith('composer')) return 'cursor';
  return 'unknown';
}

export function isPlaceholderOrSyntheticModel(modelId: string): boolean {
  const m = modelId.trim().toLowerCase();
  return !m || m === 'unknown' || m === '<synthetic>' || m === 'synthetic' || m === 'auto';
}
