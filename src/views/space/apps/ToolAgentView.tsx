import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { useKeywordSearch } from "../../../hooks/useKeywordSearch";
import {
  discoverAdminTools,
  errorStatus,
  listTools,
  sendToolMessage,
  submitToolApproval,
  submitToolEscalation,
} from "../../../services/api";
import { groupToolsByServer } from "../../../utils/toolCatalog";
import { routePath } from "../../../config/routes";
import type {
  CatalogServer,
  ConversationTurn,
  ToolApprovalView,
  ToolDiscoverResult,
  ToolEscalationView,
} from "../../../models";
import { ToolApprovalCard } from "../../../components/ToolApprovalCard";
import { ToolCatalog } from "../../../components/ToolCatalog";
import { ToolEscalationCard } from "../../../components/ToolEscalationCard";
import { Transcript } from "../../../components/Transcript";
import { messageOf } from "../../../utils/request";

export function ToolAgentView() {
  const { query, setQuery, commitKeyword } = useKeywordSearch();
  const [message, setMessage] = useState("");
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [turns, setTurns] = useState<ConversationTurn[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<ToolApprovalView[]>([]);
  const [pendingEscalations, setPendingEscalations] = useState<ToolEscalationView[]>([]);
  const [noModel, setNoModel] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [servers, setServers] = useState<CatalogServer[] | null>(null);
  const [registeredCount, setRegisteredCount] = useState(0);
  const [discovery, setDiscovery] = useState<ToolDiscoverResult | null>(null);
  const [catalogNote, setCatalogNote] = useState<string | undefined>(undefined);

  // The inventory the agent is choosing from. /admin/tools is require_admin, so
  // a non-admin gets a note rather than an error banner — using the agent
  // without being able to list its tools is a normal state, not a failure.
  useEffect(() => {
    let alive = true;
    listTools().then(
      (tools) => {
        if (!alive) return;
        setServers(groupToolsByServer(tools));
        setRegisteredCount(tools.length);
      },
      (err) => {
        if (!alive) return;
        const status = errorStatus(err);
        setServers([]);
        setCatalogNote(
          status === 401 || status === 403
            ? "Tool inventory needs an admin session."
            : "Tool inventory is unavailable right now.",
        );
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    // Aborted on unmount, so leaving the page stops the agent's run.
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  // Stable across keystrokes, so the memoized catalog skips re-rendering.
  const searchBinding = useMemo(
    () => ({ query, onQueryChange: setQuery, onSubmit: commitKeyword }),
    [query, setQuery, commitKeyword],
  );
  const handleDiscover = useCallback(
    (q: string) => discoverAdminTools(q).then(setDiscovery, () => setDiscovery(null)),
    [],
  );

  function patchLastAssistant(fn: (t: ConversationTurn) => ConversationTurn) {
    setTurns((prev) => {
      const next = [...prev];
      for (let i = next.length - 1; i >= 0; i--) {
        if (next[i].role === "assistant") {
          next[i] = fn(next[i]);
          break;
        }
      }
      return next;
    });
  }

  async function submit() {
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    setNoModel(false);
    setTruncated(false);
    setPendingApprovals([]);
    setPendingEscalations([]);
    setTurns((prev) => [
      ...prev,
      { role: "user", content: text },
      { role: "assistant", content: "", toolCalls: [], progress: [], pending: true },
    ]);
    try {
      for await (const e of sendToolMessage(
        { message: text, session_id: sessionId },
        { signal: lifetime.current?.signal },
      )) {
        if (e.type === "progress")
          patchLastAssistant((t) => ({ ...t, progress: [...(t.progress ?? []), e.text] }));
        else if (e.type === "tool_call")
          patchLastAssistant((t) => ({ ...t, toolCalls: [...(t.toolCalls ?? []), e] }));
        else if (e.type === "answer") patchLastAssistant((t) => ({ ...t, content: e.text }));
        else if (e.type === "approval_required") setPendingApprovals((a) => [...a, e.approval]);
        else if (e.type === "escalation_required")
          setPendingEscalations((a) => [
            ...a.filter((escalation) => escalation.id !== e.escalation.id),
            e.escalation,
          ]);
        else if (e.type === "done") {
          setSessionId(e.session_id);
          setTruncated(Boolean(e.truncated));
          setPendingApprovals([]);
          setPendingEscalations([]);
          patchLastAssistant((t) => ({ ...t, pending: false, degraded: e.degraded ?? null }));
        } else if (e.type === "error") {
          setError(e.detail);
          setPendingApprovals([]);
          setPendingEscalations([]);
          patchLastAssistant((t) => ({ ...t, pending: false }));
        }
      }
      setMessage("");
    } catch (err) {
      patchLastAssistant((t) => ({ ...t, pending: false }));
      setPendingApprovals([]);
      setPendingEscalations([]);
      if (err instanceof Error && err.message === "NO_LOCAL_MODEL") setNoModel(true);
      else setError(messageOf(err, "Tool agent failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="tool-agent-view" aria-label="Tool Agent">
      {noModel && (
        <div className="error-banner" role="alert">
          Tool Agent needs a local model — set <code>SEARCH_AGENT_MODEL</code> (or{" "}
          <code>SEARCH_AGENT_SERVER_URL</code>) in <code>.env</code> and restart the backend.
        </div>
      )}
      {truncated && (
        <p className="truncation-notice" role="status">
          This answer was cut short — generation hit the time limit. Raise{" "}
          <code>AGENTIC_SEARCH_GENERATION_TIMEOUT</code> (seconds, <code>0</code> disables) and
          restart the backend for longer answers.
        </p>
      )}
      <Transcript turns={turns} />
      {pendingApprovals.map((approval) => (
        <ToolApprovalCard
          key={approval.id}
          approval={approval}
          onDecision={(decision) =>
            submitToolApproval(approval.id, decision).finally(() =>
              setPendingApprovals((a) => a.filter((p) => p.id !== approval.id)),
            )
          }
        />
      ))}
      {pendingEscalations.map((escalation) => (
        <ToolEscalationCard
          key={escalation.id}
          escalation={escalation}
          onDecision={(decision) =>
            submitToolEscalation(escalation.id, decision).finally(() =>
              setPendingEscalations((a) => a.filter((p) => p.id !== escalation.id)),
            )
          }
        />
      ))}
      {error && <div className="error-banner">{error}</div>}
      <div className="tool-agent-view__composer">
        <input
          aria-label="Tool agent message"
          value={message}
          onChange={(ev) => setMessage(ev.target.value)}
          onKeyDown={(ev) => ev.key === "Enter" && submit()}
          placeholder="Ask the tool agent to do something…"
          disabled={busy}
        />
        <button onClick={submit} disabled={busy}>
          {busy ? "Running…" : "Send"}
        </button>
      </div>
      {/* The inventory loaded, so this is an admin: /admin/tools and the page share the gate. */}
      {servers !== null && !catalogNote && (
        <Link className="tool-agent-view__manage" to={routePath("space-tools")}>
          Manage tools
        </Link>
      )}
      <ToolCatalog
        servers={servers}
        registeredCount={registeredCount}
        discovery={discovery}
        searchBinding={searchBinding}
        onDiscover={handleDiscover}
        note={catalogNote}
      />
    </section>
  );
}
