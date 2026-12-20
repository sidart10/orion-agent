> Last verified against code: **2026-11-11**.

# Canvas Rendering Architecture (modes + HTML artifacts)

The canvas is the chat-attached side panel (`DESIGN.md` §2). This doc covers how a tab's content is rendered: file-type routing to a `CanvasMode` and its renderer, and how an agent HTML artifact is wrapped and sandboxed. The tab model, the `canvas` MCP tools, the interceptor, tool panels, multiple canvases, the saved-artifact gallery and persistence are in [canvas-panel.md](../../architecture/canvas-panel.md). The `window.orion` RPC channel inside an artifact is in [canvas-bridge.md](../../architecture/canvas-bridge.md).

A canvas shows tabs of two kinds (`TabKind` in `src/types/canvas.ts`):

- **`artifact` tabs** (the default when `kind` is unset): files the user or agent opens, and HTML artifacts the agent generates. Each carries a `CanvasMode`.
- **`tool-panel` tabs**: typed functional panels (`ToolPanelType`), listed in [canvas-panel.md](../../architecture/canvas-panel.md#tool-panels).

State lives in `src/stores/canvasStore.ts`; `src/components/canvas/CanvasPanel.tsx` renders the active tab.

> **There is no schema-driven widget lane.** `WidgetSpec`, `setWidget()`, `WidgetCanvas`, `widget-catalog.ts`, `src/lib/canvas/registry/` and a `widget` mode do not exist. Agent visuals are HTML only (`prompts/system-reminders/canvas-usage.md`). Do not reintroduce a JSON widget renderer.

## The two artifact paths

| Path | Trigger | Mechanism | Renders via |
|------|---------|-----------|-------------|
| **A. File open** | FileTree click, chat file-path link, drag-drop, agent `canvas({action:"open_file"})`, agent `orion` media command | extension → `CanvasMode` (`src/lib/canvas/file-router.ts`) → `canvasStore.openFile(filePath, mode)` | mode-specific component in `CanvasPanel.tsx` |
| **B. Agent HTML artifact** | Agent calls `canvas({action:"html", html, title})` | on completion `useCanvasToolInterceptor` → `finalizeStreamingHtmlForTool`, or `openHtmlArtifact` when no stream opened a tab | `src/components/canvas/editors/HtmlPreview.tsx` in a sandboxed iframe |

## Path A: file open → CanvasMode

The `CanvasMode` union lives in **`src/types/canvas.ts`**: `document, plaintext, code, spreadsheet, pdf, htmlpreview, presentation, image, video, audio, fallback`. `VALID_CANVAS_MODES` near the top of `canvasStore.ts` mirrors it for runtime validation.

Routing (`src/lib/canvas/file-router.ts`):

- `EXTENSION_MAP` maps extension → mode. The image/video/audio sets from `media-extensions.ts` are added to it in loops after the literal map.
- `getCanvasMode(ext)` returns the mapped mode or `null`.
- `getCanvasModeOrFallback(ext)` returns the mapped mode, `null` for `DIRECT_OPEN_EXTENSIONS` (`src/lib/canvas/constants.ts`), and `'fallback'` for anything else.
- `getCanvasModeForFile(fileName)` checks `FILENAME_MODE_MAP` (Dockerfile, Makefile, `.gitignore`, `.env*`, README, LICENSE, …) first, then `getCanvasModeOrFallback`.

`canvasStore.openFile(filePath, mode)` resolves a vault-relative path to an absolute one (`resolveVaultPath`), overrides `mode` with `image`/`video`/`audio` when the extension is a media extension, reuses an existing tab for the same path, and otherwise appends a tab. Tab cap and eviction: [canvas-panel.md](../../architecture/canvas-panel.md#tab-model).

### Callers

All file-open paths converge on `canvasStore.openFile`. Do NOT add media or mode detection in only one caller.

| Caller | Entry | Mode resolver | When the resolver returns `null` |
|--------|-------|---------------|----------------------------------|
| FileTree click / context-menu Open | `src/components/context/FileTree.tsx` | `getCanvasModeOrFallback` | `revealInFinder` |
| Project file lists | `src/components/context/FilesByType.tsx`, `src/components/project/ProjectFilesView.tsx`, `ProjectDashboard.tsx`, `ProjectSettingsView.tsx` (the project's `CLAUDE.md`) | `getCanvasModeOrFallback` | `revealInFinder` |
| Chat file-path links | `src/components/chat/ClickableCode.tsx`, `ClickableText.tsx` | `getCanvasModeForFile` (includes `FILENAME_MODE_MAP`) | not opened |
| Drag-and-drop | `src/hooks/useCanvasDropZone.ts` | `getCanvasModeOrFallback` | ignored |
| Agent `canvas({action:"open_file"})` | `src/hooks/useCanvasToolInterceptor.ts` (`openFile`) | `getCanvasMode` only: no `FILENAME_MODE_MAP`, no `fallback` | ignored |
| Agent Bash `orion` media command | `useCanvasToolInterceptor.ts` (`displayLatestMediaBatch`) | none: opens each image/video path with its media mode; for audio only the last path | n/a |

The sidecar `open_file` handler (`src-tauri/sidecar/canvas/canvas-tools.mjs`) runs first: it expands `~/`, rejects relative paths and extensions outside `CANVAS_EXTENSIONS`, and logs (without rejecting) paths outside the Orion home. `CANVAS_EXTENSIONS` must stay in step with `EXTENSION_MAP`.

### Extension routing

| Category | Extensions | Mode | Renderer |
|----------|-----------|------|----------|
| Images | png, jpg, jpeg, gif, webp, bmp, ico, svg | `'image'` | `ImageArtifactPreview` (`OrionImage`) |
| Video | mp4, mov, webm, avi, mkv | `'video'` | `VideoArtifactPreview` (`OrionVideo`) |
| Audio | mp3, wav, aac, flac, ogg, m4a | `'audio'` | `AudioArtifactPreview` (`OrionAudio`) |
| HTML | html, htm | `'htmlpreview'` | `HtmlPreview` |
| Presentations | pptx | `'presentation'` | `PptxViewer` |
| Rich text | md | `'document'` | `TiptapEditor` (version history available) |
| Plain text | txt, log | `'plaintext'` | `TiptapEditor` |
| Code/config | js, jsx, ts, tsx, py, rs, go, json, toml, css, sh, bash, zsh, sql, c, cpp, h, java, rb, swift, xml, env, ini, cfg, dockerfile, yaml, yml; plus `FILENAME_MODE_MAP` | `'code'` | `CodePreview` (Shiki) |
| Spreadsheets | csv, tsv, xlsx | `'spreadsheet'` | `SpreadsheetViewer` |
| PDF | pdf | `'pdf'` | `PdfPreview` |
| Office/archives/executables | docx, doc, ppt, xls, ods, zip, tar, gz, rar, 7z, dmg, app, exe | none (`DIRECT_OPEN_EXTENSIONS`) | not opened in canvas |
| Unknown | * | `'fallback'` | `FallbackPreview` (metadata + open-in-app) |

`CanvasPanel`'s text-loading effect skips `pdf`, `fallback`, `htmlpreview`, `presentation`, `image`, `video` and `audio` (those components load their own content) and `buffer://` tabs (no backing file). Media previews resolve local paths through `resolveMediaSrc()` (`src/lib/canvas/media-url.ts`) → `convertFileSrc()`; pass raw absolute paths, not `asset://` URLs.

**To add a new file type:** add the extension in `file-router.ts` (or `media-extensions.ts`) and to `CANVAS_EXTENSIONS` in `canvas-tools.mjs`, add the `CanvasMode` to `src/types/canvas.ts` and `VALID_CANVAS_MODES` in `canvasStore.ts`, and render it in `CanvasPanel.tsx`.

## Path B: agent HTML artifacts

When a `canvas` call with `action: "html"` completes, `useCanvasToolInterceptor` commits the HTML onto the tab that a stream opened for that tool id (`finalizeStreamingHtmlForTool`), or opens a new `buffer://html-artifact-*` tab (`openHtmlArtifact`). Each artifact tab keeps its own `htmlContent`, so a second artifact does not replace the first. The streaming machine also carries a live-streaming sink (`processHtmlStream` → `beginHtmlStream` / `updateStreamingHtml`), but no sidecar module emits `toolInputDelta` (`rg -n -l toolInputDelta src-tauri/sidecar -g "!node_modules"` prints nothing), so on the Pi runtime the artifact opens in one piece when the tool call completes. The full sequence (sidecar result, lint hook, turn completion, abort rules) is in [canvas-panel.md](../../architecture/canvas-panel.md#html-artifact-pipeline).

### Rendering and sandboxing

`HtmlPreview` renders every `htmlpreview` tab in an iframe with `srcDoc` and `sandbox="allow-scripts"`. The same-origin grant is deliberately absent, so the document has an opaque origin and cannot reach the app's DOM, storage or cookies. The decision and its security boundary are recorded in [ADR-010](../../adr/ADR-010-sandboxed-html-artifact-canvas.md).

For an agent artifact (a `buffer://` tab), `wrapWithLibraryTemplate` (`src/lib/canvas/html-artifact-template.ts`) wraps an HTML fragment in a full document that:

- deletes `RTCPeerConnection` before anything else runs;
- sets a `<meta>` Content-Security-Policy: scripts from `'self'`, inline, `esm.sh`, `cdn.jsdelivr.net`, `cdnjs.cloudflare.com`, `unpkg.com`, `cdn.tailwindcss.com`; `connect-src 'self' https://*` (no `ws:`/`wss:`); `frame-src 'none'`; `object-src 'none'`;
- loads Tailwind (CDN) configured with Orion colors and fonts, Lucide, React and ReactDOM 18, Babel standalone and Recharts from `unpkg.com`, and a Google Fonts link for the template's font stacks;
- inlines Sucrase (transpiles `<script type="text/typescript">` and `text/tsx` blocks) and Comlink, both bundled at build time so the bridge works offline;
- injects the theme tokens and the active design system's brand tokens (`loadActiveArtifactBrand`, `src/lib/canvas/artifact-brand.ts`; see [design-systems-architecture.md](../../architecture/design-systems-architecture.md));
- adds the bridge bootstrap, console relay and pick-mode scripts.

While a tab is streaming, `wrapStreamingPreview` applies the same template without the bridge scripts, so a `srcDoc` reload per frame does not redo the bridge handshake. The full bridge render happens once, on finalize.

If the artifact is already a full document (the trimmed content starts with `<!DOCTYPE`, `<!doctype` or `<html`), the template is skipped: only the brand tokens are injected into its `<head>`. Such a document gets the iframe sandbox but not the template's CSP, `RTCPeerConnection` removal or bridge bootstrap. An `.html` file opened from disk is likewise not wrapped; it gets local media paths rewritten to asset URLs and a screenshot-capture responder appended.

The gallery's full-page viewer (`src/components/canvas-app/CanvasAppView.tsx`) and `src/components/gallery/ArtifactThumbnail.tsx` render saved artifacts with `wrapWithLibraryTemplate(..., { bridge: false })` and no brand, in the same `sandbox="allow-scripts"` iframe.

### The OrionBridge

On each load of the active preview iframe, `HtmlPreview.handleIframeLoad` serves `createParentEndpoint(...)` (`src/lib/canvas/bridge/index.ts`) over a private `MessageChannel` with Comlink; inside a wrapped artifact the bootstrap exposes it as `window.orion`. In the shipped canvas `resolveMedia` works, `state.load` and `events.on` work when the canvas has a conversation id and an active tab, `vault.list` returns no items, `vault.readMedia` fails for lack of a filesystem dependency, and of the `DEFAULT_DENY` methods only `selection.select` is approved (during selector pick mode); `tools.invoke` and `vault.proposeWrite` return `notImplemented`. The handshake, the method inventory, the approval policy and the hostile-artifact analysis are in [canvas-bridge.md](../../architecture/canvas-bridge.md). The agent-facing contract is `prompts/skills/canvas-bridge/SKILL.md`.

## Anti-patterns

- **DON'T** build a schema/JSON widget renderer for agent output: agent visuals are `canvas({action:"html"})` artifacts.
- **DON'T** add file-open or media detection in only one caller: route through `canvasStore.openFile()`.
- **DON'T** add `allow-same-origin` to an artifact iframe: every parent call goes through the bridge.
- The canvas is a chat-attached side panel, never a standalone workspace (`DESIGN.md` §2).

## Related docs

- [canvas-panel.md](../../architecture/canvas-panel.md): canvas MCP tools, interceptor, tab model, tool panels, gallery, persistence
- [canvas-bridge.md](../../architecture/canvas-bridge.md): the `window.orion` RPC channel and its security posture
- [ADR-010](../../adr/ADR-010-sandboxed-html-artifact-canvas.md): why agent visuals are sandboxed HTML
- [design-systems-architecture.md](../../architecture/design-systems-architecture.md): brand tokens injected into artifacts and the anti-slop lint hook
- [app-shell-layout.md](app-shell-layout.md): where the canvas sits in the window and how it resizes
- [markdown-rendering.md](markdown-rendering.md): read-only markdown and code rendering outside the canvas
- [icons.md](icons.md): icon sources, including Lucide inside artifacts
