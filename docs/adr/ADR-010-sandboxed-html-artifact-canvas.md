# ADR-010: Sandboxed HTML artifacts in the canvas

## Status

Accepted (retroactive). This record was written on 2026-11-11, after the
decision shipped, from code and git history. It records what the code does and
the commits that introduced it; the reasons behind the choices are recorded only
where a commit message states them.

Supersedes [ADR-007](ADR-007-custom-canvas-renderer.md) (Custom Canvas Renderer
over tldraw). ADR-007's renderer is gone: there is no widget schema, no
component catalog and no `widget` value in `CanvasMode` (`src/types/canvas.ts`).
The media components left in `src/components/canvas/widgets/` (`OrionImage`,
`OrionVideo`, `OrionAudio` and helpers) are not a spec renderer.

This ADR covers the decision and the security boundary. File routing and the
template contents are in
[canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md).
The `canvas` MCP tools, the tab model, the gallery and canvas persistence are in
[canvas-panel.md](../architecture/canvas-panel.md).
The OrionBridge RPC surface is in
[canvas-bridge.md](../architecture/canvas-bridge.md). The app-level Tauri CSP is
in [tauri-security-configuration.md](../architecture/tauri-security-configuration.md).

## Date

2026-07-17 (the cutover, PR #487, squash commit `a4be77eeb`). The renderer it
standardizes on existed in the tree from 2026-03-30.

## Context

The canvas renders visual output the agent produces: charts, dashboards,
reports, decks, forms, prototypes. Git history shows three renderers in turn:

| Period | Renderer | Commit |
|---|---|---|
| 2026-02-14 | Custom React widget renderer over a `WidgetSpec` tree (ADR-007) | ADR-007 |
| from 2026-02-17 | `@json-render/*` library with a flat element-map spec | `4dd7d19f1` |
| from 2026-03-30 | HTML artifact mode added alongside the widget renderer: the unified `canvas` tool with an `html` action, `HtmlPreview` artifact mode, and `src/lib/canvas/html-artifact-template.ts` | `cbc986240` |
| 2026-05-29 to 2026-05-30 | OrionBridge, approval policy and opaque-origin sandbox added to the HTML path | `c05a89fe6`, `260e3a82b`, `6f716d758`, `b4eb6931c` |
| from 2026-07-17 | HTML only: the widget renderer, component registry, inline chat widgets, spec-stream machine actions and the PDF export path are deleted | `a4be77eeb` (PR #487) |

ADR-007 had rejected a sandboxed-iframe artifact renderer on the grounds that no
reusable library provided one. The HTML path builds that renderer in-tree.

Why HTML replaced the widget spec is not recorded. The PR #487 body and commit
message list what was removed and added, not the reason.

## Decision

**The agent writes HTML; the canvas renders it in a sandboxed iframe.** There is
one agent-facing entry point for generated visuals: the `canvas` tool with
`action: "html"` (`createCanvasMcpServer` in
`src-tauri/sidecar/canvas/canvas-tools.mjs`). The sidecar does not render
anything: the `html` case returns an `html_artifact` descriptor, and the
renderer acts on the completed tool call (`useCanvasToolInterceptor`, which
calls `canvasStore.openHtmlArtifact` or `finalizeStreamingHtmlForTool`).
Existing files still open through `action: "open_file"`.

`tests/unit/lib/canvas/html-only-runtime.spec.ts` asserts that no
`@json-render/` package is listed under `dependencies` in the root or sidecar
`package.json`, that no `generate:catalog` script exists or runs in `prebuild`,
and that `src-tauri/sidecar/hooks/para-context-hook.mjs` does not inject the
`canvas-components` reminder.

### The security boundary

The boundary is the iframe, not the content. Agent HTML is untrusted. The
canvas hands it to the page only as an iframe `srcDoc`; the manual-edit
patcher (`src/lib/canvas/manual-edit-source-patch.ts`) parses it into a
detached `DOMParser` document, not the live app DOM.

1. **Opaque origin.** `HtmlPreview` (`src/components/canvas/editors/HtmlPreview.tsx`)
   renders through `srcDoc` with `sandbox="allow-scripts"` and no
   `allow-same-origin`. Scripts run, but the document cannot read the app's DOM,
   storage or cookies. Commit `b4eb6931c` dropped `allow-same-origin` from this
   iframe; its message states that the CSP widening and the sandbox tightening
   ship in one commit because widening `script-src` while the iframe still had
   `allow-same-origin` "would be a vulnerability window".
2. **Template hardening** (`buildArtifactTemplate` via `wrapWithLibraryTemplate`
   in `src/lib/canvas/html-artifact-template.ts`). An HTML fragment is wrapped in
   a document whose first script deletes `RTCPeerConnection` and
   `webkitRTCPeerConnection`, and whose `<meta>` Content-Security-Policy limits
   `script-src` to `'self'`, `'unsafe-inline'` and listed CDNs (inline scripts
   in the artifact run), limits `connect-src` to `'self' https://*` (no `ws:`
   or `wss:`), and sets `frame-src 'none'` and `object-src 'none'`.
3. **One private channel to the parent.** On iframe load,
   `HtmlPreview.handleIframeLoad` creates a `MessageChannel`, serves
   `createParentEndpoint(...)` (`src/lib/canvas/bridge/index.ts`) on `port1`
   with Comlink, and posts `{ type: 'orion:comlink-port' }` to that iframe's
   `contentWindow`, transferring `port2`. The parent never accepts an inbound
   port request. The child bootstrap ignores any handshake whose
   `event.source` is not `window.parent`. The handshake runs on every load of
   the active `HtmlPreview` iframe, whatever document it holds, so the bridge
   port reaches unwrapped documents too (see below).
4. **Deny-by-default RPC.** `src/lib/canvas/bridge/policy.ts` splits the bridge
   methods into `DEFAULT_ALLOW` (read-only) and `DEFAULT_DENY` (mutating).
   A method on neither list is treated as deny. `enforcePolicy` sends a
   deny-list call to the `requestApproval` seam and throws
   `PermissionDeniedError` when the seam is missing, refuses or throws.
   The shipped seam (`buildBridgeDeps` in `HtmlPreview.tsx`) shows no dialog:
   it approves only `selection.select`, and only while selector pick mode is
   active on an `htmlpreview` surface, and refuses everything else. So
   `state.save` and `events.emit` are refused in the shipped canvas. An
   approval is cached (`cacheApproval`) in a module-level map keyed by session
   id (the canvas `conversationId`) and method, for the life of the renderer
   process. After one approved `selection.select`, later `selection.select`
   calls in the same conversation, from any tab and with pick mode off, skip
   `requestApproval`. The per-method inventory is in
   [canvas-bridge.md](../architecture/canvas-bridge.md).
5. **Scoped state.** State, event and `selection.select` methods are built only when the canvas has
   both a `conversationId` and an active tab id; otherwise `buildBridgeDeps`
   returns read-only deps. A missing coordinate is never replaced with a
   made-up scope key.

The same `sandbox="allow-scripts"` iframe is used by the gallery full-page view
(`src/components/canvas-app/CanvasAppView.tsx`), gallery thumbnails
(`src/components/gallery/ArtifactThumbnail.tsx`) and the library file preview
(`src/components/library/FilePreview.tsx`). List every sandboxed iframe with:

```bash
rg -n 'sandbox=' src
```

`LocalhostBrowserPanel` (`src/components/canvas/browser/LocalhostBrowserPanel.tsx`)
is the one iframe that grants `allow-same-origin`. It loads a local dev server
URL, not agent HTML, and is outside this decision.

### What the boundary does not cover

- A **full HTML document** (trimmed content starting with `<!DOCTYPE`,
  `<!doctype` or `<html`; the check is case-sensitive) is not wrapped: `wrapWithLibraryTemplate` only injects brand tokens
  into it. It keeps the iframe sandbox but does not get the template's CSP
  `<meta>`, the `RTCPeerConnection` removal or the bridge bootstrap
  (`window.orion`). It still receives the bridge port on load, so its own
  script can call the bridge; the policy in item 4 still applies.
- An **`.html` file opened from disk** is not wrapped either. `HtmlPreview`
  rewrites its local media references to asset URLs (`resolveLocalMediaSrcs`)
  and appends the screenshot-capture responder (`getCaptureResponderHtml`).
  It also receives the bridge port on load.
- `connect-src https://*` allows `fetch` to any HTTPS host from inside a
  wrapped artifact.

## Consequences

### Positive

- One rendering path for every generated visual. The widget catalog, its
  prompt generator and the json-render dependencies are gone, and a spec test
  keeps them out.
- The model can use any HTML, CSS and JavaScript the template's libraries and
  CSP allow, instead of a fixed component list.
- Agent code runs in an opaque origin. Its only route to app capabilities is
  the bridge, and every mutating bridge method fails closed without approval.

### Negative

- The PDF export path was deleted with the widget renderer (`a4be77eeb`
  removed `src-tauri/sidecar/canvas/pdf-export.mjs`). The `canvas` tool has no
  PDF action, and the Export button in `CanvasAppView` has no handler.
- Artifact quality depends on the model's HTML. The structural guarantees a
  typed component catalog gave (valid props, per-node error boundaries) no
  longer exist.
- The wrapped template loads libraries from public CDNs (`unpkg.com`,
  `cdn.tailwindcss.com` and others in the CSP), so a fragment that relies on
  them renders incompletely offline. Sucrase and Comlink are inlined at build
  time (`src/lib/canvas/sucrase-bundle.generated.ts`,
  `src/lib/canvas/comlink-bundle.generated.ts`), so the bridge itself does not
  need the network.
- Saved artifacts whose content starts with `{` or `[` (widget-spec records)
  render as a "Legacy artifact" placeholder in `ArtifactThumbnail` and
  `CanvasAppView` rather than their original content.

### Neutral: wired seams with no live caller

- `tools.invoke` has a full Rust and sidecar path: the
  `canvas_bridge_tool_call` command (`src-tauri/src/commands/canvas_bridge.rs`)
  sends a `CanvasBridgeToolCall` command to the sidecar, and
  `src-tauri/sidecar/canvas/canvas-bridge-tool-call.mjs` gates it through the
  conversation's `boundCanUseTool`, which `query/handler.mjs` registers per
  query (`registerBridgeCanUseTool`). The renderer wrapper
  `canvasBridgeToolCall` (`src/lib/ipc/canvas-bridge.ts`) has no caller, and
  `buildBridgeDeps` passes no `invokeToolFn`, so `tools.invoke` returns
  `notImplemented` in the shipped canvas.
- Progressive streaming of an artifact (`processHtmlStream`,
  `beginHtmlStream`, `wrapStreamingPreview`) is driven by `toolInputDelta`
  events. No sidecar module emits that event today:

  ```bash
  rg -n -l "toolInputDelta" src-tauri/sidecar -g "!node_modules"
  ```

  prints nothing. Artifacts therefore open on tool completion through
  `openHtmlArtifact`.

## Changing this safely

- Never add `allow-same-origin` to an iframe that renders agent HTML. With it,
  the artifact's scripts share the app's origin and the bridge stops being the
  only route out.
- A new bridge method must be added to `DEFAULT_ALLOW` or `DEFAULT_DENY` in
  `policy.ts`; a mutating method belongs on the deny list. An unlisted method
  is denied, so forgetting the entry breaks the method rather than opening it.
- Do not widen the shipped `requestApproval` in `buildBridgeDeps` to approve
  a method without a user-owned trigger. It approves only during selector pick
  mode, but `enforcePolicy` caches that approval per conversation and method,
  so any approval the seam grants lasts for the rest of the renderer process.
- Widening the template CSP and loosening the sandbox must not ship
  separately; commit `b4eb6931c` records why.
- Do not reintroduce a JSON widget renderer;
  `tests/unit/lib/canvas/html-only-runtime.spec.ts` fails if json-render
  returns.

## Alternatives Considered

The commits do not record alternatives considered for the 2026-07-17 cutover.
The previous two renderers (ADR-007's custom renderer and json-render) are the
options the project used before it.

## Key files

| Path | What it owns |
|---|---|
| `src-tauri/sidecar/canvas/canvas-tools.mjs` | The `canvas` tool and its `html` / `open_file` / artifact actions |
| `src/hooks/useCanvasToolInterceptor.ts` | Acts on completed `canvas` tool calls in the renderer |
| `src/components/canvas/editors/HtmlPreview.tsx` | The sandboxed iframe, bridge handshake and `buildBridgeDeps` |
| `src/lib/canvas/html-artifact-template.ts` | Wrapping template: CSP, WebRTC removal, libraries, bridge bootstrap |
| `src/lib/canvas/bridge/index.ts` | `createParentEndpoint`, the OrionBridge RPC surface |
| `src/lib/canvas/bridge/policy.ts` | `DEFAULT_ALLOW` / `DEFAULT_DENY` and `enforcePolicy` |
| `src-tauri/src/commands/canvas_bridge.rs` | `canvas_bridge_tool_call` Tauri command |
| `src-tauri/sidecar/canvas/canvas-bridge-tool-call.mjs` | Sidecar side of `tools.invoke`, gated by `boundCanUseTool` |
| `tests/unit/lib/canvas/html-only-runtime.spec.ts` | Guard against json-render and a widget catalog returning |

## Related docs

- [ADR-007](ADR-007-custom-canvas-renderer.md): the superseded custom renderer
- [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md): canvas rendering mechanics
- [canvas-panel.md](../architecture/canvas-panel.md): canvas tools, tabs and persistence
- [canvas-bridge.md](../architecture/canvas-bridge.md): OrionBridge reference
- [tauri-security-configuration.md](../architecture/tauri-security-configuration.md): app CSP and capabilities
- [design-systems-architecture.md](../architecture/design-systems-architecture.md): brand tokens injected into artifacts
- `prompts/system-reminders/canvas-usage.md` and `prompts/skills/canvas-bridge/SKILL.md`: the agent-facing contract
