> Last verified against code: **2026-11-11**.

# Canvas panel and canvas MCP tools

This doc covers the canvas panel as shipped: how the agent drives it through the `canvas` MCP server, how a completed tool call becomes a tab, the tab and multi-canvas model, the HTML artifact path from tool call to rendered iframe (including the anti-slop lint hook), and how canvas state is saved and restored per conversation. Read it before you add a canvas tool or action, change `canvasStore`, or touch canvas persistence. File-type routing, the HTML template and the iframe sandbox are in [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md). The `window.orion` RPC channel inside an artifact is in [canvas-bridge.md](canvas-bridge.md). The decision record is [ADR-010](../adr/ADR-010-sandboxed-html-artifact-canvas.md). The lint rules and brand re-skin are in [design-systems-architecture.md](design-systems-architecture.md). Where the canvas sits in the window layout is in [app-shell-layout.md](../design/reference/app-shell-layout.md).

## Shape of the system

The canvas has no IPC event of its own. The sidecar tools validate input and return a result; the webview reacts to the completed tool call.

| Layer | Code | Role |
|---|---|---|
| Tool definitions | `src-tauri/sidecar/canvas/canvas-tools.mjs` (`createCanvasMcpServer`, `buildCanvasToolDefs`) | Six tools on the `canvas` server. Validate input, query `canvas_artifacts` for list/load, return action descriptors. |
| Catalog | `src-tauri/sidecar/query/neutral-mcp-catalog.mjs` (`buildNeutralMcpCatalog`) | Adds the `canvas` group to `internalToolGroups` on every query. A load failure is logged and the query runs without canvas tools. |
| Lint hook | `src-tauri/sidecar/hooks/lint-html-artifact-hook.mjs`, registered in `prompts/settings.json` | PostToolUse feedback on `html` artifacts. Never edits the artifact. |
| Turn completion | `src-tauri/sidecar/canvas/visible-artifact-result.mjs` | Lets a turn that only rendered to the canvas count as complete. |
| Interceptor | `src/hooks/useCanvasToolInterceptor.ts`, mounted once in `StreamingSideEffectsHost` (`src/components/layout/AppShell.tsx`) | Watches the streaming machine's `activityStream` and applies completed canvas calls to the store. |
| Store | `src/stores/canvasStore.ts` (`useCanvasStore`) | Tabs, canvases, HTML content, write proposals, selection, persistence subscribers. |
| Panel | `src/components/canvas/CanvasColumn.tsx` → `CanvasPanel.tsx` | Renders the active tab of the active canvas. |
| Persistence | `src/lib/canvas/canvas-persistence.ts` (`canvas_state`), `src/lib/canvas/artifact-persistence.ts` (`canvas_artifacts`) | Per-conversation canvas state and the saved-artifact gallery. |

## Canvas MCP tools

`buildNeutralMcpCatalog` adds all six tools to the catalog on every query. They reach the model through the `canvas-mcp` adapter (`src-tauri/sidecar/orion-pi-runtime/adapters/canvas-mcp.mjs`), which registers one `mcp__canvas__<tool>` proxy per tool. In proxy mode `services.mcp.listTools('canvas')` (`engine/pi-host-services.mjs`) returns an empty list, so the adapter registers nothing and the tools sit behind the single `mcp` proxy tool; see the MCP namespace rule in [builtin-mcp-servers.md](builtin-mcp-servers.md). Proxy mode is on for OpenAI Responses routes (`isOpenAiResponsesModel`, decided in `buildPiCustomTools` in `engine/mcp-bridge.mjs`).

On a proxy-mode route a canvas call reaches the webview with a different shape. `engine/pi-session.mjs` renames the `mcp` call to `mcp__<server>__<tool>` only when the model passes `server` (otherwise the bare tool name), and the item's input is the proxy envelope `{ tool, args, server }` with the canvas arguments as a JSON string in `args`. The interceptor reads `action` from the top level of the input, so it applies none of the effects below, and the bare name `canvas` does not match its `mcp__canvas__` prefix. The lint hook sees the tool name `mcp` and does not fire. The model still receives the sidecar result, including the `html_artifact` descriptor. Regenerate the tool list with `rg -n "^  const \w+Tool = tool\(" -A 1 src-tauri/sidecar/canvas/canvas-tools.mjs`.

| Tool | Sidecar does | Webview does |
|---|---|---|
| `canvas` | Dispatches on `action` (next table). | Interceptor acts on `html`, `open_file`, `close`, `save_artifact`, `load_artifact`. |
| `sheet_operation` | Returns a descriptor (`sheet_get_data`, `sheet_set_cell`, `sheet_add_row`, `sheet_delete_rows`, `sheet_query`) echoing the parameters, with `limit` defaulting to 100. | Interceptor applies `set_cell`, `add_row` and `delete_rows` to `canvasStore.workbookData` and sets the canvas `isDirty` flag. `get_data` and `query` are computed but their result is discarded. Nothing happens when no spreadsheet is loaded. |
| `social_preview` | Fetches tweet (syndication API), YouTube (oEmbed) or Open Graph metadata. `opengraph` accepts only `http:`/`https:` URLs and follows redirects. Returns JSON text. | Nothing. The agent uses the data inside an `html` artifact. |
| `list_media` | Lists files under `<vault>/Resources/media/{images,videos,audio}` (`list-media.mjs`), vault root from `getOrionHome()`. Each item carries an `assetUrl` of the form `http://asset.localhost/<encoded absolute path>`. `limit` defaults to 50, capped at 200. | Nothing. |
| `canvas_screenshot` | Returns `{ success, action: 'capture_screenshot', command: 'canvas_capture_screenshot' }`. | No interceptor case. The agent receives the descriptor, not a PNG path. The Rust command `canvas_capture_screenshot` (`src-tauri/src/commands/canvas_capture.rs`) is used by visual annotation (`src/lib/canvas/visual-annotation-capture.ts`), not by this tool. |
| `canvas_snapshot` | Returns `{ success, action: 'snapshot', selector: 'getCanvasSnapshot' }`. | No interceptor case. `canvasStore.getCanvasSnapshot()` exists but has no caller outside the store. |

### `canvas` actions

| Action | Required input | Sidecar result | Webview effect |
|---|---|---|---|
| `html` | `html` | JSON object `{ success: true, action: 'html_artifact', title, contentLength, dispatched: true, message }`; `title` defaults to `HTML Artifact`. The message tells the model the render is client-side and not confirmed. Missing `html` returns an error result. | Opens or finalizes an HTML artifact tab (see the HTML artifact pipeline). |
| `open_file` | `filePath` | Expands `~/`. A relative path or an extension outside `CANVAS_EXTENSIONS` returns `{ success: false, error, action: 'open_file' }`. A path outside the Orion home is logged, not rejected. Success returns `{ success: true, filePath, mode, action: 'open_file' }`. | `openFile` in the interceptor resolves the path with `resolveVaultPath`, maps the extension with `getCanvasMode`, and calls `canvasStore.openFile`. An unmapped extension is ignored. |
| `close` | none | `{ success: true, action: 'close_canvas' }` | `canvasStore.closeFile()`: removes the active tab, and closes the panel when it was the last one. |
| `save_artifact` | `name` | A confirmation text. The sidecar writes nothing. | `saveArtifact` stores `html` from the input, or the active tab's HTML, in `canvas_artifacts`. A missing name or no open HTML is logged and dropped. |
| `list_artifacts` | none (`search`, `projectId` optional) | Reads `canvas_artifacts` read-only through `node:sqlite` at `ORION_DB_PATH`: up to 20 non-archived rows, newest `updated_at` first. `search` matches name, tags or description; when `search` is set, `projectId` is ignored. | Nothing. |
| `load_artifact` | `nameOrId` | Same DB: an `art_` prefix is tried as an id (archived rows included), then a `LIKE` match on name or tags among non-archived rows (newest `updated_at`). Returns metadata text, never the HTML. The text tells the model the artifact "is now displayed", before the webview has acted. | `loadHtmlArtifact` runs its own lookup through `artifact-persistence.ts`: `getArtifact` for an `art_` id, then the first `searchArtifacts` hit, which also matches description and orders by `created_at`. On a name match the panel can therefore open a different record from the one named in the tool result. It opens the record with `openHtmlArtifact`; not found is logged only. |

`list_artifacts` and `load_artifact` return an error result when `ORION_DB_PATH` is unset or `node:sqlite` cannot load. When the `canvas_artifacts` table does not exist, `list_artifacts` returns a plain "no artifacts saved yet" text and `load_artifact` returns it as an error result.

`CANVAS_EXTENSIONS` in `canvas-tools.mjs` carries a `SYNC` comment: it must match `EXTENSION_MAP` in `src/lib/canvas/file-router.ts`. If they drift, the sidecar either rejects a file the panel could show or accepts one the interceptor then ignores without telling the model.

### Older tool names

Besides `canvas`, the interceptor's second switch matches the bare tool names `html_artifact`, `open_file`, `close_canvas`, `set_content` and `sheet_operation` after the `mcp__canvas__` prefix. `sheet_operation` is a live tool. `set_content` writes into the Tiptap editor, opening a `document` buffer first when the canvas is closed and parking the content in `pendingSetContent` when no editor is mounted. The sidecar defines none of `html_artifact`, `open_file`, `close_canvas` or `set_content` as tools, so only stored activity from older sessions reaches these cases.

## The interceptor

`useCanvasToolInterceptor(activityStream)` runs on every change to the streaming machine's `activityStream`.

1. It syncs `canvasStore.conversationId` to the active session's `conversationId`.
2. It scans from `scanStartRef`, the index of the first tool item that has not reached a terminal status (`complete`, `error`, `cancelled`, `interrupted`). Each tool id is handled once (`processedRef`).
3. It skips tool items whose status is not `complete`.
4. A completed `Bash` item whose result carries successful `orion_action: "media"` JSON (`extractOrionActionFromBash`, `src/lib/canvas/extract-media-paths.ts`) marks the batch as media. After the scan, `displayLatestMediaBatch` walks back over the trailing run of such `Bash` items and opens every image and video path, and only the last audio path.
5. A completed item flagged `isError` calls `abortStreamingHtml(toolId)` and is skipped. The streaming machine gives a failed tool the status `error` (`updateToolInStream` in `src/machines/streaming/actions/activity-stream.ts`), so step 3 already skips it and this branch is not reached from a live stream.
6. A name starting with `mcp__canvas__` is dispatched by the tables above, reading the input from `toolItem.rawInput`.

An empty `activityStream` resets the scan state. The interceptor never writes to the tool result: whatever the sidecar returned is what the model sees.

## Tab model

A canvas tab is a `TabState` (`src/types/canvas.ts`). `kind` separates the two families; an unset `kind` means `artifact`.

| Family | Created by | `filePath` | Body |
|---|---|---|---|
| File artifact | `openFile(filePath, mode)` | Absolute path | Mode-specific editor or viewer in `CanvasPanel.tsx`. |
| HTML artifact | `openHtmlArtifact`, `beginHtmlStream` | `buffer://html-artifact-<tabId>` | `HtmlPreview` with the tab's own `htmlContent`. |
| Buffer document | `openBuffer(mode, title)` | `buffer://<tabId>` | Tiptap with in-memory content. Never saved to disk. |
| Tool panel (`kind: 'tool-panel'`) | `openToolPanel(type, opts)` | `buffer://tool-panel-<type>-<tabId>` | `ToolPanelView` (next table). Its `mode` is `fallback` and unused. |

`isBufferPath()` (`buffer://` prefix) is how `CanvasPanel` skips disk reads and writes for the last three families.

Rules every opener follows:

- **Dedup.** `openFile` reuses a tab with the same path (and updates its mode). `openToolPanel` reuses a tab of the same `toolPanelType` in the active canvas, re-seeding `pinnedRunId` when one is passed. `openHtmlArtifact` never dedups: each call adds a tab. `beginHtmlStream` reuses the tab already tagged with its tool id.
- **Cap.** `MAX_TABS` is 5 per canvas. When a new tab pushes the count over, the oldest non-dirty tab other than the new one is removed. When every older tab is dirty, nothing is removed and the canvas holds more than 5 tabs.
- **Opening opens the panel.** Every opener sets `isCanvasOpen: true` and makes the new tab active.
- **Mirror chokepoint.** Every tab mutation goes through `updateActiveCanvas`, which keeps the top-level `openTabs`, `activeTabId`, `mode`, `activeFile`, `isDirty`, `lastSaved`, `editorContent`, `pendingSetContent` and `workbookData` equal to the active `CanvasInstance`. A raw `setState` that bypasses it desynchronises the mirror; in development a subscriber logs `mirror invariant violated`.

### Tool panels

Users open panels from the launcher in `src/components/canvas/CanvasTabBar.tsx`. Labels come from `TOOL_PANEL_LABELS` in `canvasStore.ts`.

| `ToolPanelType` | Body | Opened by code |
|---|---|---|
| `diff` | `DiffApprovalPanel`: the `pendingWrites` queue. Approve (`applyProposal`) is the only write, through `writeCanvasFile`. Reject (`discardProposal`) and Request changes (`requestChangesProposal`) never write. The seam rule is in [ai-with-you-gate.md](../design/reference/ai-with-you-gate.md). | `enqueueWriteProposal`, which only the bridge handler for `vault.proposeWrite` calls; see [canvas-bridge.md](canvas-bridge.md) for whether that path is reachable. |
| `background-tasks` | `BackgroundTasksPanel`: run rail and per-run activity, read-only. | `pinRunToNewCanvas(runId)` from `RunRailItem.tsx`: creates a canvas and opens this panel seeded with the run. Runs are covered in [task-runs.md](task-runs.md). |
| `preview` | `LocalhostBrowserPanel`: a URL bar loading a local dev server in an iframe. Not the `htmlpreview` mode. | Launcher only. |
| `terminal`, `files`, `plan` | Placeholder (icon, label, milestone text). | Launcher only. |

`pendingWrites` lives only in memory; it is not part of the persisted state.

### Multiple canvases

`canvases: CanvasInstance[]` is the source of truth; `activeCanvasId` picks the one mirrored at the top level. Each instance has its own tabs. `ordinal` is the display number and is monotonic within a conversation: `createCanvas` uses the highest ordinal seen, so a removed number is not reused. `switchCanvas` flushes the outgoing mirror, then projects the target. `removeCanvas` hands off to the adjacent canvas, and removing the last one closes the panel.

The only shipped caller of `createCanvas` is `pinRunToNewCanvas`. `src/components/canvas/CanvasSwitcher.tsx` (the "Canvas N" pills with create and remove) is not imported anywhere, so users have no control to create, switch or remove canvases. Check with `rg -n "import .*CanvasSwitcher" src` (no output).

## HTML artifact pipeline

1. **Model call.** The model calls `canvas` with `action: "html"`, `html` and an optional `title`.
2. **Sidecar.** The handler returns the `html_artifact` descriptor. It does not inspect or store the HTML.
3. **Lint hook.** Pi runs PostToolUse hooks from `prompts/settings.json`. The `mcp__canvas__canvas` matcher runs `lint-html-artifact-hook.mjs` (5-second timeout), which runs `lintArtifact` on the input HTML. Only when a P0 or P1 finding exists does it return the findings (all severities) as `hookSpecificOutput.additionalContext`. `engine/pi-hook-adapter.mjs` appends that text as `[Hook feedback: ...]` to the result `content` when `content` is a string, and otherwise to the result `details`. The canvas result arrives as a content array (`normalizeToolResult` in `engine/mcp-bridge.mjs`), so the feedback lands in `details`. The artifact on screen is never changed. A lint exception, unparseable hook input, another action or empty `html` makes the hook print `{}`, so it adds no feedback and never blocks the tool. Hook contract: [design-systems-architecture.md](design-systems-architecture.md). List the rule ids and severities with `rg -n "severity: 'P|id: '" src-tauri/sidecar/design-systems/lint-artifact.mjs`.
4. **Turn completion.** `noteVisibleArtifactToolResult` (called from `engine/pi-session.mjs`) counts a successful `html` or `open_file` result. In `engine/pi-query-lifecycle.mjs` a turn with empty final text but at least one visible artifact (`hasVisibleArtifactResult`), and no error, is treated as complete rather than as an empty response.
5. **Webview.** When the tool item reaches `complete`, the interceptor's `openHtml` runs. If a tab carries this tool id in `streamingToolId`, `finalizeStreamingHtmlForTool` commits the HTML onto it; otherwise `openHtmlArtifact(html, title)` adds a new `htmlpreview` tab. Empty `html` aborts any stream for that tool id and opens nothing.
6. **Render.** `CanvasPanel` renders `HtmlPreview`, which wraps the tab's `htmlContent` with `wrapWithLibraryTemplate` and the active brand, and loads it into the sandboxed iframe. Template, CSP and sandbox: [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md). Bridge handshake: [canvas-bridge.md](canvas-bridge.md).

### Streaming sink

The store and streaming machine also carry a live-streaming path: `TOOL_INPUT_DELTA` events (`orion://tool/input-delta`, Rust variant `SidecarEvent::ToolInputDelta`) drive `processHtmlStream` (`src/machines/streaming/actions/html-stream.ts`), which calls `beginHtmlStream` once per tool id and then `updateStreamingHtml`. `updateStreamingHtml` batches writes per tool id into one `requestAnimationFrame`. On cancel or error the machine runs `abortHtmlStream`, which calls `abortStreamingHtml()` for every streaming tab and keeps each partial as `htmlContent`.

No sidecar module emits `toolInputDelta` (`rg -n "toolInputDelta" src-tauri/sidecar --glob '!node_modules'` returns nothing), so on the Pi runtime step 5 always takes the `openHtmlArtifact` branch: the artifact appears in one piece when the tool call completes.

## Saved artifacts (gallery)

`canvas_artifacts` (migration 0031) holds saved HTML in the `spec` column, with `name`, `description`, `tags`, `project_id`, `source_conversation_id` and `is_archived`.

- `saveArtifact` keeps one artifact per conversation. When a non-archived row already has the same `source_conversation_id`, it overwrites that row's `name` and `spec` (not `description` or `tags`) and returns its id. A second `save_artifact` in the same conversation therefore replaces the first.
- Records whose `spec` starts with `{` or `[` come from the retired schema renderer. Both `loadHtmlArtifact` and `galleryStore.editArtifact` open a "Legacy artifact" notice instead.
- `src/stores/galleryStore.ts` lists, filters and deletes artifacts and sets their project. `openAsApp` shows one full-page in `CanvasAppView` (view mode `canvas-app`, no bridge). `editArtifact` switches to the source session when it is in the recent list (calling `switchCanvasSession` itself), then opens the artifact as a canvas tab and returns to chat.

## Persistence and restore

Canvas state is per conversation, one row per `conversation_id` in `canvas_state` (migration 0018, `canvases` column added by 0053). The foreign key to `conversations` cascades on delete.

| Column | Written from |
|---|---|
| `canvases` | JSON `{ canvases, activeCanvasId }`, with the active mirror flushed in (`serializeCanvasState`). Each tab carries its `htmlContent`, so HTML artifacts survive a restore. |
| `open_tabs`, `active_tab_id`, `mode`, `active_file_path` | The active canvas mirror, kept for rows read by builds without the `canvases` column. |
| `widget_spec`, `widget_title` | Always `NULL`. |
| `is_canvas_open` | `isCanvasOpen` as 0 or 1. |

**Save.** A store subscriber watches `canvases`, `activeCanvasId`, `openTabs`, `activeTabId`, `mode`, `activeFile` and `isCanvasOpen`. One second after the last change it serializes and upserts, provided the store still has the same `conversationId` and no session switch is running. A failed save is logged with `console.warn`. Every write through `updateActiveCanvas` replaces the `canvases` array, so `setEditorContent`, `setDirty` and `setWorkbookData` (editor typing, sheet edits) also schedule this save, and the row then carries `editorContent` and `workbookData` inside `canvases`. File tabs save to disk through `CanvasPanel` (2-second debounce, Cmd+S, and a flush on unmount); buffer tabs never write to disk.

**Switch.** `AppShell` calls `switchCanvasSession(conversationId)` whenever the active session's `conversationId` changes.

1. Return at once if `canvasStore.conversationId` already equals the new id. The interceptor also sets `conversationId` (interceptor step 1). It runs in `StreamingSideEffectsHost`, a child of `AppShellContent`, whose effect calls `switchCanvasSession`; React runs child effects before parent effects in a commit. When the interceptor sees a non-empty `activityStream` after the session changed and before the switch effect, the switch finds the id already set and skips steps 2 to 5.
2. Cancel the pending debounced save and suppress the subscriber.
3. Save the outgoing conversation's state. A failure is logged and ignored; it is expected for an ephemeral conversation with no `conversations` row.
4. Reset the ordinal ceiling and `loadCanvasState(newId)`. A DB error is logged and treated as no row.
5. With a row: `deserializeCanvasState` prefers `canvases` (dropping retired widget fields), falls back to the legacy columns, and the store is replaced. When the layout is on a full-page view (`FULL_PAGE_VIEWS` in `src/stores/layoutStore.ts`), the panel stays closed. Without a row: the canvas is cleared and closed.

**Restore reads.** `loadCanvasState` reads the row through `db.select`, which camelCases column names (`src/db/client.ts`). The function reads snake_case keys, so only the single-word columns `mode` and `canvases` arrive. In practice tabs and canvases restore from `canvases`, `isCanvasOpen` restores as `false` (the panel comes back closed until the user opens it), and a legacy row with `canvases = NULL` restores no tabs.

`reset()` (called from `src/lib/store-reset.ts` on sign-out) clears the store and the HTML streaming buffers. It does not delete rows.

## Changing the canvas safely

- **New `canvas` action.** Add it to the zod enum and switch in `canvas-tools.mjs`, add an interceptor case if the webview must act, and update `prompts/system-reminders/canvas-usage.md` so the prompt matches the code. An action the interceptor does not handle succeeds for the model with no visible effect.
- **New tool that needs webview data back.** The interceptor cannot answer a tool call; the sidecar result is final when the item completes. `canvas_screenshot` and `canvas_snapshot` show the outcome of ignoring this.
- **Test on both tool surfaces.** A change that reads `rawInput` must be checked on a direct-tool route and on a proxy-mode (OpenAI Responses) route, where the input is the `{ tool, args, server }` envelope.
- **New file type.** Change `CANVAS_EXTENSIONS` and `EXTENSION_MAP` together, then follow the steps in [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md).
- **New tab family or store field.** Write through `updateActiveCanvas`. A field that must survive a restart has to be inside `CanvasInstance` (persisted via `canvases`) and written through `updateActiveCanvas`, which is what triggers the auto-save.
- **New column on `canvas_state`.** Add it to both SQL strings in `canvas-persistence.ts` and read it under its camelCase key.

## Key files

| Path | Owns |
|---|---|
| `src-tauri/sidecar/canvas/canvas-tools.mjs` | The six canvas tools, `CANVAS_EXTENSIONS`, read-only `canvas_artifacts` queries. |
| `src-tauri/sidecar/canvas/list-media.mjs` | Vault media listing and the `assetUrl` format. |
| `src-tauri/sidecar/canvas/canvas-screenshot.mjs`, `canvas-snapshot.mjs` | Descriptor builders for the two perception tools. |
| `src-tauri/sidecar/canvas/visible-artifact-result.mjs` | Artifact-only turn detection. |
| `src-tauri/sidecar/hooks/lint-html-artifact-hook.mjs` | PostToolUse anti-slop feedback. |
| `src/hooks/useCanvasToolInterceptor.ts` | Applying completed canvas and media calls to the store. |
| `src/stores/canvasStore.ts` | Tabs, canvases, HTML lifecycle, write proposals, auto-save, `switchCanvasSession`. |
| `src/stores/galleryStore.ts` | Gallery list and the open-as-app / edit flows. |
| `src/types/canvas.ts` | `CanvasMode`, `TabKind`, `ToolPanelType`, `TabState`, `CanvasInstance`. |
| `src/components/canvas/CanvasPanel.tsx` | Active-tab rendering, file load and disk save, version history toggle. |
| `src/components/canvas/ToolPanelView.tsx` | Tool-panel bodies. |
| `src/machines/streaming/actions/html-stream.ts` | The tool-input streaming sink. |
| `src/lib/canvas/canvas-persistence.ts` | `canvas_state` upsert, load, delete. |
| `src/lib/canvas/artifact-persistence.ts` | `canvas_artifacts` CRUD. |

## Related docs

- [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md): file routing, HTML template, iframe sandbox.
- [canvas-bridge.md](canvas-bridge.md): the OrionBridge inside artifacts.
- [ADR-010](../adr/ADR-010-sandboxed-html-artifact-canvas.md): why artifacts are sandboxed HTML.
- [builtin-mcp-servers.md](builtin-mcp-servers.md): how the `canvas` server joins the catalog.
- [design-systems-architecture.md](design-systems-architecture.md): anti-slop lint rules and brand tokens.
- [task-runs.md](task-runs.md): the runs shown in the background-tasks panel.
- [frontend-streaming-pipeline.md](frontend-streaming-pipeline.md): the `activityStream` the interceptor reads.
- [frontend-stores.md](frontend-stores.md): the other Zustand stores.
