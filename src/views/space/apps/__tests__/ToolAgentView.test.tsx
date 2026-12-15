import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToolAgentView } from "../ToolAgentView";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import * as api from "../../../../services/api";

function ToolsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <ToolAgentView />
      <output aria-label="Current URL">
        {location.pathname + location.search + location.hash}
      </output>
      <button onClick={() => navigate(-1)}>Back</button>
      <button onClick={() => navigate(1)}>Forward</button>
    </>
  );
}

describe("ToolAgentView", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("shows an approval card and posts the decision", async () => {
    const submitSpy = vi.spyOn(api, "submitToolApproval").mockResolvedValue({});
    // Only an approval_required event: the real backend blocks on the decision
    // before continuing, so no done/answer arrives yet and the card stays mounted.
    async function* fake() {
      yield {
        type: "approval_required",
        approval: {
          id: "ap1",
          tool_name: "web_search",
          arguments: {},
          expires_at: "2030-01-01T00:00:00Z",
        },
      } as const;
    }
    vi.spyOn(api, "sendToolMessage").mockImplementation(fake as never);

    render(<ToolAgentView />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText("Tool agent message"), {
      target: { value: "go" },
    });
    fireEvent.click(screen.getByText("Send"));

    const approveBtn = await screen.findByRole("button", { name: /approve/i });
    fireEvent.click(approveBtn);
    await waitFor(() => expect(submitSpy).toHaveBeenCalledWith("ap1", "approve"));
  });

  it("shows an escalation card, posts the decision, and clears it on done", async () => {
    let resolveDecision!: () => void;
    const decided = new Promise<void>((resolve) => {
      resolveDecision = resolve;
    });
    const submitSpy = vi.spyOn(api, "submitToolEscalation").mockImplementation(async () => {
      resolveDecision();
      return {};
    });
    // Mirrors the approval test's real-backend-blocks-on-the-decision setup:
    // `done` only arrives after the decision endpoint has been called.
    async function* fake() {
      yield {
        type: "escalation_required",
        escalation: {
          id: "esc1",
          tool_name: "send_email",
          arguments: {},
          category: "unknown",
          message: "remote tool reported an error",
          attempts: 1,
          expires_at: "2030-01-01T00:00:00Z",
        },
      } as const;
      await decided;
      yield { type: "done", session_id: "s1", tool_calls: [], num_turns: 1 } as const;
    }
    vi.spyOn(api, "sendToolMessage").mockImplementation(fake as never);

    render(<ToolAgentView />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText("Tool agent message"), {
      target: { value: "go" },
    });
    fireEvent.click(screen.getByText("Send"));

    const skipBtn = await screen.findByRole("button", { name: /skip/i });
    fireEvent.click(skipBtn);
    await waitFor(() => expect(submitSpy).toHaveBeenCalledWith("esc1", "skip"));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /skip/i })).not.toBeInTheDocument(),
    );
  });

  it("renders streamed tool calls and the answer", async () => {
    async function* fake() {
      yield { type: "progress", turn: 1, text: "search · 3 docs" } as const;
      yield {
        type: "tool_call",
        tool_name: "search",
        status: "completed",
        arguments: {},
        result_summary: "3 items",
        latency_ms: 10,
        error: null,
      } as const;
      yield { type: "answer", text: "done answer" } as const;
      yield { type: "done", session_id: "s1", tool_calls: [], num_turns: 1 } as const;
    }
    vi.spyOn(api, "sendToolMessage").mockImplementation(fake as never);

    render(<ToolAgentView />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText("Tool agent message"), {
      target: { value: "find X" },
    });
    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(screen.getByText("done answer")).toBeInTheDocument());
    // Progress is ephemeral (shown only while a turn is pending); the durable
    // record after completion is the tool-call trace.
    expect(screen.getByText(/3 items/)).toBeInTheDocument();
  });

  it("keeps prior turns visible across two submits", async () => {
    const answers = ["first answer", "second answer"];
    let call = 0;
    vi.spyOn(api, "sendToolMessage").mockImplementation((() => {
      const text = answers[call++];
      async function* g() {
        yield { type: "answer", text } as const;
        yield { type: "done", session_id: "s1", tool_calls: [], num_turns: 1 } as const;
      }
      return g();
    }) as never);

    render(<ToolAgentView />, { wrapper: MemoryRouter });
    const input = screen.getByLabelText("Tool agent message");
    fireEvent.change(input, { target: { value: "q1" } });
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(screen.getByText("first answer")).toBeInTheDocument());
    fireEvent.change(input, { target: { value: "q2" } });
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(screen.getByText("second answer")).toBeInTheDocument());
    expect(screen.getByText("first answer")).toBeInTheDocument();
    expect(screen.getByText("q1")).toBeInTheDocument();
  });

  it("shows the no-model banner on NO_LOCAL_MODEL", async () => {
    vi.spyOn(api, "sendToolMessage").mockImplementation((() => {
      async function* g() {
        throw new Error("NO_LOCAL_MODEL");
        yield undefined as never;
      }
      return g();
    }) as never);

    render(<ToolAgentView />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText("Tool agent message"), {
      target: { value: "hi" },
    });
    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(screen.getByText(/needs a local model/)).toBeInTheDocument());
  });
});

describe("ToolAgentView truncation notice", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("tells the user when the answer was cut short", async () => {
    async function* fake() {
      yield { type: "answer", text: "Hybrid retrieval combines dense and" } as const;
      yield {
        type: "done",
        session_id: "s1",
        tool_calls: [],
        num_turns: 2,
        truncated: true,
      } as const;
    }
    vi.spyOn(api, "sendToolMessage").mockImplementation(fake as never);

    render(<ToolAgentView />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText("Tool agent message"), {
      target: { value: "explain retrieval" },
    });
    fireEvent.click(screen.getByText("Send"));

    expect(await screen.findByRole("status")).toHaveTextContent(/cut short/i);
  });

  it("shows no notice when the answer completed", async () => {
    async function* fake() {
      yield { type: "answer", text: "All done." } as const;
      yield {
        type: "done",
        session_id: "s1",
        tool_calls: [],
        num_turns: 2,
        truncated: false,
      } as const;
    }
    vi.spyOn(api, "sendToolMessage").mockImplementation(fake as never);

    render(<ToolAgentView />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText("Tool agent message"), {
      target: { value: "hi" },
    });
    fireEvent.click(screen.getByText("Send"));

    await screen.findByText("All done.");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("ToolAgentView tool catalog", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("binds discovery keywords to the URL without sending them to the agent", async () => {
    vi.spyOn(api, "listTools").mockResolvedValue([]);
    const discover = vi.spyOn(api, "discoverAdminTools").mockResolvedValue({
      request: "weather & maps",
      stage1_servers: [],
      stage2_tools: {},
      final_tools: [{ name: "web_search", server: "local", score: 0.91 }],
    });
    const send = vi.spyOn(api, "sendToolMessage");
    render(
      <MemoryRouter initialEntries={["/space/apps/tools?search_word=weather&dev=1#registry"]}>
        <ToolsPage />
      </MemoryRouter>,
    );
    await screen.findByText(/0 registered across 0 servers/);
    const input = screen.getByLabelText("Discovery query");
    expect(input).toHaveValue("weather");
    expect(screen.getByLabelText("Tool agent message")).toHaveValue("");
    expect(discover).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "  weather & maps  " } });
    expect(screen.getByLabelText("Current URL").textContent).toBe(
      "/space/apps/tools?search_word=weather&dev=1#registry",
    );
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText(/\(local, 0\.910\)/);
    expect(discover).toHaveBeenCalledWith("weather & maps");
    expect(input).toHaveValue("weather & maps");
    expect(screen.getByLabelText("Current URL").textContent).toBe(
      "/space/apps/tools?search_word=weather+%26+maps&dev=1#registry",
    );
    fireEvent.change(input, { target: { value: "unsent draft" } });
    fireEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(input).toHaveValue("weather"));
    fireEvent.click(screen.getByText("Forward"));
    await waitFor(() => expect(input).toHaveValue("weather & maps"));
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Discover" }));
    expect(input).toHaveValue("");
    expect(screen.getByLabelText("Current URL").textContent).toBe(
      "/space/apps/tools?dev=1#registry",
    );
    expect(discover).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it("lists the tool inventory the agent is choosing from", async () => {
    vi.spyOn(api, "listTools").mockResolvedValue([
      {
        name: "web_search",
        description: "Search the web",
        parameters: {},
        source: "function",
        provider_id: null,
        agent_callable: true,
        user_scoped: false,
      },
      {
        name: "search",
        description: "Search the corpus",
        parameters: {},
        source: "function",
        provider_id: null,
        agent_callable: false,
        user_scoped: false,
      },
    ]);

    render(<ToolAgentView />, { wrapper: MemoryRouter });

    expect(await screen.findByText(/2 registered across 1 server/)).toBeInTheDocument();
    expect(screen.getByText("Search the web")).toBeInTheDocument();
    // The flag that explains why the agent cannot call this one.
    expect(screen.getByText("not offered to agents")).toBeInTheDocument();
    // Whoever can list the inventory can manage it.
    expect(screen.getByRole("link", { name: "Manage tools" })).toHaveAttribute(
      "href",
      "/space/tools",
    );
  });

  it("asks for an admin session rather than erroring when listing is forbidden", async () => {
    vi.spyOn(api, "listTools").mockRejectedValue(
      Object.assign(new Error("Forbidden"), { status: 403 }),
    );

    render(<ToolAgentView />, { wrapper: MemoryRouter });

    expect(await screen.findByText("Tool inventory needs an admin session.")).toBeInTheDocument();
    // Not an error banner: using the agent without admin is a normal state.
    expect(document.querySelector(".error-banner")).toBeNull();
    // And the agent itself still works.
    expect(screen.getByLabelText("Tool agent message")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Manage tools" })).toBeNull();
  });

  it("reports an unavailable inventory distinctly from a permission problem", async () => {
    vi.spyOn(api, "listTools").mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));

    render(<ToolAgentView />, { wrapper: MemoryRouter });

    expect(await screen.findByText("Tool inventory is unavailable right now.")).toBeInTheDocument();
  });

  it("ranks tools for a query without involving the model", async () => {
    vi.spyOn(api, "listTools").mockResolvedValue([]);
    const discover = vi.spyOn(api, "discoverAdminTools").mockResolvedValue({
      request: "weather",
      stage1_servers: [],
      stage2_tools: {},
      final_tools: [{ name: "web_search", server: "local", score: 0.91 }],
    });
    const send = vi.spyOn(api, "sendToolMessage");

    render(<ToolAgentView />, { wrapper: MemoryRouter });
    await screen.findByText(/0 registered across 0 servers/);

    fireEvent.change(screen.getByLabelText("Discovery query"), {
      target: { value: "weather" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Discover" }));

    await waitFor(() => expect(discover).toHaveBeenCalledWith("weather"));
    expect(await screen.findByText(/\(local, 0\.910\)/)).toBeInTheDocument();
    // Discovery must not go through the agent.
    expect(send).not.toHaveBeenCalled();
  });
});

describe("ToolAgentView degraded notice", () => {
  beforeEach(() => vi.restoreAllMocks());

  function streamOnce(done: Record<string, unknown>, text = "search-only list") {
    return (async function* () {
      yield { type: "answer", text } as const;
      yield {
        type: "done",
        session_id: "s1",
        tool_calls: [],
        num_turns: 0,
        truncated: false,
        ...done,
      } as const;
    })();
  }

  async function send() {
    fireEvent.change(screen.getByLabelText("Tool agent message"), {
      target: { value: "find docs" },
    });
    fireEvent.click(screen.getByText("Send"));
  }

  it("marks a degraded answer with a notice carrying the reason", async () => {
    vi.spyOn(api, "sendToolMessage").mockImplementation((() =>
      streamOnce({ degraded: "model_unavailable" })) as never);
    render(<ToolAgentView />, { wrapper: MemoryRouter });
    await send();
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("⚠ Model unavailable — degraded answer");
    expect(notice).toHaveAttribute("title", "model_unavailable");
  });

  it("shows no notice when done omits degraded", async () => {
    vi.spyOn(api, "sendToolMessage").mockImplementation((() => streamOnce({})) as never);
    render(<ToolAgentView />, { wrapper: MemoryRouter });
    await send();
    await screen.findByText("search-only list");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("shows no notice when done carries degraded: null", async () => {
    vi.spyOn(api, "sendToolMessage").mockImplementation((() =>
      streamOnce({ degraded: null })) as never);
    render(<ToolAgentView />, { wrapper: MemoryRouter });
    await send();
    await screen.findByText("search-only list");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("ToolAgentView stream lifecycle", () => {
  it("aborts the running stream when it unmounts", async () => {
    let signal: AbortSignal | undefined;
    vi.spyOn(api, "sendToolMessage").mockImplementation(((
      _body: unknown,
      init?: { signal?: AbortSignal },
    ) => {
      signal = init?.signal;
      // A stream that never ends, as one still running would.
      return { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
    }) as never);

    const { unmount } = render(<ToolAgentView />, { wrapper: MemoryRouter });
    fireEvent.change(screen.getByLabelText("Tool agent message"), {
      target: { value: "hi" },
    });
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(api.sendToolMessage).toHaveBeenCalled());

    unmount();
    expect(signal?.aborted).toBe(true);
  });
});
