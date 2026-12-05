import type { ChatSessionView } from "../models";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createAppRouter } from "../routes/router";
import { DefaultLayout } from "../views/layouts/DefaultLayout";
import { renderApp, renderWithStore } from "./renderApp";
import { createMemoryRouter, RouterProvider } from "react-router";

vi.mock("../services/api", () => ({
  // The session loader reads both before the shell mounts; an admin sees every control.
  getCurrentUser: vi.fn().mockResolvedValue({
    id: "u1",
    email: "admin@example.test",
    role: "admin",
    is_active: true,
  }),
  getPermissions: vi.fn().mockResolvedValue(["basic_access", "full_admin_panel_access"]),
  createSession: vi.fn().mockResolvedValue({ id: "s1", messages: [], title: null, user_id: null }),
  runAgent: vi.fn(),
  streamAgent: vi.fn(),
  // The Assist composer loads the domain taxonomy on mount.
  fetchSearchDomains: vi.fn().mockResolvedValue({ domains: [] }),
  // The Sources header shows the retrieval server on mount.
  getRetrievalStatus: vi.fn().mockRejectedValue(new Error("no status")),
  submitToolApproval: vi.fn(),
  getAdminSummary: vi.fn().mockRejectedValue(new Error("no admin")),
  getAnalyticsByLLM: vi.fn().mockRejectedValue(new Error()),
  getAnalyticsByPersona: vi.fn().mockRejectedValue(new Error()),
  getAnalyticsByFlow: vi.fn().mockRejectedValue(new Error()),
  // The Tools app lists the tool inventory on mount.
  listTools: vi.fn().mockResolvedValue([]),
  // The /space/tools page loads providers a page at a time.
  getToolProviders: vi.fn().mockResolvedValue({
    list: [],
    paginator: { current_page: 1, page_size: 20, total_page: 0, total_record: 0 },
  }),
  // The /space/datasets page lists the registered corpora.
  getDatasets: vi.fn().mockResolvedValue({
    list: [],
    paginator: { current_page: 1, page_size: 20, total_page: 0, total_record: 0 },
  }),
  getDataset: vi.fn().mockRejectedValue(new Error("no dataset")),
  getDatasetQueries: vi.fn().mockResolvedValue([]),
  getDatasetDocuments: vi.fn().mockResolvedValue({
    list: [],
    paginator: { current_page: 1, page_size: 20, total_page: 0, total_record: 0 },
  }),
  discoverAdminTools: vi.fn(),
  // The History panel's requests; their results do not matter here.
  getQueryHistory: vi.fn().mockRejectedValue(new Error("no history")),
  getAuditSummary: vi.fn().mockRejectedValue(new Error("no audit")),
  errorStatus: vi.fn().mockReturnValue(undefined),
}));

import * as api from "../services/api";

const mockStreamAgent = api.streamAgent as ReturnType<typeof vi.fn>;
const mockSubmitToolApproval = api.submitToolApproval as ReturnType<typeof vi.fn>;
const mockCreateSession = api.createSession as ReturnType<typeof vi.fn>;

const baseResponse = {
  session_id: "s1",
  answer: "The answer",
  citations: ["[D1]"],
  documents: [
    { id: "D1", citation: "[D1]", title: "Doc", content: "c", url: null, score: 0.9, metadata: {} },
  ],
  messages: [
    { role: "user", content: "q", metadata: {} },
    { role: "assistant", content: "The answer", metadata: {} },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/space/apps/assist");
});

async function submitQuery(query = "explain FAISS") {
  const textarea = screen.getByRole("textbox", { name: /question/i });
  await userEvent.clear(textarea);
  await userEvent.type(textarea, query);
  await userEvent.click(screen.getByRole("button", { name: /search/i }));
}

// The answer now renders in both the answer panel and the session timeline,
// so scope answer-presence checks to the answer column to stay unambiguous.
function answerPanelText(): string {
  return document.querySelector(".answer-column")?.textContent ?? "";
}

function fakeStream(intent: string, documents = baseResponse.documents) {
  async function* gen() {
    yield { type: "answer" as const, text: baseResponse.answer };
    yield {
      type: "done" as const,
      session_id: baseResponse.session_id,
      citations: baseResponse.citations,
      documents,
      intent,
    };
  }
  return gen();
}

function errorStream(message: string) {
  async function* gen() {
    yield { type: "error" as const, detail: message };
  }
  return gen();
}

describe("App adaptive layout", () => {
  it("has no intent class on initial render", async () => {
    await renderApp();
    const layout = document.querySelector(".results-layout");
    expect(layout?.classList).not.toContain("intent-search");
    expect(layout?.classList).not.toContain("intent-chat");
    expect(layout?.classList).not.toContain("intent-tool");
  });

  it("adds intent-search class to results layout on search response", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("search"));
    await renderApp();
    await submitQuery("find docs on cross-encoder reranking");
    await waitFor(() => {
      const layout = document.querySelector(".results-layout");
      expect(layout?.classList).toContain("intent-search");
    });
  });

  it("adds intent-chat class to results layout on chat response", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("chat"));
    await renderApp();
    await submitQuery("explain FAISS");
    await waitFor(() => {
      const layout = document.querySelector(".results-layout");
      expect(layout?.classList).toContain("intent-chat");
    });
  });

  it("adds intent-tool class to results layout on tool response", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("tool", []));
    await renderApp();
    await submitQuery("run API tool");
    await waitFor(() => {
      const layout = document.querySelector(".results-layout");
      expect(layout?.classList).toContain("intent-tool");
    });
  });

  it("shows error banner on API failure", async () => {
    mockStreamAgent.mockReturnValue(errorStream("No LLM configured"));
    await renderApp();
    await submitQuery("explain FAISS");
    await waitFor(() => {
      expect(screen.getByText(/no llm configured/i)).toBeInTheDocument();
    });
  });

  it("clears error when new session is created", async () => {
    mockStreamAgent.mockReturnValue(errorStream("failed"));
    await renderApp();
    await submitQuery("q");
    await waitFor(() => expect(screen.getByText(/failed/i)).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: /new/i }));
    await waitFor(() => expect(screen.queryByText(/failed/i)).not.toBeInTheDocument());
  });

  it("has no intent-badge or intent class when response omits intent", async () => {
    async function* noIntentStream() {
      yield { type: "answer" as const, text: baseResponse.answer };
      yield {
        type: "done" as const,
        session_id: baseResponse.session_id,
        citations: baseResponse.citations,
        documents: baseResponse.documents,
        intent: undefined as unknown as string,
      };
    }
    mockStreamAgent.mockReturnValue(noIntentStream());
    await renderApp();
    await submitQuery("explain FAISS");
    await waitFor(() => expect(answerPanelText()).toContain(baseResponse.answer));
    const layout = document.querySelector(".results-layout");
    expect(layout?.className).not.toMatch(/intent-(search|chat|tool)/);
    expect(document.querySelector(".intent-badge")).toBeNull();
  });
});

describe("App answer-state reset", () => {
  it("clears the prior answer and citation links from the answer panel when a follow-up query errors", async () => {
    async function* groundedStream() {
      yield { type: "answer" as const, text: "See [D1] for details." };
      yield {
        type: "done" as const,
        session_id: baseResponse.session_id,
        citations: baseResponse.citations,
        documents: baseResponse.documents,
        intent: "chat" as const,
      };
    }
    mockStreamAgent
      .mockReturnValueOnce(groundedStream())
      .mockReturnValueOnce(errorStream("second failed"));

    await renderApp();
    await submitQuery("first query");
    await waitFor(() =>
      expect(document.querySelector(".answer-column .citation-link")).not.toBeNull(),
    );

    await submitQuery("second query");
    await waitFor(() => expect(screen.getByText(/second failed/i)).toBeInTheDocument());

    const answerColumn = document.querySelector(".answer-column");
    expect(answerColumn?.querySelector(".citation-link")).toBeNull();
    expect(answerColumn?.textContent).not.toContain("See");
  });
});

describe("App session timeline", () => {
  it("appends the user query then the assistant answer after a streamed turn", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("chat"));
    await renderApp();
    await submitQuery("what is FAISS");
    await waitFor(() => expect(answerPanelText()).toContain(baseResponse.answer));

    const rows = document.querySelectorAll(".session-panel .chat-row");
    expect(rows.length).toBe(2);
    expect(rows[0].classList.contains("chat-row--user")).toBe(true);
    expect(rows[0].textContent).toContain("what is FAISS");
    expect(rows[1].classList.contains("chat-row--assistant")).toBe(true);
    expect(rows[1].textContent).toContain(baseResponse.answer);
  });
});

describe("App grounding status", () => {
  it("shows 'Grounded' when the answer has citations", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("chat"));
    await renderApp();
    await submitQuery("explain FAISS");
    await waitFor(() => expect(answerPanelText()).toContain(baseResponse.answer));
    expect(document.querySelector(".status-pill")?.textContent).toBe("Grounded");
  });

  it("shows 'Answered' (not 'Grounded') when the answer has no citations", async () => {
    async function* noCitationsStream() {
      yield { type: "answer" as const, text: baseResponse.answer };
      yield {
        type: "done" as const,
        session_id: baseResponse.session_id,
        citations: [] as string[],
        documents: [],
        intent: "chat",
      };
    }
    mockStreamAgent.mockReturnValue(noCitationsStream());
    await renderApp();
    await submitQuery("FAISS");
    await waitFor(() => expect(answerPanelText()).toContain(baseResponse.answer));
    expect(document.querySelector(".status-pill")?.textContent).toBe("Answered");
  });

  it("shows the chosen route chip, with a degraded marker", async () => {
    async function* routedStream() {
      yield { type: "answer" as const, text: baseResponse.answer };
      yield {
        type: "done" as const,
        session_id: baseResponse.session_id,
        citations: [] as string[],
        documents: [],
        intent: "search",
        route: "search_agent",
        route_degraded: "no_local_model",
      };
    }
    mockStreamAgent.mockReturnValue(routedStream());
    await renderApp();
    await submitQuery("FAISS");
    await waitFor(() => expect(answerPanelText()).toContain(baseResponse.answer));
    const pill = document.querySelector(".route-pill");
    expect(pill?.textContent).toContain("search_agent");
    expect(pill?.getAttribute("title")).toContain("degraded: no_local_model");
    expect(pill?.classList.contains("route-pill--degraded")).toBe(true);
  });

  it("renders no route chip when the response omits route", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("chat"));
    await renderApp();
    await submitQuery("explain FAISS");
    await waitFor(() => expect(answerPanelText()).toContain(baseResponse.answer));
    expect(document.querySelector(".route-pill")).toBeNull();
  });
});

describe("App example chips", () => {
  it("runs the agent with the chip's query in one click and applies the intent layout", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("search"));
    await renderApp();
    await userEvent.click(
      screen.getByRole("button", { name: /find docs on cross-encoder reranking/i }),
    );
    await waitFor(() => {
      expect(mockStreamAgent).toHaveBeenCalledTimes(1);
      const layout = document.querySelector(".results-layout");
      expect(layout?.classList).toContain("intent-search");
    });
    const sentRequest = mockStreamAgent.mock.calls[0][0] as { query: string };
    expect(sentRequest.query).toBe("find docs on cross-encoder reranking");
  });
});

describe("App retrieval URL handling", () => {
  it("does not send a client search_url in normal (non-dev) mode", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("search"));
    await renderApp();
    await submitQuery("find docs");
    await waitFor(() => expect(mockStreamAgent).toHaveBeenCalledTimes(1));
    const sentRequest = mockStreamAgent.mock.calls[0][0] as {
      search_url?: string;
      source_provider?: string;
    };
    expect(sentRequest.search_url).toBeUndefined();
    expect(sentRequest.source_provider).toBeUndefined();
  });
});

describe("App tool approvals", () => {
  const approval = {
    id: "approval-1",
    tool_name: "send_email",
    arguments: { recipient: "ops@example.com" },
    expires_at: "2099-01-01T00:00:00.000Z",
  };

  it.each(["approve", "deny"] as const)(
    "submits an %s decision without restarting the stream",
    async (decision) => {
      let resumeStream!: () => void;
      const decisionSubmitted = new Promise<void>((resolve) => {
        resumeStream = resolve;
      });
      async function* approvalStream() {
        yield { type: "approval_required" as const, approval };
        await decisionSubmitted;
        yield { type: "answer" as const, text: baseResponse.answer };
        yield {
          type: "done" as const,
          session_id: baseResponse.session_id,
          citations: baseResponse.citations,
          documents: baseResponse.documents,
          intent: "tool" as const,
        };
      }
      mockStreamAgent.mockReturnValue(approvalStream());
      mockSubmitToolApproval.mockImplementation(async () => {
        resumeStream();
      });

      await renderApp();
      await submitQuery("send an email");
      await userEvent.click(
        await screen.findByRole("button", {
          name: decision === "approve" ? /approve/i : /deny/i,
        }),
      );

      await waitFor(() => expect(answerPanelText()).toContain(baseResponse.answer));
      expect(mockSubmitToolApproval).toHaveBeenCalledTimes(1);
      expect(mockSubmitToolApproval).toHaveBeenCalledWith(
        approval.id,
        decision,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(mockStreamAgent).toHaveBeenCalledTimes(1);
      expect(screen.queryByLabelText(/approval required for send_email/i)).not.toBeInTheDocument();
    },
  );

  it("keeps the approval available and shows an error when submission fails", async () => {
    async function* approvalStream() {
      yield { type: "approval_required" as const, approval };
      await new Promise(() => undefined);
    }
    mockStreamAgent.mockReturnValue(approvalStream());
    mockSubmitToolApproval.mockRejectedValue(new Error("Approval service unavailable"));

    await renderApp();
    await submitQuery("send an email");
    await userEvent.click(await screen.findByRole("button", { name: /approve/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Approval service unavailable");
    expect(screen.getByLabelText(/approval required for send_email/i)).toBeInTheDocument();
    expect(mockStreamAgent).toHaveBeenCalledTimes(1);
  });

  it("does not let an aborted older search clear a newer search's approval", async () => {
    let rejectOlder!: (reason: unknown) => void;
    let olderSettled = false;
    const olderFailure = new Promise<never>((_, reject) => {
      rejectOlder = reject;
    });
    async function* olderStream() {
      try {
        await olderFailure;
        yield { type: "answer" as const, text: "unreachable" };
      } finally {
        olderSettled = true;
      }
    }
    async function* newerStream() {
      yield { type: "approval_required" as const, approval };
      await new Promise(() => undefined);
    }
    mockStreamAgent.mockReturnValueOnce(olderStream()).mockReturnValueOnce(newerStream());

    await renderApp();
    await submitQuery("first search");
    const textarea = screen.getByRole("textbox", { name: /question/i });
    await userEvent.clear(textarea);
    await userEvent.type(textarea, "second search{Control>}{Enter}{/Control}");
    expect(await screen.findByLabelText(/approval required for send_email/i)).toBeInTheDocument();

    rejectOlder(new DOMException("Aborted", "AbortError"));

    await waitFor(() => expect(olderSettled).toBe(true));
    expect(mockStreamAgent).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText(/approval required for send_email/i)).toBeInTheDocument();
  });

  it("clears approvals immediately when starting a new session", async () => {
    const pendingSession = new Promise<ChatSessionView>(() => undefined);
    mockCreateSession
      .mockResolvedValueOnce({ id: "s1", messages: [], title: null, user_id: null })
      .mockReturnValueOnce(pendingSession);
    async function* approvalStream() {
      yield { type: "approval_required" as const, approval };
      await new Promise(() => undefined);
    }
    mockStreamAgent.mockReturnValue(approvalStream());

    await renderApp();
    await submitQuery("send an email");
    expect(await screen.findByLabelText(/approval required for send_email/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /new/i }));

    expect(screen.queryByLabelText(/approval required for send_email/i)).not.toBeInTheDocument();
  });

  it("upserts repeated approval IDs", async () => {
    async function* approvalsStream() {
      yield { type: "approval_required" as const, approval };
      yield {
        type: "approval_required" as const,
        approval: { ...approval, tool_name: "send_updated_email" },
      };
      await new Promise(() => undefined);
    }
    mockStreamAgent.mockReturnValue(approvalsStream());

    await renderApp();
    await submitQuery("send an email");

    expect(
      await screen.findByLabelText(/approval required for send_updated_email/i),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^approval required for send_email$/i)).not.toBeInTheDocument();
  });

  it("renders concurrent approvals independently", async () => {
    async function* approvalsStream() {
      yield { type: "approval_required" as const, approval };
      yield {
        type: "approval_required" as const,
        approval: { ...approval, id: "approval-2", tool_name: "delete_file" },
      };
      await new Promise(() => undefined);
    }
    mockStreamAgent.mockReturnValue(approvalsStream());

    await renderApp();
    await submitQuery("run tools");

    expect(await screen.findByLabelText(/approval required for send_email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/approval required for delete_file/i)).toBeInTheDocument();
  });

  it.each(["done", "error"] as const)("clears approvals on stream %s", async (ending) => {
    let finish!: () => void;
    const readyToFinish = new Promise<void>((resolve) => {
      finish = resolve;
    });
    async function* approvalStream() {
      yield { type: "approval_required" as const, approval };
      await readyToFinish;
      if (ending === "error") {
        yield { type: "error" as const, detail: "stream failed" };
      } else {
        yield {
          type: "done" as const,
          session_id: baseResponse.session_id,
          citations: [],
          documents: [],
        };
      }
    }
    mockStreamAgent.mockReturnValue(approvalStream());

    await renderApp();
    await submitQuery("run a tool");
    expect(await screen.findByLabelText(/approval required for send_email/i)).toBeInTheDocument();
    finish();

    await waitFor(() => {
      expect(screen.queryByLabelText(/approval required for send_email/i)).not.toBeInTheDocument();
    });
  });
});

describe("App admin page", () => {
  it("keeps admin panels off the workspaces and shows them on /admin", async () => {
    vi.mocked(api.getAdminSummary).mockResolvedValueOnce({
      health_label: "OK",
      health_score: 1,
      metrics: [],
      sections: [],
    });
    await renderApp();
    expect(document.querySelector(".results-layout")).toBeInTheDocument();
    expect(screen.queryByLabelText(/admin and observability/i)).not.toBeInTheDocument();
    expect(api.getAdminSummary).not.toHaveBeenCalled();
    act(() => {
      window.history.pushState({}, "", "/admin");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(await screen.findByLabelText(/admin and observability/i)).toBeInTheDocument();
    expect(window.location.pathname).toBe("/admin");
  });
});

/** The lazy Apps page imports every gallery PNG, which takes over a second in jsdom. */
const APPS_PAGE_LOAD = { timeout: 3000 };

/** Opens an app the way a user does: Apps in the sidebar, then its card. */
async function openApp(name: RegExp) {
  const nav = screen.getByRole("navigation", { name: /surfaces/i });
  await userEvent.click(within(nav).getByRole("link", { name: "Apps" }));
  const list = await screen.findByRole("region", { name: "Apps" }, APPS_PAGE_LOAD);
  await userEvent.click(within(list).getByRole("link", { name }));
}

describe("page navigation", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/space/apps/assist");
  });

  it("opens Assistant directly, with the sidebar, at /", async () => {
    window.history.replaceState({}, "", "/");
    await renderApp();
    expect(await screen.findByRole("textbox", { name: "Question" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/space/apps/assist");
    expect(screen.queryByRole("region", { name: "Apps" })).not.toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Common navigation" })).toBeInTheDocument();
  });

  it.each(["/home", "/unknown", "/chat"])("shows Not found at %s", async (url) => {
    window.history.replaceState({}, "", url);
    const router = createAppRouter();
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to apps" })).toHaveAttribute("href", "/space/apps");
    expect(
      screen.queryByRole("complementary", { name: "Common navigation" }),
    ).not.toBeInTheDocument();
    // Public: the guard never asked who is signed in.
    expect(api.getCurrentUser).not.toHaveBeenCalled();
    router.dispose();
  });

  it("shows Not found for an unknown app id", async () => {
    window.history.replaceState({}, "", "/space/apps/nope");
    const router = createAppRouter();
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    router.dispose();
  });

  it.each([
    ["/space/apps/assist", "Assistant"],
    ["/space/apps/search", "Search"],
    ["/space/apps/chat/", "Chat"],
    ["/space/apps/tools", "Tools"],
    ["/account", "Account"],
    ["/space/sources", "Search sources"],
    ["/space/tools", "Tools"],
    ["/space/datasets", "Datasets"],
    ["/space/datasets/demo", "demo"],
  ])("shows the route's heading at %s", async (url, title) => {
    window.history.replaceState({}, "", url);
    await renderApp();
    expect(await screen.findByRole("heading", { level: 2, name: title })).toBeInTheDocument();
  });

  it("shares the same sidebar and panel state across DefaultLayout pages", async () => {
    await renderApp();
    const sidebar = screen.getByRole("complementary", { name: "Common navigation" });
    const history = within(sidebar).getByRole("button", { name: /history/i });
    await userEvent.click(history);
    await userEvent.click(within(sidebar).getByRole("button", { name: "Account menu" }));
    await userEvent.click(within(sidebar).getByRole("link", { name: "Account" }));
    expect(await screen.findByLabelText("Account details")).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Common navigation" })).toBe(sidebar);
    expect(within(sidebar).getByRole("button", { name: /history/i })).toBe(history);
    expect(history).toHaveClass("active");
    expect(history).toHaveAttribute("aria-pressed", "true");
  });

  it.each([
    ["/space/apps/assist", /question/i],
    ["/space/apps/search", /search query/i],
    ["/space/apps/chat", /chat message/i],
    ["/space/apps/tools", /tool agent message/i],
  ])("opens %s inside the shared sidebar layout", async (surface, label) => {
    window.history.replaceState({}, "", surface as string);
    await renderApp();
    expect(screen.getByRole("textbox", { name: label })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Saved sessions" })).not.toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Common navigation" })).toBeInTheDocument();
  });

  it("links directly to Assistant and keeps the Apps directory optional", async () => {
    await renderApp();
    const nav = screen.getByRole("navigation", { name: /surfaces/i });
    const apps = within(nav).getByRole("link", { name: "Apps" });
    expect(apps).toHaveAttribute("href", "/space/apps");
    expect(apps).not.toHaveAttribute("aria-current");
    const assistant = within(nav).getByRole("link", { name: "Assistant" });
    expect(assistant).toHaveAttribute("href", "/space/apps/assist");
    expect(assistant).toHaveAttribute("aria-current", "page");
    await userEvent.click(apps);
    const list = await screen.findByRole("region", { name: "Apps" }, APPS_PAGE_LOAD);
    expect(within(list).getByRole("link", { name: /chat/i })).toHaveAttribute(
      "href",
      "/space/apps/chat",
    );
    expect(apps).toHaveAttribute("aria-current", "page");
    expect(assistant).not.toHaveAttribute("aria-current");
    expect(within(nav).getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin");
    expect(within(nav).queryByRole("link", { name: /^chat$/i })).not.toBeInTheDocument();
  });

  it("links admins to the tool registry page as 'Manage tools'", async () => {
    // Named apart from the Tools app, which is the tool-agent surface.
    await renderApp();
    const nav = screen.getByRole("navigation", { name: /surfaces/i });
    expect(within(nav).getByRole("link", { name: "Manage tools" })).toHaveAttribute(
      "href",
      "/space/tools",
    );
    expect(within(nav).queryByRole("link", { name: /^tools$/i })).not.toBeInTheDocument();
  });

  it("links admins to the datasets page", async () => {
    await renderApp();
    const nav = screen.getByRole("navigation", { name: /surfaces/i });
    expect(within(nav).getByRole("link", { name: "Datasets" })).toHaveAttribute(
      "href",
      "/space/datasets",
    );
  });

  it("swaps the page and the URL when a link is clicked", async () => {
    await renderApp();
    await openApp(/^chat/i);
    expect(window.location.pathname).toBe("/space/apps/chat");
    expect(screen.queryByRole("textbox", { name: /question/i })).not.toBeInTheDocument();
  });

  it("mounts the requested page on a deep link without passing through assist", async () => {
    window.history.replaceState({}, "", "/space/apps/search");
    await renderApp();
    expect(screen.getByRole("textbox", { name: /search query/i })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /question/i })).not.toBeInTheDocument();
  });

  it("goes back to the previous page on popstate", async () => {
    await renderApp();
    await openApp(/^tools/i);
    expect(window.location.pathname).toBe("/space/apps/tools");
    act(() => {
      window.history.replaceState({}, "", "/space/apps/assist");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    // The guard runs on every navigation, so the page swaps once it resolves.
    expect(await screen.findByRole("textbox", { name: /question/i })).toBeInTheDocument();
  });
});

describe("App search domain", () => {
  it("sends the selected domain in the agent request", async () => {
    (api.fetchSearchDomains as ReturnType<typeof vi.fn>).mockResolvedValue({
      domains: [
        { name: "web", description: "General information, websites, explanations, references" },
        { name: "financial", description: "Market data, filings, earnings, financial statements" },
      ],
    });
    mockStreamAgent.mockReturnValue(fakeStream("search"));
    await renderApp();
    await userEvent.click(screen.getByRole("button", { name: /sources:/i }));
    await userEvent.click(await screen.findByRole("checkbox", { name: "financial" }));
    await submitQuery("etf fees");
    await waitFor(() => expect(mockStreamAgent).toHaveBeenCalled());
    expect(mockStreamAgent.mock.calls[0][0]).toMatchObject({
      query: "etf fees",
      domain: "financial",
    });
  });

  it("defaults to web when the user picks nothing", async () => {
    mockStreamAgent.mockReturnValue(fakeStream("search"));
    await renderApp();
    await submitQuery("etf fees");
    await waitFor(() => expect(mockStreamAgent).toHaveBeenCalled());
    expect(mockStreamAgent.mock.calls[0][0]).toMatchObject({ domain: "web" });
  });
});

it("renders DefaultLayout and its child page from a data router", () => {
  const router = createMemoryRouter(
    [
      {
        element: <DefaultLayout />,
        children: [{ path: "/space/apps/search", element: <h3>Routed child</h3> }],
      },
    ],
    { initialEntries: ["/space/apps/search"] },
  );
  renderWithStore(<RouterProvider router={router} />);
  expect(screen.getByRole("heading", { name: "Routed child" })).toBeInTheDocument();
  expect(screen.getByRole("navigation", { name: "Surfaces" })).toBeInTheDocument();
  router.dispose();
});
