import { useEffect, useState } from "react";
import { messageOf } from "../utils/request";

type DecisionState = "idle" | "submitting" | "decided" | "error";

function secondsUntil(expiresAt: string): number {
  return Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1_000));
}

/**
 * A decision the user makes once before `expiresAt`, as the tool approval and
 * escalation cards ask for: a live countdown, and `decide`, which submits the
 * choice and then locks the card.
 */
export function useTimedDecision<D>(
  expiresAt: string,
  onDecision: (decision: D) => Promise<unknown> | unknown,
) {
  const [state, setState] = useState<DecisionState>("idle");
  const [error, setError] = useState("");
  const [secondsRemaining, setSecondsRemaining] = useState(() => secondsUntil(expiresAt));

  useEffect(() => {
    const updateCountdown = () => setSecondsRemaining(secondsUntil(expiresAt));
    updateCountdown();
    const timer = window.setInterval(updateCountdown, 1_000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);

  const locked = state === "submitting" || state === "decided";

  const decide = async (decision: D) => {
    if (locked) return;
    setState("submitting");
    setError("");
    try {
      await onDecision(decision);
      setState("decided");
    } catch (caught) {
      setError(messageOf(caught, "Unable to submit decision"));
      setState("error");
    }
  };

  return { state, error, secondsRemaining, locked, decide };
}
