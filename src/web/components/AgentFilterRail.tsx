import type { AgentId } from '../../shared/types.js';
import type { PaletteChoice } from '../hooks/useTheme.js';
import { getAgentColor } from '../utils/format.js';

interface AgentFilterRailProps {
  availableClients: Array<{ id: AgentId; label: string; messages: number }>;
  selectedClients: AgentId[];
  palette: PaletteChoice;
  onToggleClient: (id: AgentId) => void;
  onClearClients: () => void;
}

export function AgentFilterRail({
  availableClients,
  selectedClients,
  palette,
  onToggleClient,
  onClearClients,
}: AgentFilterRailProps) {
  const allSelected = selectedClients.length === 0;
  const totalCalls = availableClients.reduce((sum, c) => sum + c.messages, 0);

  return (
    <nav className="agent-rail" aria-label="按 Agent 筛选">
      <button
        type="button"
        className="agent-chip stagger-item"
        aria-pressed={allSelected}
        onClick={onClearClients}
      >
        <span>全部 Agent</span>
        <span className="agent-chip-count">{totalCalls.toLocaleString()}</span>
      </button>

      {availableClients.map((client) => {
        const active = selectedClients.includes(client.id);
        return (
          <button
            key={client.id}
            type="button"
            className="agent-chip stagger-item"
            aria-pressed={active}
            onClick={() => onToggleClient(client.id)}
          >
            <span
              className="agent-chip-dot"
              style={{ backgroundColor: getAgentColor(client.id, palette) }}
              aria-hidden="true"
            />
            <span>{client.label}</span>
            <span className="agent-chip-count">{client.messages.toLocaleString()}</span>
          </button>
        );
      })}
    </nav>
  );
}
