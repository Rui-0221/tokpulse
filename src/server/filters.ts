import { AGENT_LABELS, type AgentId, type GroupByStrategy } from '../shared/types.js';
import type { AggregationFilters } from './aggregator.js';

const groups = new Set<GroupByStrategy>(['client,model', 'client,provider,model', 'model', 'workspace,model']);

function calendarDate(value?: string | boolean): string | undefined {
  if (value === undefined) return;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,10) !== value) {
    throw new RangeError('Expected a valid calendar date YYYY-MM-DD');
  }
  return value;
}

export function parseFilters(raw: Record<string, string | boolean | undefined>): AggregationFilters {
  const window = String(raw.days ?? '30').toLowerCase();
  const days = window === 'all' ? 'all' : /^\d+d?$/.test(window) ? parseInt(window, 10) : NaN;
  if (days !== 'all' && !(days >= 1 && days <= 3650)) throw new RangeError('Expected days 1..3650 or all');
  const since = calendarDate(raw.since);
  const until = calendarDate(raw.until);
  if (since && until && since > until) throw new RangeError('since must not be after until');
  const groupBy = (raw.groupBy ?? 'client,model') as GroupByStrategy;
  if (!groups.has(groupBy)) throw new RangeError('Unknown grouping');
  const clients = [...new Set(String(raw.clients ?? '').split(',').map(c => c.trim()).filter(Boolean))];
  if (clients.some(c => !Object.hasOwn(AGENT_LABELS, c) || c === 'cursor')) throw new RangeError('Unknown client');
  return {days, since, until, clients: clients as AgentId[], groupBy};
}
