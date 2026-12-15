# Frontend development

[← Back to README](../README.md)

This guide covers the React/Vite development workflow and local administration and observability surfaces.

## Development workflow

This repository contains the React 19.1 + Vite + TypeScript + SCSS single-page app for [Agentic Search](https://github.com/lingduoduo/Agentic-Search-GRPO). It runs against the FastAPI backend at port 7860 and, in development, Vite proxies the backend routes it calls — `/api/*`, `/health`, `/auth/*`, `/me`, `/admin/*`, `/analytics/*`, `/chat/*`, `/search/*`, `/tool/*` — through to port 7860. Set `BACKEND_URL` to point the proxy elsewhere (default `http://127.0.0.1:7860`). Setting `VITE_API_BASE_URL` to a backend origin skips the proxy instead: `src/utils/request.ts` prepends it to every path and sends the session cookie cross-origin, which the backend allows only for origins in `AGENTIC_SEARCH_CORS_ORIGINS`. A prefix missing from that list is the usual cause of a panel or page that fails only in dev: the request hits the Vite dev server and 404s instead of reaching FastAPI. The `/chat`, `/search` and `/tools` proxies use a bypass function so a page navigation (`Accept: text/html`) is served the SPA instead of being forwarded to FastAPI — without it, a refresh on those pages 404s in dev only. The proxy matcher matches complete path segments so `/tool` and `/tools` remain distinct.

### Pages

`src/routes/router.tsx` has two pathless layout groups. Signed-in pages sit
under `DefaultLayout` from `src/views/layouts/`, which renders
`AppSidebar` on the left and the page heading above an `Outlet`; navigation and
the global History control persists across pages. The signed-in
pages are the apps list, `/space/apps` (`ListView`), one app at
`/space/apps/:app_id` (`DetailView`: `assist`, `search`, `chat` or `tools`; an
unknown id shows the not-found page), the search-source catalog at
`/space/sources` (`SourcesView`), the admin tool registry at `/space/tools`
(`ToolsView`), the admin corpus list at `/space/datasets` (`ListView`) and one corpus's
documents at `/space/datasets/:name` (`DatasetDetailView`),
`/account` and `/admin`. Signing in lands
on Assistant at `/space/apps/assist`, and `/` redirects there while preserving query parameters. Explicit page links still return to the requested page after sign-in. Public pages, marked
`handle: { public: true }`, sit under `BlankLayout`, with no sidebar: the sign-in
page and `NotFoundView` for unknown URLs. Route ids double as route names, and
`routePath(name, params)` in `src/config/routes.ts` builds URLs from them. Each
page's code is loaded lazily, the first time it opens, except `NotFoundView`,
which `ErrorView` already bundles for loader 404s.

Below its app cards, the apps list shows an **Artworks** gallery: a dark navy
panel of image tiles, each with the title over the image and the artist
beneath, under a count of works and artists. `src/config/artworks.ts` picks up
every `src/assets/images/*.webp` at build time and reads the title and artist from the
filename, `Title-Artist.webp`, split on the first hyphen so hyphenated artist
names stay whole. To add a work, drop in a file named that way; keep the
artist's spelling identical across files so the artist count stays right, and
convert it to a 600px-wide WebP (for example
`cwebp -q 80 -resize 600 0 "Title-Artist.png" -o "Title-Artist.webp"`).
The sidebar uses a white inner panel in a gray rail and one entry per page (Workspace: Assistant, Apps, Sources; permission-gated Administration: Admin plus the panel toggles) declared in one table in `AppSidebar`. Assistant is available directly; the optional Apps page opens the other apps. Sidebar page links match exactly, so the directory is not also highlighted inside Assistant. The active entry's icon is drawn filled. The footer card shows the current profile name, email and avatar (or initial); clicking it opens a menu with Account and Sign out (closed by Escape or a click outside). On small screens it becomes wrapping top navigation. Account-verification errors include a Retry button that revalidates the existing route guard; no second account fetch is started by the layout.

`src/main.tsx` mounts `src/App.tsx`, which creates one router with
`createAppRouter()` and renders `RouterProvider`. `src/config/routes.ts` holds
allowed paths.
Assistant and Search bind the submitted keyword to `?search_word=`. On the Tools
page, this parameter binds the Tool registry discovery input, independently of
the agent message. Discover or Enter commits it; an empty submission clears it
without requesting discovery. The debug-console registry keeps its own local
input so it does not overwrite the page keyword. Loading a
link prefills the input without making a search request. Submission trims the
keyword and preserves other query parameters and the hash. Back/Forward restores
the keyword; editing a draft does not add history entries. Each page owns the
rest of its state, so navigating away discards unsaved work.

`ROUTE_PATHS` in `src/config/routes.ts` is mirrored in three other places, and all four
must be changed together to add a page: the proxy bypass in
`vite.config.js` and the SPA-navigation location in `nginx/default.conf.template`
(both only for prefixes the backend also serves), and the `spa_page` handler in
the backend's `src/internal/servers/web/app.py`.

```bash
yarn install && yarn dev     # dev server at http://127.0.0.1:5173
yarn build                   # production bundle → dist/ (served by the nginx image)
yarn typecheck               # TypeScript check
yarn test:unit               # Vitest unit tests
```

> **Open the Vite dev server at `http://127.0.0.1:5173`, not `:7860`.** Port 7860
> is the backend: it serves a minimal inline fallback page, or a bundle you pointed
> it at with `AGENTIC_SEARCH_FRONTEND_DIST` (stale until you rebuild). `:5173` is
> the live source with hot-reload.

## Signing in

Every page except the public ones (the sign-in page, `/auth/login`, and the
not-found page) checks the session before it mounts. The root route's loader
(`guard` in `src/views/auth/session.ts`) is the one guard and runs before every
navigation, like Vue Router's `beforeEach`. For a route marked public it only
sends a signed-in visitor past the sign-in page; otherwise it returns at once when the account is already cached
(Redux Toolkit: the `account` slice in `src/store/account.ts`), and otherwise loads `GET /me` and `GET /me/permissions`
once per page load. A `401` (or a `404` for a cookie whose user no longer exists)
redirects to `/auth/login?redirect=<original path>`; `/` first redirects to
`/space/apps/assist`, so it becomes `?redirect=/space/apps/assist`. Any other failure, such as the backend being down, still opens
the page and the layout shows the error.

The sign-in page posts its form to `POST /auth/login`, the same path: the dev proxy
and nginx serve the page only for an HTML navigation of exactly `/auth/login`. The
backend sets the HttpOnly `fastapiusersauth` cookie; the app never stores a token,
so the cached account, not a token, is what says "signed in". After sign-in,
`safeRedirectPath` returns the user to `redirect` only when it is one of the app's
own signed-in pages (`isRoute` in `src/config/routes.ts`); anything else, including
another origin, the sign-in page or an unknown app id, goes to `/space/apps/assist`. **Sign out** (sidebar and `/account`) calls
`POST /auth/logout`, which clears the cookie even for an expired session. A shared fetcher disables sign-out controls during the request and displays failures inline for retry. The local account is cleared after server sign-out succeeds, since JavaScript cannot clear the HttpOnly cookie.

Every backend call in the domain modules under `src/services/` goes through `src/utils/request.ts`
(`get` / `post` / `del`, and `stream` for SSE), which fires
`SESSION_CLEARED_EVENT` on a `401`. That drops the cached account, and the
signed-in layout (`DefaultLayout`) sends the user to `/auth/login?redirect=<current page>` —
except while the guard itself is confirming the session, since it redirects on
its own then.

Permissions come from `/me/permissions`, not the role text: every user has
`basic_access` (the four workspaces and `/account`); admins and configured super
users also have `full_admin_panel_access`, which shows the **Admin** link,
**Manage tools**, **Datasets** and **History**, and allows `/admin`,
`/space/tools` and `/space/datasets`. Their
loaders check the permission before the page fetches any admin data and sends other users to
`/space/apps/assist`. The backend's `make_require_admin` guards remain the real boundary.

The app has no registration form. For local dev, create a user by opening (the
sign-in page links to it in development builds only):

```
http://127.0.0.1:5173/dev-login.html
```

and clicking **Log in**. It registers `dev@localhost` / `devpass` (idempotent), logs
in, and confirms via `/me`, so the cookie is set on the dev server's origin. The
first registered user is an admin. `yarn dev --mode mock` starts signed in as an
admin; **Sign out** lasts until you sign in again on the login page, with any
email and password. Restart the dev server to reset it.

Two caveats:

- `AGENTIC_SEARCH_WEB_DB_PATH` defaults to `:memory:`, so the user disappears when
  the backend restarts — the app returns to `/auth/login`; click **Log in** on
  `dev-login.html` again, or start the backend with a file
  DB (`AGENTIC_SEARCH_WEB_DB_PATH=data/web.db`) to make it stick.
- `dev-login.html` is served by the Vite dev server only. It is not a build input,
  so `yarn build` does not emit it into `dist/`, and the nginx image never serves it. Keep it that way: the first
  registered user becomes an **admin**, so a self-registering page must never be
  reachable from a real deployment.

## Admin dashboard

Debug panels also require an authenticated admin when enabled. Their request
traces and retrieval diagnostics use the same admin guard as the dashboard;
the debug enablement flag alone does not grant access.

Admins get the `/admin` page — **Admin overview** and **Analytics** — the
**Manage tools** link to `/space/tools`, and a **History** sidebar button that
toggles its panel above the current page. The link is labelled _Manage tools_,
not _Tools_, because the **Tools** app is the tool-agent page. They call the
`/admin/*` and `/analytics/*` routers, which are **admin-authenticated**. The
exact path `/admin` is the SPA page; `/admin/*` stays backend-only in the Vite
proxy and nginx. Two things make them work locally:

1. **Proxy** — the Vite dev server already forwards `/admin` and `/analytics` to
   the backend (above), so requests reach FastAPI on `:7860`.
2. **Auth** — the panels are gated by `make_require_admin`. For local dev, set
   `AGENTIC_SEARCH_DEV_ADMIN=1` (default off) so every admin endpoint accepts the
   request as a dev admin — **no token or cookie needed**:

```bash
AGENTIC_SEARCH_DEV_ADMIN=1 PYTHONPATH=src:. \
  uvicorn src.internal.servers.web.app:app --host 127.0.0.1 --port 7860
```

The startup log prints `ADMIN AUTH BYPASSED …` when it's active. **Dev only —
never set this in production.** Without the flag the endpoints return `401` and
you'd need an admin JWT in the `fastapiusersauth` cookie instead. The bypass does
not change `/me/permissions`, so the app still needs a signed-in admin account to
show the admin controls.

Empty admin views — e.g. **Manage tools** with no registered
tools — are expected when nothing is configured locally, not an error.

## Dev console

A gated, dev-only console for inspecting the backend servers from the web UI. **Off by default** — enable both flags (never in production):

```bash
  # backend: mount /api/debug/* on the web app
AGENTIC_SEARCH_DEBUG_PANELS=1 PYTHONPATH=src:. \
  uvicorn src.internal.servers.web.app:app --host 127.0.0.1 --port 7860
  # frontend: reveal the "Console" toggle in the top bar
VITE_DEBUG_PANELS=1 yarn dev
```

Click **Console** in the top bar to open it. **Retrieval Lab** runs a query against each per-mode endpoint (`sparse` / `dense` / `hybrid` / `graph`) via the `POST /api/debug/retrieval/{mode}` proxy and shows results side by side, surfacing **503** (dense not configured → hybrid collapses to sparse) and **404** (endpoint not mounted, e.g. against `demo.py`) explicitly instead of as a generic error. The console also hosts the Request Inspector, Request Trace, Server Health, Query Transform Inspector, Evaluation Results and Tool Catalog panels. **Route Latency** (`LatencyPanel.tsx`, from `GET /api/debug/latency`) lists calls, errors and p50/p95/max ms per route, slowest p95 first, plus a retrieval-vs-generation stage table (auxiliary LLM calls listed apart). **Evaluation Results** groups each file's numbers into retrieval / generation / reward / latency / other.

## UI features

**Streaming answers** (`AnswerPanel.tsx` → `ProgressLog`) — every query streams over SSE; `streamAgent` (`src/services/agent.ts`, re-exported by `api.ts`) drives the UI from the `progress` / `claim` / `trace` / `approval_required` / `escalation_required` / `answer` / `done` events (full schema in the [SSE event table](https://github.com/lingduoduo/Agentic-Search-GRPO/blob/main/docs/architecture.md#intent-routing)). While the agent runs, a live **Agent reasoning** log renders one row per turn (`⟳ Turn N · writing answer…` active, `✓ Turn N · <tool> · N docs` completed) and answer tokens stream in as markdown; on `done` the log collapses to a one-line summary (`✓ 3 turns`) with a **show reasoning ▸** toggle that re-expands the full trace. Backend side, each turn fires the `on_turn` callback (`OnTurnCallback`) → a `progress` event on the `AgentRunDriver` queue (`src/internal/servers/web/run_driver.py`), which also carries `claim` / `trace` events and closes the run with the `answer` / `done` pair. The **New** button (`handleNewSession`, on the Assistant page) aborts any in-flight request and clears answer / citations / documents / messages / intent and any pending approval or escalation cards; the backend cancels the run when the stream's client disconnects.

**On the Assistant page the answer arrives claim by claim, not token by token**
(`AssistView.tsx`). The grounded path's answer _is_ the join of the claims it has
verified, so `streamAgent` accumulates each `claim` event onto the running answer
separated by a space and renders it immediately. The terminal `answer` event then
**overwrites** that accumulation rather than appending to it — it is the
authoritative text, which is what makes a dropped `claim` event cosmetic instead of
lossy. `trace` events feed the Dev Console control-flow panel and
`approval_required` events populate the pending-approval list.
`escalation_required` events (a side-effecting tool call failed) render a
`ToolEscalationCard` — on the Assistant and Tools pages — with **Retry** /
**Skip** / **Cancel**, posted to `POST /api/agent/escalations/{id}` via
`submitToolEscalation`; the card counts down to the escalation's expiry.

**Degraded answers on the Chat and Tools pages** (`Transcript.tsx`) — when the
model is unavailable, `/chat` and `/tool` answer anyway and mark the `done`
event with `degraded: "model_unavailable"`. `ChatView` and `ToolAgentView` copy
it onto the assistant turn, and the transcript shows
`⚠ Model unavailable — degraded answer` under it (the reason in its `title`).

**Transcript speakers** (`Transcript.tsx`) — each turn carries a name label
("You" / "Assistant") and an avatar that tells the speakers apart by shape and
color: the user's is an accent-blue circle on the right, the assistant's a teal
rounded square with a bot icon on the left. Bubbles match (accent blue with
white text vs. soft gray), with the corner nearest the avatar kept tight. An
assistant turn still waiting for content shows three animated dots. Avatars are
`aria-hidden`; the name label speaks for the turn. The Assistant page's
Session history (`SessionTimeline`) reuses the same turn layout and `TurnAvatar`.

**Markdown rendering** — Answers render via `react-markdown`: headings, bold/italic, inline code, code blocks, and ordered/unordered lists. Citation markers (`[D1]`, `[D2]`, …) become anchor links that scroll the page to the matching source card.

**Chat history** — Session timeline renders as a chat bubble layout: user messages right-aligned, assistant messages left-aligned. System messages are filtered out. Keys are stable against message prepend/removal.

**Source cards** (`SourceGrid.tsx`) — `SourceGrid` is a thin mapper over a controlled `SourceCard` (memoised, per-document, owning its own `expanded` / `copied` state). Each card renders one `SourceDocumentView` (`{ id, citation, title, content, url, score, metadata }`) and:

- collapses content to 3 lines by default (`source-content--clamped`); **show more ▾** / **show less ▴** toggles per card.
- a **⎘ copy** button copies the full content and flips to "copied ✓" for 1.5 s.
- carries `id="source-{citation}"` so `[D1]`-style anchor links from the answer scroll to it.
- color-codes the relevance score via `scoreColor()` (green ≥ 0.7, amber ≥ 0.4, orange > 0, grey for 0).
- shows a category chip line ("a · b", or a single "a") listing the search-source categories that found the page whenever `metadata.categories` is a non-empty list (the key is set only by multi-category searches).
- tags the source provider with a colored pill via `SOURCE_COLORS` (Browser Retrieval, SerpAPI, Local Retrieval, All Active Sources; grey fallback).

Source cards are frontend-only (no dedicated backend endpoint): they are populated from the `documents` array of the `POST /api/agent` response (see the [Web backend API](https://github.com/lingduoduo/Agentic-Search-GRPO/blob/main/docs/api-reference.md#web-backend-api)); the retrieval server returns the same fields as `results[]` from `POST /search`. Inspect that backing data with:

```bash
curl -s -X POST http://localhost:7860/api/agent \
  -H "Content-Type: application/json" \
  -d '{"query": "What is FAISS?", "top_k": 3}' \
  | python -c "import sys, json; [print(d['citation'], round(d['score'],2), d['title']) for d in json.load(sys.stdin)['documents']]"
  # → [D1] 0.81 FAISS: A Library for Efficient Similarity Search ...
```

**Tool Call Trace Panel** — When the agent runs in `tool` mode, a panel below the answer shows every tool call: name, status (✓ / ✗), arguments as JSON, result summary (first 200 chars or "N items" for lists), and latency in ms. Failed calls render with a red border and the error message.

**Intent-adaptive layout** — `AssistView.tsx` reads `response.intent` (set from the `done` SSE event via `setIntent`) and applies `intent-${intent}` to the `.results-layout` container; when `intent` is undefined no class is added and the layout falls back to the default single-column stack. The behaviour is **CSS-only** — `styles.scss` rules consume the class to reflow the existing panels (no extra components), keyed off stable hooks `.answer-column`, `.sources-panel`, `.session-panel`, and `.tool-trace-panel`:

| Intent           | `.results-layout` class | Layout                                                                                        |
| ---------------- | ----------------------- | --------------------------------------------------------------------------------------------- |
| `search`         | `intent-search`         | Single column; `.sources-panel` gets a highlighted border; `.session-panel` dimmed            |
| `chat`           | `intent-chat`           | `.answer-column` + `.session-panel` side-by-side (≥720 px); `.sources-panel` full-width below |
| `tool`           | `intent-tool`           | `.tool-trace-panel` full-width hero; `.sources-panel` and `.session-panel` side-by-side below |
| narrow (≤720 px) | —                       | All intents fall back to a single-column grid stack                                           |

The intent itself comes from the backend's routing decision — see the `response.intent` contract under the [Web backend API](https://github.com/lingduoduo/Agentic-Search-GRPO/blob/main/docs/api-reference.md#web-backend-api). No new endpoints back this feature; the layout is a pure function of that one field.

`intent` describes what surfaced, while the `done` payload and request inspector expose why and how it ran. Auto requests may include `route`, `route_degraded`, `search_mode`, and `external_provider` metadata. For example, a bare `GRPO` query can display search results from SerpAPI or browser retrieval after the internal sufficiency gate fails; if no provider returns evidence, the sources panel remains empty and the answer reports no results. See [API request routing](https://github.com/lingduoduo/Agentic-Search-GRPO/blob/main/docs/request-routing.md).

**Intent badge** (`AnswerPanel.tsx`) — a pill under the answer summarising what ran, derived from `response.intent` + counts: `Searched · 5 sources`, `Answered · 3 citations`, or `Used tools`. Hidden when the answer is empty or the intent is undefined.

**Example-query chips** (`SearchComposer.tsx`) — three chips under the search box, one per routing intent, that populate and run a representative query in a single click so the intent router can be exercised without knowing what triggers each path: 🔍 `find the onboarding checklist` (search), 💬 `explain how FAISS indexing works` (chat), 🛠 `summarize the latest sales figures and chart them` (tool). The chips are hidden while a request is in flight.

**Components** (`src/components/`) — each panel is a focused, independently tested unit:

| Component            | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `SearchComposer`     | Single input box (no mode selector), per-intent example-query chips, a compact **Sources** dropdown (default **All sources**, meaning no category restriction) with searchable checkboxes grouped by family under icon headers, with family tabs to narrow the list and the chosen categories shown as removable chips beside the trigger (families, icons and colors are frontend-only in `src/config/sourceCategories.ts`, shaped like the tool store's `ToolCategory`; a domain missing from that table lands in Other) (options from `GET /api/search-domains`, default `web`; up to three categories, sent as `domains` when several are chosen; choosing a category replaces `web`, and `web` resets the selection even at the limit; tooltip shows each category's topics and typical sources, a single category is sent as the agent request's `domain`: a query hint for web search providers, not a result filter; an **Auto** checkbox first in the group clears the other choices, is cleared by ticking a category, and sends `domains: ["auto"]`; after the response the page shows "Auto picked:" with a chip per chosen category, or "Auto unavailable: searched web", and the selection stays on Auto — see [automatic category selection](https://github.com/lingduoduo/Agentic-Search-GRPO/blob/main/docs/search-engine.md#automatic-category-selection)), source-provider / retrieval-URL / top-K controls, Cmd+Enter submit |
| `AnswerPanel`        | Streamed markdown answer + intent badge + `[D1]` citation anchor links                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `SourceGrid`         | Expand/collapse source cards with copy-to-clipboard and citation `id` anchors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `SessionTimeline`    | Chat-bubble history (user right, assistant left; system filtered)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ToolCallTracePanel` | Per-tool-call trace (name, ✓/✗ status, JSON args, result summary, latency) for `tool` intent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `AdminOverview`      | Single-call health snapshot — connectors, indexing, users, auth, models, tools, analytics with a composite health score                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `AnalyticsDashboard` | Usage breakdowns by LLM, persona, and flow (`getAnalyticsBy*`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `QueryHistoryPanel`  | Per-user query history with CSV export (`getQueryHistory`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

API client functions live in domain services: `agent.ts` owns agent runs and SSE; `chat.ts` owns direct chat and message feedback; `history.ts` owns session lifecycle, history, audit and session feedback; `search.ts` owns direct search and source discovery; `debug.ts` owns diagnostics. Admin, auth and tools requests live in their matching service modules. `src/services/api.ts` re-exports all public functions for existing callers. Request/response data types remain in `src/models/`; shared transport and chat/tool streaming logic live in `src/utils/request.ts` and `src/utils/modelStream.ts`. Services take `RequestOptions` from `utils/request.ts` for optional cancellation (`fetchSearchDomains` keeps its `AbortSignal` argument), and a cancelled request keeps the caller's reason rather than being reported as an HTTP failure. Tool management uses the backend's `/admin/tools` router and the dev console uses `/api/debug/tools`; a tool's `provider_id` is the OpenAPI provider's id, the MCP server's configured name, or null for built-ins, and only OpenAPI providers can be deleted.

**Feedback loop (UI → fine-tuning)** — the thumbs bar under the answer (`AnswerPanel`) posts session thumbs to `POST /api/feedback` via `submitSessionFeedback(sessionId, signal, target)`: a thumbs-up goes as `overall`, a thumbs-down first asks whether the _Sources_ (`retrieval`), the _Answer_ (`generation`) or _Both_ (`overall`) were at fault. `submitFeedback(chatMessageId, isPositive, feedbackText?)` posts per-message like/dislike to `POST /chat/create-chat-message-feedback` (exported; no component calls it today); `QueryHistoryPanel` can filter sessions by `feedback_type` (`like` / `dislike`). These ratings are exactly what `load_feedback_examples` reads back into [feedback-driven GRPO](https://github.com/lingduoduo/Agentic-Search-GRPO/blob/main/docs/training-and-evaluation.md#fine-tune-from-user-feedback) — the human-feedback signal that fine-tunes the policy.

## Tests

```bash
yarn typecheck               # TypeScript check
yarn build                   # production bundle → dist/ (served by the nginx image)
yarn test:unit               # Vitest unit tests (vitest run)
yarn test                    # typecheck, then the unit tests
```

Frontend tests live under `src/__tests__/`, `src/views/auth/__tests__/`, `src/views/space/apps/__tests__/`, `src/components/__tests__/`,
`src/components/debug/__tests__/`,
`src/services/__tests__/`, `src/routes/__tests__/`, and `src/utils/__tests__/`. A few of the
component tests:

| Test file                     | What is tested                                                                       |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| `App.test.tsx`                | SSE streaming flow, intent class applied per response, reset on new session          |
| `AnswerPanel.test.tsx`        | Markdown rendering, `[D1]` citation link generation, `ReactNode[]` children handling |
| `SessionTimeline.test.tsx`    | Chat bubble layout, system message filtering, stable React keys                      |
| `SourceGrid.test.tsx`         | Card expand/collapse, copy button 1.5 s feedback, `id` anchor attribute              |
| `ToolCallTracePanel.test.tsx` | Empty→null, completed/failed card classes, latency display, JSON arguments           |

**Search sources** (`/space/sources`) is a catalog of the search categories,
laid out like a tool marketplace: family pills (names and order from the
payload's `categories`) and a name search over a card grid. Each card shows the
category's icon, family, site and tool counts, description and typical sources.
`web` and `auto` are search modes, not categories, so they are left out.
Opening a card shows a drawer with the sites searched first (or a note that the
category searches the open web), its typical sources and its built-in tools,
plus **Search with this**, which opens `/space/apps/search?domain=<name>` with
that category preselected (Search reads `?domain=` once, on mount; the backend
rejects an unknown name). Tab stays inside the open drawer, Escape or the
backdrop closes it, and focus returns to the card. The drawer tracks
the category by name, so changing the filter while it is open cannot show a
different one. The load uses an `AbortController`: Retry and leaving the page
abort the request in flight.

**Tools** (`/space/tools`, admins only) pages through
`GET /admin/tools/providers`, which groups the registry by provider on the
server: the built-ins (`local`), each OpenAPI provider and each MCP server. It
loads 20 providers at a time; the next page loads when the end of the list
scrolls into view (`IntersectionObserver`), or from **Load more**, and appended
pages skip providers already shown. The search box filters on the server
(`search_word`, matching provider names and tool names and descriptions) once
typing pauses, starting again from page 1. A provider's `id` is the OpenAPI
provider's UUID or the MCP server's configured name; cards show its `name` and
`description`. A card's drawer (same keyboard behavior as the Sources drawer,
via `useFocusTrap`) lists each tool's description and top-level parameters, with
**Test**, which opens `ToolInvokeModal`. OpenAPI providers also get **Edit
tool**: MCP servers come from config, so only OpenAPI providers can be edited
or deleted. **Create tool** and **Edit tool** share one dialog: name, schema and
header rows, with the schema checked on blur by
`POST /admin/tools/openapi/validate`, which also lists the tools it will
register. Edit loads the stored configuration (`GET /admin/tools/openapi/{id}`)
and saves with `PUT`, which rebuilds the provider's tools; **Delete** is in the
edit dialog, after a confirmation. Saving or deleting reloads from page 1.

**Datasets** (`/space/datasets`, admins only) pages through the corpora
registered in the backend's `data/corpora.json`, from `GET /api/datasets`
(20 at a time; **Load more** appends the next page and skips any already shown).
Each card shows the source label results cite, the registered name, domain,
document count (and, for a managed dataset, its characters and search-test hits)
and the file path on the server, and links to the corpus's page.
**Serving** marks the corpora the in-process retriever
(`AGENTIC_SEARCH_EMBEDDED_RETRIEVAL`) loaded; with a separate retrieval server
(port 8001) the API cannot tell which corpus it serves, so no card is marked.
**File missing** means the registered file is not on disk. The toolbar shows the
same retrieval badge as Assist and a search box that filters on the server by
name, label or domain; it runs on Enter and lives in the URL (`?search_word=`,
via `useKeywordSearch`).

A corpus's page (`/space/datasets/:name`) shows its card and a table of its
documents (ID, title, contents, source, access list, characters, and hits: how
many search tests returned it, managed datasets only) from
`GET /api/datasets/{name}/documents`, 20 rows a page with Prev/Next. The page
and the search (over titles and contents) are in the URL (`?current_page=`,
`?search_word=`), and a new search starts again from page 1. A missing file is a
409 from the API, shown with Retry.

Datasets can be managed. **Create dataset** (list toolbar) makes an empty
dataset; its name is the corpus key search uses, so it is checked against the
backend's rule (lowercase letters, digits, `-`, `_`) and fixed once created. A
**Managed** dataset keeps its documents in the backend's store; a corpus that was
only registered offline shows **Import to manage**, which copies its documents
in and leaves its file alone. On a managed dataset's page, **Edit dataset**
changes the description, source label and domain, and deletes it after a
confirmation (an imported corpus goes back to its original file). The table adds
an **Enabled** switch per row (disabled rows stay in the dataset but search does
not see them) and **Edit**, which loads the document (`getDocument`) to show its
full text, rename it, enable it or delete it. When a separate retrieval server
answers (`served` is not true), a note says search sees changes after it
restarts; the in-process retriever rebuilds at once.

**Add documents** (managed datasets) opens `UploadDialog`: up to 20 `.jsonl`,
`.txt` or `.md` files of at most 10 MB each, checked before uploading with the
backend's own rules. `.jsonl` lines become documents as written; text files are
split into passages of about 300 words. **Add files** (`CreateView`) is the same
upload in steps, whose **Processing settings** step (`ProcessingSettings`)
offers **Custom** splitting for text files: passage size and overlap in words,
separators one a line (`\n` for a line break; text no separator breaks is cut
between words), and clean-up (collapse extra spaces and blank lines, remove URLs
and email addresses). It is checked against the backend's limits before
uploading and sent as `createDocuments`'s `rule`; automatic sends none.
`createDocuments` returns a batch at once and the backend processes the files in
the background; `useDocumentBatch` polls `getDocumentsStatus` every second until
every file is added or failed, showing each file's size and stage (reading,
splitting, indexing with passages stored out of the total, and how long it took).
A failed file adds nothing and shows why; then the table reloads.

**Search test** (`SearchTestPanel`, any dataset whose file is on disk) runs a
query against that dataset alone with `hit`: the backend indexes the dataset's
enabled documents with TF-IDF for each test, so edits show at once whatever the
retrieval server serves. Results list title (or id), score (cosine similarity,
0–1), id, source, position in the dataset, file, characters, hits (managed
datasets: each result counts as one) and the query terms it matched, then the
start of the text, with the count and latency. Every
test is logged; **Recent queries** (`getDatasetQueries`, newest first) run
again with their result count on click, and a failure to load them only hides
the list.

The hooks in `hooks/useDataset.ts` load this data: `useDatasets` (the appended
list), `useDataset` (one corpus) and `useDatasetDocuments` (one table page); the
last two return `reload` for after a change. `DatasetDialog` and
`DocumentDialog` call the management functions in `services/data.ts` directly.
Retriever types and calls live in `models/data.ts` and `services/data.ts`; the
dev console's Retrieval Lab keeps its own in `debug.ts`.

Search and Assist share the Sources picker. Search uses `POST /api/agent` with `mode: "search_tool"`, which supports category selection and returns source documents without answer generation. `POST /search/send-search-message` remains available for direct corpus searches. The default All sources selection maps to `web` (unrestricted category), not a request to fan out across every category or provider. Auto selects up to three categories; manual selection has the same limit.
