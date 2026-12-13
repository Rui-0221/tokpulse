import type { UnifiedMessage } from '../../shared/types.js';

// Only consume explicitly selected user text or native title fields. Never stringify an input object.
export function cleanTitle(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const part of value) {
      const text = typeof part === 'string' ? part :
        part && (!part.type || part.type === 'text' || part.type === 'input_text') ? part.text : undefined;
      const title = typeof text === 'string' ? cleanTitle(text) : undefined;
      if (title) return title;
    }
    return;
  }
  if (typeof value !== 'string') return;
  let text = value.slice(0, 4096).trim();
  if (/^(?:#*\s*AGENTS\.md instructions|You are (?:Codex|Claude Code)|This session is being continued|<command-name>|<local-command-|<turn_aborted>|<subagent_notification>|<task-notification>)/i.test(text)) return;
  text = text
    .replace(/<(system[\w-]*|environment_context|codex_internal_context|recommended_plugins|skill|user_instructions|external_codex_apps_open_page|send_user_message_question_reply|instructions|permissions instructions|developer[\w-]*|ide_[\w-]+|app-context|context|user_info|environment_details|tool_result|reminder)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,' ')
    .replace(/<[^>]{1,256}>/g,' ')
    .replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim()
    .replace(/^\/(?:goal|plan)\s+/i,'');
  if (!text || !/[\p{L}\p{N}]/u.test(text) || /^(?:\{|\[)["{]|^\x60{3}|^data:|^[a-f0-9-]{32,}$/i.test(text)) return;
  if (/(?:bearer\s+|(?:api[_ -]?key|password|secret|access_token)\s*[:=]|sk-[\w-]{12,}|-----BEGIN |[a-z0-9+/=_-]{64,})/i.test(text)) return;
  const chars = Array.from(text);
  return chars.length > 72 ? chars.slice(0,71).join('') + '…' : text;
}

export class SessionTitle {
  private native?: string;
  private fallback?: string;
  set(value: unknown) { this.native = cleanTitle(value) ?? this.native; }
  user(value: unknown) { if (!this.native) this.fallback ??= cleanTitle(value); }
  get value() { return this.native ?? this.fallback; }
  apply(messages: UnifiedMessage[]) {
    if (this.value) for (const m of messages) m.sessionTitle = this.value;
    return messages;
  }
}
