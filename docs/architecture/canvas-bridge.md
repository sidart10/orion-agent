> Last verified against code: **2026-11-11**.

# Canvas bridge

The canvas bridge (OrionBridge) is the RPC channel between an HTML artifact running in the canvas iframe and the Orion app. This doc covers the handshake, every bridge method and what it can reach, how calls are authorised and validated, the Rust and sidecar path behind `tools.invoke`, and what a hostile artifact can and cannot do. Read it before you add a bridge method, wire a new dependency into the endpoint, or change the iframe attributes. How the artifact HTML is wrapped and rendered (template, libraries, streaming) is in [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md). How a canvas tool call becomes the tab that hosts the iframe is in [canvas-panel.md](canvas-panel.md). The user-owned-seam rule that `vault.proposeWrite` follows is in [ai-with-you-gate.md](../design/reference/ai-with-you-gate.md). The decision record is [ADR-010](../adr/ADR-010-sandboxed-html-artifact-canvas.md). The app-wide CSP and asset-protocol scope are in [tauri-security-configuration.md](tauri-security-configuration.md). The tool permission flow that `tools.invoke` hands off to is in `docs/architecture/sdk-sandbox-and-permissions.md`.

## Parties and channels

| Party | Code | Trust |
|---|---|---|
| Artifact document | HTML in the iframe's `srcDoc`, wrapped by `src/lib/canvas/html-artifact-template.ts` | Untrusted. Written by the model or read from a vault file. |
| Child bootstrap | `ORION_BRIDGE_BOOTSTRAP` in `src/lib/canvas/html-artifact-template.ts` | Runs in the same window as the artifact, so it has the artifact's authority and no more. |
| Parent endpoint | `createParentEndpoint` in `src/lib/canvas/bridge/index.ts`, served by `HtmlPreview.handleIframeLoad` in `src/components/canvas/editors/HtmlPreview.tsx` | Trusted. Every input is re-validated here. |
| Rust command | `canvas_bridge_tool_call` in `src-tauri/src/commands/canvas_bridge.rs` | Trusted. Reachable only from the renderer, not from the bridge as shipped (see `tools.invoke`). |
| Sidecar handler | `handleCanvasBridgeToolCall` in `src-tauri/sidecar/canvas/canvas-bridge-tool-call.mjs` | Trusted. Asks the active query's `boundCanUseTool` for a decision. |

The bridge uses one private `MessagePort` per iframe load, wrapped by Comlink on both sides. The parent uses the `comlink` npm package. The child uses the copy inlined from `src/lib/canvas/comlink-bundle.generated.ts`, which `npm run generate:comlink-bundle` regenerates. No CDN is involved in the bridge itself.

## Which iframes get a bridge

Only `HtmlPreview` creates an endpoint. Every artifact iframe carries `sandbox="allow-scripts"` and nothing else.

| Surface | File | Bridge |
|---|---|---|
| Canvas HTML preview, active viewport | `src/components/canvas/editors/HtmlPreview.tsx` | Yes, on every `onLoad` of the active iframe |
| Canvas HTML preview, passive compare viewports | same file, `renderPreviewFrame` | No (`onLoad` is set only when `active`) |
| Gallery full-page viewer | `src/components/canvas-app/CanvasAppView.tsx` | No (`wrapWithLibraryTemplate(..., { bridge: false })`, no handshake) |
| Gallery thumbnail | `src/components/gallery/ArtifactThumbnail.tsx` | No |
| Library HTML file preview | `src/components/library/FilePreview.tsx` | No |

Regenerate the list of sandboxed iframes with `rg -n 'sandbox=' src/components`. `LocalhostBrowserPanel.tsx` also appears there; it is the localhost browser, uses a wider sandbox, and has no bridge.

## Handshake

1. The active preview iframe fires `onLoad`. `handleIframeLoad` calls `teardownBridge`, which closes the previous `port1` and clears the previous event emitter.
2. It creates a `MessageChannel` and a fresh `createEventEmitter()`.
3. It builds the endpoint with `createParentEndpoint(buildBridgeDeps(conversationId, activeTabId, emitter))` and serves it with `Comlink.expose(parentBridge, channel.port1)`.
4. It posts `{ type: 'orion:comlink-port' }` to that iframe's `contentWindow` with target origin `'*'`, transferring `port2`. A throw here tears the bridge down again.
5. Inside the iframe, the bootstrap ignores any `message` event whose `event.source !== window.parent`, whose `data.type` is not `'orion:comlink-port'`, or that carries no port. On the first valid message it removes its listener, sets `window.orion = window.Comlink.wrap(port)`, starts the port, and dispatches an `orion:ready` event.
6. On unmount, `HtmlPreview` runs `teardownBridge` again, so a closed iframe leaves no live endpoint.

The parent never accepts an inbound port request. It only pushes a port to the `contentWindow` of the iframe it rendered.

Contract details that matter for security:

- The parent posts the handshake on every load of the active iframe, whatever the document is. A streaming partial (`wrapStreamingPreview`), a full HTML document (which skips the template) and an `.html` file opened from disk all lack the bootstrap, but any script in them that listens for `orion:comlink-port` receives `port2` and the same endpoint.
- A load caused by the artifact navigating its own iframe also fires `onLoad`, so the new document gets the port too. The `sandbox` attribute does not stop a frame from navigating itself; which URLs can load in the frame is set by the app CSP `frame-src` in `src-tauri/tauri.conf.json`.
- The `event.source` check stops other windows from injecting a port. It does not separate the bootstrap from the artifact: both run in one window, so artifact code can read or replace `window.orion`.

## Endpoint construction

`createParentEndpoint(deps)` makes each method live or a stub according to the deps it gets. A stub resolves to `{ ok: false, error: { code: 'notImplemented', ... } }`.

| Method group | Live when | Supplied by `HtmlPreview.buildBridgeDeps` |
|---|---|---|
| `resolveMedia`, `vault.list`, `vault.readMedia` | any deps object | Always: `vaultRoot = getOrionRoot()`, `listMedia` that returns `[]`, no `fs` |
| `state.save`, `state.load`, `events.emit`, `events.on`, `selection.select` | `sessionId` and `artifactId` are both strings (`hasStateContext`) | Only when `canvasStore.conversationId` and `canvasStore.activeTabId` are both non-null |
| `tools.invoke` | state context plus `invokeToolFn` | Never: no `invokeToolFn` is passed |
| `vault.proposeWrite` | state context plus `enqueueWriteProposal` | Never: no `enqueueWriteProposal` is passed |

`createParentEndpoint` returns a plain object literal whose methods are arrow functions created in the app renderer. `Comlink.expose` serves that whole object, not a list of method names (see Comlink's raw surface below).

With state context, `buildBridgeDeps` also passes the parent-owned `eventEmitter`, `onConsoleEvent` (to `canvasStore.appendConsoleEntry`), `onSelectionEvent` (to `canvasStore.recordSelection`) and `requestApproval`. Without state context it passes only the read-only deps and `onConsoleEvent`. If either coordinate is missing it falls back to read-only rather than building a state key from an unstable id.

Confirm the unwired seams with `rg -n "canvasBridgeToolCall\(|invokeToolFn:|enqueueWriteProposal:" src`. Today the only hits are the definitions and the bridge's own plumbing.

## Method inventory

The policy lists are `DEFAULT_ALLOW` and `DEFAULT_DENY` in `src/lib/canvas/bridge/policy.ts` (print them with `rg -n -A 7 "export const DEFAULT_(ALLOW|DENY)" src/lib/canvas/bridge/policy.ts`). Input and output schemas are in `src/lib/canvas/bridge/schemas.ts`.

| Method | Policy | Input gate | What it reaches | Behaviour in the shipped canvas |
|---|---|---|---|---|
| `resolveMedia({ path })` | allow | `SafePathSchema`, then `assertWithinRoot` against `<vaultRoot>/Resources/media` | Builds `http://asset.localhost/` + `encodeURIComponent(absolutePath)` with `buildAssetUrl`. No filesystem access, no existence check. | Live |
| `vault.list({ category, query?, limit? })` | allow | `category` enum, `query` up to 2048 chars, `limit` 1 to 500 | The injected `listMedia` | Live, always returns `items: []` |
| `vault.readMedia({ path })` | allow | `SafePathSchema`, then `assertWithinRoot` | Injected `fs.stat` and `fs.readFile`; rejects files over `MAX_READ_MEDIA_BYTES` (5 MB); returns an asset URL, MIME type and size, never the bytes | Returns `internal` ("no filesystem dependency injected") because the renderer passes no `fs` |
| `state.load({ key })` | allow | `StateKeySchema` | IndexedDB, key rewritten by `scopeStateKey` | Live with state context |
| `events.on({ name }, handler)` | allow | `EventNameSchema`; `handler` must be a function | Registers the handler on this endpoint's emitter; returns `sub-<name>-<n>` | Live with state context |
| `state.save({ key, value })` | deny | `StateKeySchema`; `value` JSON, serialized length up to 1,000,000 | IndexedDB, scoped key; the store also caps values at `MAX_STATE_VALUE_BYTES` (5 MB) | Rejected: `requestApproval` refuses it |
| `events.emit({ name, payload? })` | deny | `EventNameSchema`; `payload` JSON | Fans out on the endpoint emitter; `console` calls `onConsoleEvent`, `selection` calls `onSelectionEvent` | Rejected: `requestApproval` refuses it |
| `selection.select(payload)` | deny | `selector` up to 2048 chars, string maps, optional `sourceFile` (`SafePathSchema`), `textContent` up to 2048 chars | `canvasStore.recordSelection`, which sets `lastSelection` and turns pick mode off | Approved only during selector pick mode (see below) |
| `tools.invoke({ name, args? })` | deny, keyed per tool name | `ToolNameSchema`; `args` a JSON object | `invokeToolFn` (the `canvas_bridge_tool_call` round-trip) | `notImplemented` |
| `vault.proposeWrite({ path, contents, summary? })` | deny | `SafePathSchema`; `contents` up to 5 MB; `summary` up to 2048 chars | `enqueueWriteProposal` only; never a filesystem write | `notImplemented` |

"Live with state context" and the rejected rows assume `HtmlPreview` had both a conversation id and an active tab id at load. Without them, every state, event and selection method returns `notImplemented` instead.

A method name in neither list is treated as deny by `requiresApproval`.

## Authorisation

`enforcePolicy(method, deps, toolName?)` in `policy.ts` runs at the top of every handler:

1. If `requiresApproval` returns false, the call proceeds. That happens for `DEFAULT_ALLOW` methods and for a cache key already approved in this session.
2. If `deps.requestApproval` is not a function, it throws `PermissionDeniedError` (fail closed).
3. Otherwise it awaits `requestApproval({ method, sessionId, toolName })`. A throw or a `false` result throws `PermissionDeniedError`. A `true` result calls `cacheApproval` and the call proceeds.

Every handler calls `enforcePolicy` before parsing its input, except `tools.invoke`, which parses first so the validated tool name keys the approval.

The approval cache is the module-level `sessionApprovals` map in `policy.ts`:

- It is keyed by `sessionId`, which `HtmlPreview` sets to `canvasStore.conversationId`. It is not keyed by artifact or iframe load.
- The cache key is `${method}:${toolName ?? ''}`. Only `tools.invoke` passes a tool name, so approving one tool does not approve another.
- Only `resetApprovalsForTests` clears it. In the app an approval lasts until the renderer reloads.

The shipped `requestApproval` in `HtmlPreview.buildBridgeDeps` returns `true` only for `selection.select`, and only while `pickModeActive` is true and `visualAnnotation` is active on an `htmlpreview` surface with mark kind `selector`. It returns `false` for every other method. So, in the shipped canvas, `state.save` and `events.emit` always reject with `PermissionDeniedError`. That includes the template's console relay, which swallows the rejection, so `onConsoleEvent` is not reached (see State and event isolation for its call shape). There is no approval dialog: `requestApproval` decides from canvas state without asking the user.

`tools.invoke` would face two gates if it were wired: this bridge policy, then the sidecar's `boundCanUseTool`. The bridge gate never replaces the sidecar decision.

## Validation and error contract

Every handler parses its input with the method's Zod schema and parses its own return value with the output schema before returning.

| Primitive | Rejects |
|---|---|
| `SafePathSchema` | empty, over 2048 chars, NUL bytes, any `..` path segment, leading `/`, drive-absolute (`C:\`), UNC (`\\`), any `scheme://` prefix |
| `StateKeySchema` | empty, over 256 chars, anything outside `[A-Za-z0-9_.-]`, `..` |
| `EventNameSchema` | empty, over 128 chars, not matching `^[A-Za-z][A-Za-z0-9_.:-]*$` |
| `ToolNameSchema` | empty, over 256 chars, not matching `^[A-Za-z0-9_:.-]+$` |

Path inputs pass a second check after the schema: `assertWithinRoot` resolves the path with the browser-safe `src/lib/canvas/bridge/browser-path.ts` and returns `denied` if the result is not the media root or inside it.

Outcomes the iframe can see:

| Outcome | How it arrives |
|---|---|
| Success | `{ ok: true, ... }` |
| `invalidInput`, `denied`, `notFound`, `internal`, `notImplemented` | Resolved `{ ok: false, error: { code, message } }` (`BridgeErrorSchema`, message up to 2048 chars) |
| Policy refusal | The promise rejects with `PermissionDeniedError`; it is not a `BridgeError` |
| Output schema failure | The `.parse` call throws, so the promise rejects |

Code that calls `window.orion` must therefore handle both `ok: false` and a rejected promise.

## State and event isolation

- `scopeStateKey` rewrites every key to `canvas:{sessionId}:{artifactId}:{key}` before it reaches the store. One artifact cannot name another artifact's keys.
- The store is IndexedDB through `idb`: database `canvas-bridge`, object store `canvas-bridge-state`, version 1 (`src/lib/canvas/bridge/state-store.ts`). It lives in the app renderer's storage, not the iframe's.
- Each `createParentEndpoint` call gets its own emitter (`src/lib/canvas/bridge/event-emitter.ts`). `HtmlPreview` creates one per iframe load and clears it on teardown, so events never cross artifacts or reloads.
- The parent emits one event into the iframe: `pick-mode`. An effect in `HtmlPreview` checks `listenerCount('pick-mode')` every 50 ms, up to 20 attempts, and emits only once a listener exists; otherwise it stops without emitting.
- The endpoint methods take one object argument (`events.on({ name }, handler)`, `events.emit({ name, payload })`). The template scripts call them with a bare string first: `ORION_PICK_MODE` calls `window.orion.events.on('pick-mode', fn)` with an unwrapped function (not `Comlink.proxy`), and `ORION_CONSOLE_RELAY` calls `window.orion.events.emit('console', payload)`. The `events.on` call never reaches the parent: Comlink posts an unmarked function as a raw value, structured clone cannot copy a function, and the `postMessage` inside Comlink's request promise turns that into a rejected promise. The surrounding `try/catch` only catches synchronous throws, so the rejection is unhandled in the iframe. The `events.emit` call does reach the parent, is refused by policy, and the relay swallows the rejection; even with approval, the string input would fail `EventsEmitInputSchema` with `invalidInput`. As shipped, no `pick-mode` listener registers through the template and the parent's pick-mode push never fires.

## `tools.invoke` round-trip

This path is built and tested but has no production caller: `HtmlPreview` passes no `invokeToolFn`. When a caller supplies `canvasBridgeToolCall` from `src/lib/ipc/canvas-bridge.ts`, the sequence is:

1. The bridge handler parses `{ name, args }`, runs `enforcePolicy('tools.invoke', deps, name)`, then calls `invokeToolFn({ tool, args, sessionId, conversationId })`. `conversationId` defaults to `sessionId`.
2. `canvasBridgeToolCall` parses the envelope with `CanvasBridgeToolCallInputSchema` and calls `invoke('canvas_bridge_tool_call', ...)`.
3. `canvas_bridge_tool_call` creates a UUID request id and sends `SidecarCommand::CanvasBridgeToolCall` (`src-tauri/src/sidecar/types.rs`, tag `canvasBridgeToolCall`) through `sidecar_registry.send_command_with_response(conversation_id, ...)` with a 300-second timeout. The registry calls `get_or_spawn(conversation_id)` first, so a missing sidecar is spawned.
4. `sdk-runner.mjs` dispatches `canvasBridgeToolCall` to `handleCanvasBridgeToolCall`.
5. The handler looks up `_activeBridgeCanUseTool.get(conversationId)`. `query/handler.mjs` registers the query's `boundCanUseTool` there with `registerBridgeCanUseTool(conversationId, boundCanUseTool)` and removes it in the query's `finally` with `unregisterBridgeCanUseTool(conversationId)`. A bridge call outside a running query therefore misses.
6. The handler emits `canvasBridgeToolResult`:
   - miss: `ok: false`, `code: 'no_active_canusetool'`;
   - `behavior: 'allow'`: `ok: true`, `result: { approved: true, updatedInput }`;
   - any other decision: `ok: false`, `code: 'denied'`, with the decision message;
   - a throw: `ok: false`, `code: 'internal'`.
7. `registry/routing.rs` matches `SidecarEvent::CanvasBridgeToolResult`, routes it to the waiting request with `route_response`, and does not emit it to the window. A result with no waiter is logged and dropped.
8. The command returns `result` (or `null`) on `ok: true`, otherwise `Err("[<code>] <message>")`. A spawn, transport or timeout failure returns `Err("canvas bridge tool call failed: ...")`, and a response that does not decode as `canvasBridgeToolResult` returns the serde error text.
9. The bridge handler maps a rejection whose message matches `/\bden(y|ied|ial)\b/i` to `denied` and anything else, including the lookup miss, to `internal`.

The sidecar handler only asks `boundCanUseTool` for a decision. It does not run the tool. A successful `tools.invoke` returns the approval and the possibly rewritten input, not a tool result.

## `vault.proposeWrite`

When wired, the handler calls `enqueueWriteProposal` and nothing else. In `src/stores/canvasStore.ts` that action appends a `pendingWrites` entry and opens the `diff` tool panel. The only write is `canvasStore.applyProposal`, which runs only from a user click (Approve in `DiffApprovalPanel`, the `diff` tool panel; `VaultWritePreviewPanel.tsx` exists but nothing renders it) and writes through `writeCanvasFile` after resolving the path against the vault root. The bridge never calls it. `HtmlPreview` does not wire this seam today, so the method returns `notImplemented`.

## The capture side channel

Screenshot capture is a separate raw `postMessage` protocol, not a bridge method. `captureVisualAnnotationElementPng` in `src/lib/canvas/visual-annotation-capture.ts` first tries the native `canvas_capture_screen_region` command (macOS `screencapture`) and falls back to `captureIframeSelfPng` when that throws. `captureIframeSelfPng` posts `orion:capture-request` with a random `id` to the iframe. The responder from `getCaptureResponderHtml` (in the bridge-enabled template only, so not in streaming partials or full-document artifacts, and appended to `.html` files opened from disk) rasterizes the document with `html-to-image` loaded from unpkg and replies with `orion:capture-response`. The parent listener matches on `type` and `id` and does not check `event.source`. It accepts any PNG data URL with a non-empty decoded body and passes it to `canvas_capture_screenshot` (`src-tauri/src/commands/canvas_capture.rs`), which requires the `data:image/png;base64,` prefix, decodes it, and writes it to `orion-screenshot-{pid}-{ts}.png` in the OS temp directory. The visual-annotation paths in `HtmlPreview.tsx`, `HtmlPreviewAnnotationLayer.tsx` and `CanvasPanel.tsx` can reach it through `captureVisualAnnotationElementPng`.

## What a hostile artifact can and cannot do

### Comlink's raw surface

The method inventory is the surface the code intends, not the full surface Comlink serves. Comlink's `expose` handler (visible in the inlined copy in `src/lib/canvas/comlink-bundle.generated.ts`, built from the same `comlink` package the parent imports) accepts `GET`, `SET`, `APPLY`, `CONSTRUCT`, `ENDPOINT` and `RELEASE` messages. It resolves the message's `path` against the exposed object with plain property access (`path.reduce((obj, prop) => obj[prop], exposed)`) and has no allow-list of names or own-property check. `CONSTRUCT` returns a new Comlink proxy for whatever it constructs.

So a caller holding `port2` can address any property reachable from the endpoint object, for example `resolveMedia.constructor` (the app renderer's `Function` constructor) or `state.__proto__` (the renderer's `Object.prototype`), and `SET` writes along such paths. A constructed function runs in the app renderer, whose CSP `script-src` in `src-tauri/tauri.conf.json` includes `'unsafe-eval'`. Code running there has the main window's authority, including its Tauri IPC (see [tauri-security-configuration.md](tauri-security-configuration.md)). Nothing in `createParentEndpoint` or `HtmlPreview` narrows this today, and no test in the Tests table exercises it. Treat every "Cannot" below as holding for the ten methods only.

### Through the ten methods, as shipped

| Can | Cannot |
|---|---|
| Get asset URLs for paths under `<vaultRoot>/Resources/media` with `resolveMedia` | Name a path outside that root: the schema and `assertWithinRoot` reject it |
| Call `vault.list` (always empty) and `vault.readMedia` (always `internal`) | Read file bytes through the bridge |
| Read its own scoped state with `state.load` | Read another artifact's state, or write any state (`state.save` is refused) |
| Subscribe to events on its own emitter | Emit events to the parent (`events.emit` is refused) |
| Send a selection payload while the user has selector pick mode armed | Run a tool, stage a vault write, or reach a Tauri command through any of the ten methods |
| Send a selection payload with no pick mode armed, once a selection has been approved earlier in the same conversation (the approval is cached per `sessionId`) | Bypass schema validation on that payload |

A recorded selection becomes `canvasStore.lastSelection`. `ChatInput` shows it as a `CanvasSelectionChip` with a dismiss control and prepends `buildSelectionContextBlock(lastSelection)` to the next message the user sends. `useVisualAnnotationSubmit` also feeds it into the visual-annotation handoff. Selection text therefore reaches the model as context.

Outside the bridge, the iframe's limits come from the sandbox attribute, the template's CSP meta tag and `RTCPeerConnection` removal (wrapped artifacts only; see [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md)) and the app CSP and asset-protocol scope in `src-tauri/tauri.conf.json` (see [tauri-security-configuration.md](tauri-security-configuration.md)).

## Changing the bridge safely

- **Adding a method.** Add the schema pair to `schemas.ts`, the type to `types.ts`, the handler to `handlers.ts` with `enforcePolicy` at the top, and the name to exactly one of `DEFAULT_ALLOW` or `DEFAULT_DENY`. `tests/unit/lib/canvas/bridge/policy.spec.ts` pins both lists exactly, so it must change in the same commit. A method left out of both lists is still denied by `requiresApproval`. Update `prompts/skills/canvas-bridge/SKILL.md` in the same change, quoting the real signature (see [prompt-source-parity.md](prompt-source-parity.md)).
- **Allow-listing.** Put a method in `DEFAULT_ALLOW` only if it changes nothing the user owns and cannot read outside the artifact's scope. An allow-listed method never reaches `requestApproval`.
- **Wiring `invokeToolFn` or `enqueueWriteProposal`.** Both stay unreachable until `requestApproval` returns `true` for them. If you widen `requestApproval`, remember that approvals are cached for the whole conversation, not per artifact.
- **Iframe attributes.** Keep `sandbox="allow-scripts"`. Adding `allow-same-origin` lets artifact code reach the app's DOM and storage directly and makes the bridge irrelevant.
- **Handshake.** Keep the parent as the only side that creates and transfers a port, and keep the `event.source === window.parent` check in the bootstrap. Tear down `port1` and the emitter on every reload; a leaked port keeps an endpoint answering a document that is gone.
- **Exposed object.** Anything reachable by property path from the object passed to `Comlink.expose` is callable from the iframe (see Comlink's raw surface). A new method, dependency or field on that object widens the surface by more than its own name.
- **Comlink bump.** Run `npm run generate:comlink-bundle` so the child copy matches the parent's `comlink` version.
- **`tools.invoke` keys.** `handler.mjs` registers and unregisters under `conversationId` (`options.conversationId || id`), and the renderer must send the same key. A mismatch makes every call miss.

## Tests

| Test | Pins |
|---|---|
| `tests/unit/lib/canvas/bridge/policy.spec.ts` | List coverage, per-session and per-tool caching, fail-closed |
| `tests/unit/lib/canvas/bridge/wiring.spec.ts` | Comlink round-trip, teardown, bootstrap rejects a non-parent handshake |
| `tests/unit/lib/canvas/bridge/htmlpreview-wiring.spec.ts` | Liveness by deps, per-artifact state isolation |
| `tests/unit/lib/canvas/bridge/handlers-*.spec.ts`, `schemas.spec.ts`, `state-store.spec.ts`, `propose-write.spec.ts` | Handler, schema and store behaviour |
| `tests/integration/canvas/bridge.spec.ts` | Every method over a real Comlink channel, including `tools.invoke` against a bound `canUseTool` |
| `tests/integration/canvas/bridge-canusetool-parity.spec.ts`, `bridge-canusetool-race.spec.ts` | Sidecar `boundCanUseTool` identity and lifecycle |
| `tests/security/canvas/bridge-adversarial.spec.ts` | Adversarial inputs. No Vitest project in `vitest.config.ts` includes `tests/security/**`, so `npx vitest run` does not run it. |

## Key files

| Path | Owns |
|---|---|
| `src/lib/canvas/bridge/index.ts` | `createParentEndpoint`, `ParentEndpointDeps`, liveness rules |
| `src/lib/canvas/bridge/policy.ts` | Allow and deny lists, approval cache, `enforcePolicy`, `PermissionDeniedError` |
| `src/lib/canvas/bridge/handlers.ts` | All ten handlers, `assertWithinRoot`, `buildAssetUrl`, `scopeStateKey` |
| `src/lib/canvas/bridge/schemas.ts` | Input and output schemas, `BridgeErrorSchema` |
| `src/lib/canvas/bridge/types.ts` | `OrionBridge` interface |
| `src/lib/canvas/bridge/state-store.ts` | IndexedDB state store |
| `src/lib/canvas/bridge/event-emitter.ts` | Per-endpoint emitter |
| `src/lib/canvas/bridge/browser-path.ts` | Path math without Node builtins |
| `src/components/canvas/editors/HtmlPreview.tsx` | Iframe, sandbox attribute, handshake, `buildBridgeDeps`, `requestApproval` |
| `src/lib/canvas/html-artifact-template.ts` | Child bootstrap, console relay, pick mode, capture responder |
| `src/lib/ipc/canvas-bridge.ts` | `canvasBridgeToolCall` IPC wrapper |
| `src-tauri/src/commands/canvas_bridge.rs` | `canvas_bridge_tool_call` command |
| `src-tauri/sidecar/canvas/canvas-bridge-tool-call.mjs` | `boundCanUseTool` registry and `handleCanvasBridgeToolCall` |
| `src/lib/canvas/visual-annotation-capture.ts`, `src-tauri/src/commands/canvas_capture.rs` | Capture side channel |
| `prompts/skills/canvas-bridge/SKILL.md` | The contract the agent is taught |

## Related docs

- [canvas-widget-rendering.md](../design/reference/canvas-widget-rendering.md): artifact template, streaming and rendering
- [canvas-panel.md](canvas-panel.md): the canvas panel, its tabs and the `canvas` MCP tools
- [ai-with-you-gate.md](../design/reference/ai-with-you-gate.md): the user-owned seam behind `vault.proposeWrite`
- [ADR-010](../adr/ADR-010-sandboxed-html-artifact-canvas.md): why artifacts render in a sandboxed iframe
- [tauri-security-configuration.md](tauri-security-configuration.md): app CSP and asset-protocol scope
- `docs/architecture/sdk-sandbox-and-permissions.md`: the `canUseTool` permission flow
- [prompt-source-parity.md](prompt-source-parity.md): keeping `SKILL.md` in step with the code
