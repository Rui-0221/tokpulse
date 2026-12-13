import type { SessionSummary } from '../../shared/types.js';

/** Native disclosure also works on touchscreens without hover. */
export function SessionIdentity({ session }: { session: SessionSummary }) {
  const { sessionId, sessionTitle, workspaceLabel } = session;
  const short = sessionId.length > 16 ? sessionId.slice(0, 8) + '…' + sessionId.slice(-5) : sessionId;
  return (
    <details className="session-identity">
      <summary title={[sessionTitle, workspaceLabel, sessionId].filter(Boolean).join(' · ')}>
        <span className="session-title">{sessionTitle || sessionId}</span>
        <span className="session-context">
          <span>{workspaceLabel || '未指定项目'}</span>
          {sessionTitle && <span className="mono">{short}</span>}
        </span>
      </summary>
      {sessionTitle && <div className="session-full mono">{sessionId}</div>}
    </details>
  );
}
