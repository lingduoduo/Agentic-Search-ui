import { argumentText } from "./ToolApprovalCard";
import { useTimedDecision } from "../hooks/useTimedDecision";
import type { ToolEscalationView } from "../models";

type Decision = "retry" | "skip" | "cancel";

interface ToolEscalationCardProps {
  escalation: ToolEscalationView;
  onDecision: (decision: Decision) => Promise<unknown> | unknown;
}

export function ToolEscalationCard({ escalation, onDecision }: ToolEscalationCardProps) {
  const { state, error, secondsRemaining, locked, decide } = useTimedDecision<Decision>(
    escalation.expires_at,
    onDecision,
  );

  return (
    <section className="tool-approval-card" aria-label={`Tool failure: ${escalation.tool_name}`}>
      <div className="tool-approval-header">
        <div>
          <p className="tool-approval-eyebrow">Tool failed</p>
          <h3>{escalation.tool_name}</h3>
        </div>
        <p className="tool-approval-countdown" aria-live="polite">
          Expires in {secondsRemaining} {secondsRemaining === 1 ? "second" : "seconds"}
        </p>
      </div>

      <p>
        {escalation.message} · attempt {escalation.attempts}
      </p>

      <dl className="tool-approval-arguments">
        {Object.entries(escalation.arguments).map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{argumentText(value)}</dd>
          </div>
        ))}
      </dl>

      <p className="tool-approval-warning">
        This action may or may not have happened. Retry runs it again.
      </p>

      {error && (
        <p role="alert" className="tool-approval-error">
          {error}
        </p>
      )}
      {state === "decided" && <p className="tool-approval-status">Decision submitted</p>}

      <div className="tool-approval-actions">
        <button type="button" onClick={() => void decide("retry")} disabled={locked}>
          Retry
        </button>
        <button type="button" onClick={() => void decide("skip")} disabled={locked}>
          Skip
        </button>
        <button type="button" onClick={() => void decide("cancel")} disabled={locked}>
          Cancel
        </button>
      </div>
    </section>
  );
}
