/**
 * HtmlPreview - Sandboxed iframe renderer for HTML files
 *
 * Reads the HTML file via Tauri's filesystem API and renders it in a
 * sandboxed iframe using srcdoc. This avoids asset protocol cross-origin
 * issues that can prevent onLoad from firing.
 */

'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { readTextFile } from '@tauri-apps/plugin-fs';
import { openPath } from '@tauri-apps/plugin-opener';
import { convertFileSrc } from '@tauri-apps/api/core';
import { ExternalLink, RefreshCw, Loader2, AlertTriangle } from 'lucide-react';
import * as Comlink from 'comlink';
import { Button } from '@/components/ui';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { logger } from '@/lib/logger';
import { getOrionRoot } from '@/lib/path-service';
import { useCanvasStore, isBufferPath, type ConsoleEntry } from '@/stores/canvasStore';
import { useThemeStore } from '@/stores/themeStore';
import {
  wrapWithLibraryTemplate,
  wrapStreamingPreview,
  getCaptureResponderHtml,
  type CanvasArtifactBrand,
} from '@/lib/canvas/html-artifact-template';
import { loadActiveArtifactBrand } from '@/lib/canvas/artifact-brand';
import {
  createParentEndpoint,
  createEventEmitter,
  createFilteredBridgeEndpoint,
} from '@/lib/canvas/bridge';
import { useProjectDir } from '@/hooks/useProjectDir';
import { cn } from '@/lib/utils';
import { captureVisualAnnotationElementPng } from '@/lib/canvas/visual-annotation-capture';
import { captureHtmlPreviewAnnotationSnapshot } from '@/lib/canvas/visual-annotation';
import type {
  ParentEndpointDeps,
  RawMediaItem,
  EventEmitter,
  SelectionSelectInput,
  ApprovalRequestFn,
} from '@/lib/canvas/bridge';
import { CanvasToolbar } from '@/components/canvas/CanvasToolbar';
import { HtmlPreviewAnnotationLayer } from '@/components/canvas/annotation/HtmlPreviewAnnotationLayer';

/**
 * Handshake message the parent posts to the iframe to transfer the Comlink port.
 * Must match the `data.type` the child bootstrap in html-artifact-template.ts
 * listens for. The transferred MessagePort is a private channel; only the iframe
 * that receives this message can talk to the parent OrionBridge.
 */
const BRIDGE_HANDSHAKE_TYPE = 'orion:comlink-port';

const HTML_PREVIEW_ZOOM_LEVELS = [1, 1.25, 1.5, 2] as const;

function fileNameFromPath(path: string): string {
  return path.split('/').filter(Boolean).pop() || 'HTML file';
}

function getHtmlLoadErrorCopy(error: string, filePath: string) {
  const isMissingFile = /no such file|not found|os error 2/i.test(error);
  const fileName = fileNameFromPath(filePath);

  return {
    title: isMissingFile ? 'HTML file not found' : 'Could not open HTML preview',
    description: isMissingFile
      ? `${fileName} is not at the path this link opened.`
      : 'The preview could not read this HTML file from disk.',
    detail: `Path: ${filePath}\nError: ${error}`,
  };
}

/**
 * Build the OrionBridge dependencies wired into the live endpoint (IMPL-019a
 * read-only + IMPL-019b state/events).
 *
 * `createParentEndpoint(deps)` scales method liveness to the deps supplied:
 *   - The 3 READ-ONLY handlers (resolveMedia, vault.list, vault.readMedia) are
 *     LIVE whenever `vaultRoot` + `listMedia` are present (always, below).
 *   - The 2 STATE handlers (state.save, state.load) + 2 EVENT handlers
 *     (events.emit, events.on) go LIVE only when `sessionId` + `artifactId` are
 *     BOTH non-empty strings (the `hasStateContext` gate). The factory then
 *     internally constructs the IndexedDB-backed StateStore (createStateStore)
 *     and the per-endpoint in-memory EventEmitter (createEventEmitter) — the
 *     caller does NOT pass those instances. State keys are scoped per
 *     `canvas:{sessionId}:{artifactId}:{userKey}` (scopeStateKey, handlers.ts),
 *     so one artifact can never read another's state.
 *   - selection.select is live with state context; tools.invoke and
 *     vault.proposeWrite stay `notImplemented` because no invokeToolFn /
 *     enqueueWriteProposal is passed.
 *
 * SCOPING-COORDINATE SOURCING (no-fabrication, AI-WITH-YOU):
 *   - `sessionId`   ← canvasStore.conversationId, the canvas-native per-session
 *     scoping coordinate (set by CanvasPanel from the active session's
 *     conversationId). It is `null` before a session is bound.
 *   - `artifactId`  ← the active canvas tab's stable id (TabState.id). Distinct
 *     open artifacts get distinct tab ids, so this is the correct per-artifact
 *     scope key. It is `null` when no tab is active.
 *   When EITHER coordinate is absent, we deliberately fall back to read-only
 *   deps so state/events remain `notImplemented` rather than building a scope
 *   key from a fabricated/unstable id — a wrong key would corrupt cross-artifact
 *   isolation. Live state requires a real, stable (session, artifact) pair.
 *
 * - `vaultRoot`  — the active vault root, resolved by getOrionRoot() (same
 *   primitive resolveLocalMediaSrcs uses). resolveMedia builds a byte-identical
 *   asset URL (FIND-012) from a vault-relative media path under this root.
 * - `listMedia`  — the renderer has no per-directory media-enumeration IPC yet,
 *   so this returns an empty list rather than fabricating one (AI-WITH-YOU /
 *   no-fabrication). A full listing path is a separate task; the handler still
 *   validates input through the IMPL-019a Zod gate.
 * - `fs` is omitted — vault.readMedia (node:fs-backed) is not reachable from the
 *   renderer; it returns its handler's filesystem error. Only resolveMedia must
 *   round-trip end-to-end per this task's definition of done.
 */
function buildBridgeDeps(
  sessionId: string | null,
  artifactId: string | null,
  eventEmitter: EventEmitter,
): ParentEndpointDeps | Pick<ParentEndpointDeps, 'vaultRoot' | 'listMedia' | 'onConsoleEvent'> {
  // IMPL-024 DevTools console relay (FIND-015): the parent endpoint IS the
  // consumer. When the iframe calls `window.orion.events.emit('console', entry)`,
  // the IMPL-019b events.emit handler invokes this callback directly — NO
  // parent-side `events.on('console', …)` subscription. We read the store action
  // imperatively (getState) so the dep is independent of React render lifecycle;
  // the action reference is stable across the store's lifetime. Each relayed
  // entry is pushed into canvasStore.consoleBuffer (500-entry LRU cap).
  const onConsoleEvent = (payload: unknown): void => {
    const entry = payload as ConsoleEntry;
    // Defensive: a malformed payload (no level/args) is dropped rather than
    // polluting the panel — the iframe producer always sends the right shape.
    if (
      entry &&
      typeof entry.level === 'string' &&
      Array.isArray(entry.args) &&
      typeof entry.ts === 'number'
    ) {
      useCanvasStore.getState().appendConsoleEntry(entry);
    }
  };
  // IMPL-025 visual editor (FIND-016): the parent endpoint IS the consumer of
  // the iframe's `window.orion.selection.select(payload)` call. IMPL-019c's
  // selection.select handler invokes this callback DIRECTLY with the validated
  // SelectionSelectInput — NO parent-side `events.on('selection', …)`
  // subscription (selection.select is a parent endpoint METHOD called by the
  // child, not an event channel). Mirrors the onConsoleEvent wiring above: read
  // the store action imperatively so it is render-lifecycle independent.
  const onSelectionEvent = (payload: SelectionSelectInput): void => {
    useCanvasStore.getState().recordSelection(payload);
  };
  const requestApproval: ApprovalRequestFn = async ({ method }) => {
    if (method !== 'selection.select') return false;
    const state = useCanvasStore.getState();
    return (
      state.pickModeActive === true &&
      state.visualAnnotation.status === 'active' &&
      state.visualAnnotation.surface.kind === 'htmlpreview' &&
      state.visualAnnotation.markKind === 'selector'
    );
  };

  const readOnly = {
    vaultRoot: getOrionRoot(),
    listMedia: async (): Promise<RawMediaItem[]> => [],
    onConsoleEvent,
  };
  // Live state/events require BOTH a stable session id AND a stable artifact id.
  // Without either, return read-only deps (console relay still wired) so
  // state/events stay notImplemented (never fabricate a scope key — that would
  // break cross-artifact isolation). When live, we ALSO pass the parent-owned
  // `eventEmitter` so the parent retains a handle to the SAME per-endpoint
  // emitter the iframe subscribes to via `events.on('pick-mode')` — letting
  // HtmlPreview push the pick-mode toggle into the iframe (parent->iframe
  // direction) — plus `onSelectionEvent` for the selection.select relay.
  if (sessionId && artifactId) {
    return {
      ...readOnly,
      sessionId,
      artifactId,
      eventEmitter,
      onSelectionEvent,
      requestApproval,
    };
  }
  return readOnly;
}

/**
 * Surgically rewrite local media references in an HTML string to resolve them
 * via Tauri's asset protocol.
 *
 * Handles FIVE distinct path-resolution branches, all sharing a single
 * `rewriteOne(src)` helper so the resolution logic can never diverge:
 *   1. RELATIVE  `src`  on <img|video|source>      → join with baseDir → convertFileSrc
 *   2. ABSOLUTE Unix path starting with `/`        → convertFileSrc(path)
 *   3. `file://` URL                               → strip prefix → convertFileSrc
 *   4. <video poster="..."> attribute (both quotes)
 *   5. <img srcset="..."> comma-separated descriptor list (URL part rewritten, width/density preserved)
 *   6. CSS `url(...)` inside <style> blocks AND inline style="" attributes ONLY
 *
 * Already-resolved / external references are left untouched: `data:`, `blob:`,
 * `asset:`, `http(s):`, and protocol-relative `//` URLs all pass through verbatim.
 *
 * BYTE-IDENTITY CONTRACT (FIND-012): the renderer-side `convertFileSrc()` (Tauri
 * internals) yields `http://asset.localhost/<encodeURIComponent(absolutePath)>` on
 * macOS/Windows — byte-identical to the sidecar's `buildAssetUrl(absolutePath)` in
 * `src-tauri/sidecar/canvas/list-media.mjs` for the same absolute path input. This
 * means a path emitted by the `list_media` tool resolves to the EXACT same URL here.
 *
 * Only targets media references — JS strings inside <script> are NOT rewritten
 * (the CSS url() pass is region-scoped to <style> + style="" per FIND-013). This
 * avoids the security/compatibility risks of injecting a <base> tag.
 */
export function resolveLocalMediaSrcs(html: string, filePath: string): string {
  const baseDir = filePath.substring(0, filePath.lastIndexOf('/'));

  /**
   * The single source of truth for resolving ONE media reference.
   * All five branches funnel through here so resolution can never diverge.
   * Returns the original `src` unchanged when it is already-resolved/external.
   */
  const rewriteOne = (src: string): string => {
    const trimmed = src.trim();
    if (trimmed.length === 0) return src;
    // Already-resolved / external — leave verbatim.
    // (protocol-relative `//host` and absolute web URLs are NOT local files)
    if (/^(https?:|data:|blob:|asset:|\/\/)/i.test(trimmed)) return src;
    // file:// URL → strip the prefix to recover the absolute filesystem path.
    if (/^file:\/\//i.test(trimmed)) {
      const stripped = trimmed.replace(/^file:\/\//i, '');
      return convertFileSrc(stripped);
    }
    // Absolute Unix path → resolve directly.
    if (trimmed.startsWith('/')) {
      return convertFileSrc(trimmed);
    }
    // Relative path → join with the document's base directory.
    return convertFileSrc(`${baseDir}/${trimmed}`);
  };

  // ── Branch 1: relative/absolute/file:// `src` on <img|video|source> ──────
  // (rewriteOne internally decides relative vs absolute vs file://)
  const srcRewriter = (_match: string, prefix: string, src: string, suffix: string): string => {
    const rewritten = rewriteOne(src);
    if (rewritten === src) return _match;
    return `${prefix}${rewritten}${suffix}`;
  };

  let result = html.replace(
    /(<(?:img|video|source)\b[^>]*?\bsrc\s*=\s*")([^"]+)(")/gi,
    srcRewriter,
  );
  result = result.replace(/(<(?:img|video|source)\b[^>]*?\bsrc\s*=\s*')([^']+)(')/gi, srcRewriter);

  // ── Branch 4: <video poster="..."> attribute (both quote styles) ─────────
  result = result.replace(/(<video\b[^>]*?\bposter\s*=\s*")([^"]+)(")/gi, srcRewriter);
  result = result.replace(/(<video\b[^>]*?\bposter\s*=\s*')([^']+)(')/gi, srcRewriter);

  // ── Branch 5: <img srcset="..."> comma-separated descriptor list ─────────
  // Each entry is `url [descriptor]` (e.g. `photo.png 2x` or `photo.png 480w`).
  // Rewrite only the URL part, preserving any width/density descriptor.
  const srcsetRewriter = (
    _match: string,
    prefix: string,
    value: string,
    suffix: string,
  ): string => {
    const rewrittenList = value
      .split(',')
      .map((entry) => {
        const trimmedEntry = entry.trim();
        if (trimmedEntry.length === 0) return entry;
        // Split URL from optional descriptor on the first run of whitespace.
        const wsMatch = trimmedEntry.match(/^(\S+)(\s+\S+)?$/);
        if (!wsMatch) return entry;
        const url = wsMatch[1];
        const descriptor = wsMatch[2] ?? '';
        return `${rewriteOne(url)}${descriptor}`;
      })
      .join(', ');
    return `${prefix}${rewrittenList}${suffix}`;
  };

  result = result.replace(/(<img\b[^>]*?\bsrcset\s*=\s*")([^"]+)(")/gi, srcsetRewriter);
  result = result.replace(/(<img\b[^>]*?\bsrcset\s*=\s*')([^']+)(')/gi, srcsetRewriter);

  // ── Branch 6: CSS url(...) — REGION-SCOPED to <style> + style="" (FIND-013) ─
  // A naïve global url() regex would also match `url('foo.png')` inside a
  // <script> JS string. To prevent that, we extract <style>...</style> blocks
  // AND style="..."/style='...' attribute regions, rewrite url() ONLY within
  // those regions, then reinject them at their original positions.
  result = rewriteCssUrlsInRegions(result, rewriteOne);

  return result;
}

/**
 * Rewrite `url(...)` references inside CSS regions only.
 *
 * Two-pass extract-rewrite-reinject (FIND-013): collect the character ranges of
 * every <style>...</style> block AND every style="..."/style='...' attribute,
 * apply the url() rewriter ONLY to the text inside those ranges, then splice the
 * rewritten text back. url() in <script> JS strings is never touched because it
 * falls outside every collected region.
 */
function rewriteCssUrlsInRegions(html: string, rewriteOne: (src: string) => string): string {
  // url(...) with optional single/double quotes; capture the quote so we can
  // reattach the same style. Skip already-resolved/external in rewriteOne.
  const urlRe = /url\((\s*)(['"]?)([^'")]+)\2(\s*)\)/gi;
  const rewriteRegion = (region: string): string =>
    region.replace(urlRe, (_m, lead, quote, ref, trail) => {
      const rewritten = rewriteOne(ref);
      if (rewritten === ref) return _m;
      return `url(${lead}${quote}${rewritten}${quote}${trail})`;
    });

  // Collect non-overlapping CSS regions: <style>...</style> bodies first, then
  // style="..." / style='...' attribute values. We rebuild the string in a
  // single left-to-right pass over the union of matched ranges.
  type Region = { start: number; end: number };
  const regions: Region[] = [];

  // <style ...> ... </style> — capture the INNER body range.
  const styleBlockRe = /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi;
  let m: RegExpExecArray | null;
  while ((m = styleBlockRe.exec(html)) !== null) {
    const innerStart = m.index + m[1].length;
    const innerEnd = innerStart + m[2].length;
    regions.push({ start: innerStart, end: innerEnd });
  }

  // style="..." / style='...' attribute VALUE ranges.
  const styleAttrRe = /\bstyle\s*=\s*(["'])([\s\S]*?)\1/gi;
  while ((m = styleAttrRe.exec(html)) !== null) {
    const valueStart = m.index + m[0].indexOf(m[1]) + 1;
    const valueEnd = valueStart + m[2].length;
    regions.push({ start: valueStart, end: valueEnd });
  }

  if (regions.length === 0) return html;

  // Sort by start and drop any overlaps (a style="" inside a <style> body can't
  // happen in valid HTML, but guard anyway by keeping the earliest-starting one).
  regions.sort((a, b) => a.start - b.start);
  const merged: Region[] = [];
  for (const r of regions) {
    const last = merged[merged.length - 1];
    if (last && r.start < last.end) continue; // overlapping — skip
    merged.push(r);
  }

  // Rebuild: untouched gaps verbatim, rewritten CSS inside each region.
  let out = '';
  let cursor = 0;
  for (const r of merged) {
    out += html.slice(cursor, r.start);
    out += rewriteRegion(html.slice(r.start, r.end));
    cursor = r.end;
  }
  out += html.slice(cursor);
  return out;
}

interface HtmlPreviewProps {
  filePath: string;
}

type HtmlPreviewViewportMode = 'desktop' | 'tablet' | 'mobile';

const HTML_PREVIEW_VIEWPORTS: Record<
  HtmlPreviewViewportMode,
  { label: string; singleWidth: string; compareWidth: string }
> = {
  desktop: {
    label: 'Desktop',
    singleWidth: '100%',
    compareWidth: '960px',
  },
  tablet: {
    label: 'Tablet',
    singleWidth: '768px',
    compareWidth: '768px',
  },
  mobile: {
    label: 'Mobile',
    singleWidth: '390px',
    compareWidth: '390px',
  },
};

const HTML_PREVIEW_VIEWPORT_ORDER: HtmlPreviewViewportMode[] = ['desktop', 'tablet', 'mobile'];

export default function HtmlPreview({ filePath }: HtmlPreviewProps) {
  // Artifact mode: HTML content pushed directly from Claude's tool call.
  // Per-tab (IMPL-007): content now lives on the active tab's htmlContent
  // instead of a single global store field, so each open artifact keeps its
  // own HTML. Named `artifactHtml` to avoid shadowing the `htmlContent`
  // useState below (file-mode disk reads).
  const artifactHtml = useCanvasStore(
    (s) => s.openTabs.find((t) => t.id === s.activeTabId)?.htmlContent ?? null,
  );
  // IMPL-036 — progressive streaming reader. While the HTML tool is mid-stream
  // (IMPL-013/034 store sink), `htmlStreaming` is true and `htmlStreamingContent`
  // carries the rAF-throttled partial body. The active tab's `htmlContent` is
  // still null until finalize commits it, so we render the streaming partial
  // here. On finalize, `htmlStreaming` flips false + `htmlContent` is set, and we
  // fall back to the authoritative `artifactHtml` (full OrionBridge render).
  const htmlStreaming = useCanvasStore(
    (s) => s.openTabs.find((t) => t.id === s.activeTabId)?.htmlStreaming ?? false,
  );
  const htmlStreamingContent = useCanvasStore(
    (s) => s.openTabs.find((t) => t.id === s.activeTabId)?.htmlStreamingContent ?? null,
  );
  // During streaming, show the partial; once finalized, show the committed
  // artifact. Empty string while streaming with no bytes yet keeps the iframe
  // mounted (stable key) rather than unmounting between partials.
  const displayHtml = htmlStreaming ? (htmlStreamingContent ?? '') : artifactHtml;
  // OrionBridge state/event scoping coordinates (IMPL-019b):
  //   - sessionId  = canvasStore.conversationId (per-session canvas scope)
  //   - artifactId = the active tab's stable id (per-artifact scope)
  // Both feed the live bridge endpoint so state.save/load + events.emit/on are
  // scoped to THIS (session, artifact) pair. Either being null keeps state/
  // events notImplemented (see buildBridgeDeps).
  const bridgeSessionId = useCanvasStore((s) => s.conversationId);
  const bridgeArtifactId = useCanvasStore((s) => s.activeTabId);
  // IMPL-025 visual editor: the parent-owned pick-mode toggle. HtmlPreview pushes
  // changes into the iframe via the per-endpoint EventEmitter (`pick-mode` event)
  // so the in-iframe pick script arms/disarms element highlighting.
  const pickModeActive = useCanvasStore((s) => s.pickModeActive);
  const htmlPreviewViewportMode = useCanvasStore((s) => s.htmlPreviewViewportMode);
  const htmlPreviewCompareMode = useCanvasStore((s) => s.htmlPreviewCompareMode);
  const resolvedTheme = useThemeStore((s) => s.resolvedTheme);
  const isDark = resolvedTheme === 'dark';
  const projectDir = useProjectDir();
  const router = useRouter();

  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [bridgeReadyKey, setBridgeReadyKey] = useState(0);
  const [htmlPreviewZoom, setHtmlPreviewZoom] = useState(1);
  const [isScreenshotCapturing, setIsScreenshotCapturing] = useState(false);
  const [artifactBrand, setArtifactBrand] = useState<CanvasArtifactBrand | null>(null);

  // OrionBridge (IMPL-018): parent-side MessageChannel port (port1). Held in a
  // ref so it survives re-renders and can be closed on iframe reload/unmount to
  // tear down the Comlink endpoint.
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const previewSurfaceRef = useRef<HTMLDivElement>(null);
  const bridgePortRef = useRef<MessagePort | null>(null);
  // IMPL-025: the per-endpoint EventEmitter for THIS iframe's bridge. Held in a
  // ref (re-created on each iframe load) so HtmlPreview can `emit('pick-mode')`
  // into the SAME emitter the iframe's `events.on('pick-mode')` registers on.
  const bridgeEmitterRef = useRef<EventEmitter | null>(null);

  // Two input modes: artifact (in-memory from store) vs file (read from disk).
  // IMPL-036: a streaming artifact tab has htmlContent === null until finalize,
  // so artifact mode must also engage while htmlStreaming is true (otherwise the
  // partial would never render). Both cases require a buffer:// filePath.
  const isArtifactMode = (!!artifactHtml || htmlStreaming) && isBufferPath(filePath);

  // Resolve relative vault paths (e.g. "Projects/foo/bar.html") to absolute
  const absolutePath = useMemo(() => {
    if (filePath.startsWith('/')) return filePath;
    return `${getOrionRoot()}/${filePath}`;
  }, [filePath]);

  const processedHtml = useMemo(
    () => (htmlContent ? resolveLocalMediaSrcs(htmlContent, absolutePath) : null),
    [htmlContent, absolutePath],
  );

  // For artifact mode, wrap content with library template (includes Tailwind, Lucide, React, Recharts, theme)
  // Then resolve any local file paths (~/Orion/ images, etc.) through Tauri's asset protocol.
  //
  // IMPL-036 — render branch:
  //   - STREAMING (htmlStreaming): wrap the partial via the BRIDGELESS variant
  //     (wrapStreamingPreview) so a per-frame srcDoc reload does NOT re-run the
  //     OrionBridge Comlink handshake ~60x/sec. The iframe key is unchanged (no
  //     streaming state in it), so the SAME element re-renders per partial.
  //   - FINALIZE (not streaming): wrap the committed artifact via the FULL bridge
  //     path so window.orion + console relay + pick mode come alive exactly once.
  const wrappedArtifact = useMemo(() => {
    if (!isArtifactMode || displayHtml == null) return null;
    // R4 (CODE_REVIEW): while streaming, feed the bridgeless wrap straight to
    // srcDoc — do NOT run resolveLocalMediaSrcs. Relative media paths can't
    // resolve mid-stream anyway, and skipping it drops ~60 full-document regex
    // sweeps per stream. The full-bridge finalize branch keeps the resolve.
    if (htmlStreaming) {
      return wrapStreamingPreview(displayHtml, isDark, artifactBrand);
    }
    const wrapped = wrapWithLibraryTemplate(displayHtml, isDark, {
      brand: artifactBrand,
    });
    return resolveLocalMediaSrcs(wrapped, `${getOrionRoot()}/artifact.html`);
  }, [isArtifactMode, displayHtml, htmlStreaming, isDark, artifactBrand]);

  useEffect(() => {
    let cancelled = false;

    loadActiveArtifactBrand(projectDir).then((brand) => {
      if (!cancelled) setArtifactBrand(brand);
    });

    return () => {
      cancelled = true;
    };
  }, [projectDir]);

  useEffect(() => {
    // Skip file loading in artifact mode -- content comes from store
    if (isArtifactMode) {
      setIsLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;

    async function loadHtml() {
      setIsLoading(true);
      setError(null);
      setHtmlContent(null);

      try {
        const content = await readTextFile(absolutePath);
        if (cancelled) return;
        setHtmlContent(content);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        logger.error('HtmlPreview: failed to read file', absolutePath, err);
        setError(msg);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    loadHtml();
    return () => {
      cancelled = true;
    };
  }, [absolutePath, refreshKey, isArtifactMode]);

  const handleOpenInBrowser = useCallback(async () => {
    try {
      if (isArtifactMode && wrappedArtifact) {
        // Artifact mode: write the wrapped HTML to a temp file and open it
        const { writeTextFile } = await import('@tauri-apps/plugin-fs');
        const tmpName = `orion-artifact-${Date.now()}.html`;
        const tmpPath = `${await import('@tauri-apps/api/path').then((m) => m.tempDir())}${tmpName}`;
        await writeTextFile(tmpPath, wrappedArtifact);
        await openPath(tmpPath);
      } else {
        await openPath(absolutePath);
      }
    } catch (err) {
      logger.error('HtmlPreview: open in browser failed', err);
    }
  }, [absolutePath, isArtifactMode, wrappedArtifact]);

  const handleRefresh = useCallback(() => {
    if (isArtifactMode) {
      // In artifact mode, force iframe re-render by toggling the key
      // (wrappedArtifact is a memo — re-setting refreshKey changes the iframe key)
      setRefreshKey((k) => k + 1);
    } else {
      setRefreshKey((k) => k + 1);
    }
  }, [isArtifactMode]);

  const handlePreviewZoom = useCallback(() => {
    setHtmlPreviewZoom((current) => {
      const currentIndex = HTML_PREVIEW_ZOOM_LEVELS.indexOf(
        current as (typeof HTML_PREVIEW_ZOOM_LEVELS)[number],
      );
      const nextIndex =
        currentIndex === -1 || currentIndex === HTML_PREVIEW_ZOOM_LEVELS.length - 1
          ? 0
          : currentIndex + 1;
      return HTML_PREVIEW_ZOOM_LEVELS[nextIndex];
    });
  }, []);

  const handlePreviewScreenshot = useCallback(async () => {
    const surface = previewSurfaceRef.current;
    if (!surface || isScreenshotCapturing) return;

    const didEnter = useCanvasStore.getState().enterVisualAnnotationMode({
      markKind: 'box',
      intent: 'stage',
    });
    if (!didEnter) return;

    setIsScreenshotCapturing(true);
    try {
      const screenshot = await captureHtmlPreviewAnnotationSnapshot(surface, {
        hideChrome: true,
        capture: captureVisualAnnotationElementPng,
      });
      useCanvasStore.getState().setVisualAnnotationScreenshot(screenshot);
    } catch (err) {
      logger.error('HtmlPreview: screenshot capture failed', err);
    } finally {
      setIsScreenshotCapturing(false);
    }
  }, [isScreenshotCapturing]);

  // ── OrionBridge wiring (IMPL-018) ────────────────────────────────────────
  // Tears down the active bridge endpoint (idempotent). Closing port1 severs
  // the Comlink channel so a stale endpoint can't outlive a reload/unmount.
  const teardownBridge = useCallback(() => {
    const port = bridgePortRef.current;
    if (port) {
      try {
        port.close();
      } catch {
        /* port may already be closed */
      }
      bridgePortRef.current = null;
    }
    // IMPL-025: drop the per-endpoint emitter + its subscriptions on teardown.
    const emitter = bridgeEmitterRef.current;
    if (emitter) {
      try {
        emitter.clear();
      } catch {
        /* no-op */
      }
      bridgeEmitterRef.current = null;
    }
  }, []);

  /**
   * iframe onLoad — establish the Comlink bridge.
   *
   * SECURE PATTERN (MessageChannel transfer — the canonical Comlink<->iframe
   * idiom, library-first per AGENTS.md (Repo workflow)):
   *   1. Close any prior port (covers re-render with a new srcDoc / refresh).
   *   2. Create a fresh MessageChannel.
   *   3. `Comlink.expose(parentBridge, port1)` — the parent serves the OrionBridge
   *      RPC surface on port1 (read-only handlers live; the rest notImplemented).
   *   4. Post a handshake to THIS iframe's contentWindow, transferring port2.
   *
   * SECURITY: the parent INITIATES the transfer to a specific contentWindow and
   * never accepts an inbound port request — so no arbitrary window can obtain a
   * channel. targetOrigin '*' is required because a srcDoc iframe has an opaque
   * (null) origin, but the transferred port is a private channel, not a broadcast.
   * The child additionally rejects any handshake whose source !== window.parent.
   * Every iframe->parent input is re-validated parent-side via the IMPL-019a Zod
   * schemas + path guards regardless of what the child sends.
   */
  const handleIframeLoad = useCallback(() => {
    const contentWindow = iframeRef.current?.contentWindow;
    if (!contentWindow) return;

    // Replace any previous endpoint before creating a new one.
    teardownBridge();

    const channel = new MessageChannel();
    // Fresh per-endpoint EventEmitter for this iframe load. The OLD iframe's
    // `events.on('pick-mode')` subscriptions are gone once it unloads, so a new
    // emitter cleanly avoids stale-subscriber fan-out. Held in a ref so the
    // pick-mode effect below can emit into the SAME instance the live endpoint
    // hands the iframe's subscription.
    const emitter = createEventEmitter();
    bridgeEmitterRef.current = emitter;
    const parentBridge = createParentEndpoint(
      buildBridgeDeps(bridgeSessionId, bridgeArtifactId, emitter),
    );

    // Serve the bridge on port1 through the allow-listed Comlink endpoint filter (#656).
    // Only the holder of port2 (this iframe) can invoke the 10 allow-listed methods.
    Comlink.expose(parentBridge, createFilteredBridgeEndpoint(channel.port1));
    bridgePortRef.current = channel.port1;

    try {
      contentWindow.postMessage({ type: BRIDGE_HANDSHAKE_TYPE }, '*', [channel.port2]);
      setBridgeReadyKey((key) => key + 1);
    } catch (err) {
      logger.error('HtmlPreview: failed to post bridge handshake', err);
      teardownBridge();
    }
  }, [teardownBridge, bridgeSessionId, bridgeArtifactId]);

  // Close the bridge on unmount.
  useEffect(() => teardownBridge, [teardownBridge]);

  // IMPL-025 visual editor: push the pick-mode toggle into the iframe whenever
  // it changes. We emit on the per-endpoint EventEmitter the iframe subscribed
  // to via `events.on('pick-mode')` (parent->iframe direction). The iframe's
  // subscription is established asynchronously (Comlink round-trip after
  // `orion:ready`), so we retry briefly until a listener exists — covering the
  // race where the user arms pick mode in the same tick the iframe loads. A
  // missing emitter (no live bridge / no state context) is a graceful no-op.
  useEffect(() => {
    const emitter = bridgeEmitterRef.current;
    if (!emitter) return;
    let cancelled = false;
    let attempts = 0;
    const MAX_ATTEMPTS = 20; // ~1s at 50ms steps
    const push = () => {
      if (cancelled) return;
      const live = bridgeEmitterRef.current;
      if (!live) return;
      // Emit once a subscriber is registered; otherwise retry until one is, so a
      // toggle issued before the iframe finished subscribing is not dropped.
      if (live.listenerCount('pick-mode') > 0) {
        live.emit('pick-mode', pickModeActive);
        return;
      }
      attempts += 1;
      if (attempts < MAX_ATTEMPTS) {
        setTimeout(push, 50);
      }
    };
    push();
    return () => {
      cancelled = true;
    };
    // Re-run on pickModeActive and every successful iframe bridge handshake. Any
    // srcDoc reload re-creates the emitter, so re-push the current state into
    // the fresh iframe instead of waiting for the user to toggle the tool again.
  }, [pickModeActive, refreshKey, bridgeReadyKey]);

  const loadErrorCopy = error ? getHtmlLoadErrorCopy(error, absolutePath) : null;
  // Artifact mode embeds the capture responder via the library template. For
  // file mode (opened .html files) we inject it into the raw document so
  // on-canvas screenshots round-trip through in-iframe rasterization there too
  // (before </body> when present, else appended).
  const previewDocument = isArtifactMode
    ? wrappedArtifact
    : processedHtml != null
      ? /<\/body>/i.test(processedHtml)
        ? processedHtml.replace(/<\/body>/i, `${getCaptureResponderHtml()}</body>`)
        : `${processedHtml}\n${getCaptureResponderHtml()}`
      : processedHtml;
  const visibleViewports = htmlPreviewCompareMode
    ? HTML_PREVIEW_VIEWPORT_ORDER
    : [htmlPreviewViewportMode];

  const renderPreviewFrame = (mode: HtmlPreviewViewportMode) => {
    const viewport = HTML_PREVIEW_VIEWPORTS[mode];
    const active = mode === htmlPreviewViewportMode;
    const width = htmlPreviewCompareMode ? viewport.compareWidth : viewport.singleWidth;

    return (
      <div
        key={mode}
        className="flex h-full min-h-0 shrink-0 flex-col"
        style={{
          width,
          maxWidth: htmlPreviewCompareMode ? undefined : '100%',
        }}
        data-testid={`html-preview-viewport-${mode}`}
        data-active={active ? 'true' : 'false'}
      >
        {htmlPreviewCompareMode && (
          <div className="mb-2 text-xs font-medium text-orion-fg-muted">{viewport.label}</div>
        )}
        <div
          className={cn(
            'relative min-h-0 flex-1 overflow-auto border border-orion-border bg-orion-surface',
            active && 'outline outline-1 outline-orion-gold/50',
          )}
          ref={active ? previewSurfaceRef : undefined}
        >
          {/* IMPL-036 — gold "Streaming…" overlay chip. Rendered ONLY while the
              HTML artifact is mid-stream; it disappears on finalize (when the
              full OrionBridge render takes over). Per orion-component-standards:
              bg-orion-gold/20 + text-orion-gold (token-only, NO raw Tailwind
              colors). pointer-events-none so it never blocks iframe interaction. */}
          {active && htmlStreaming && (
            <div
              className="absolute top-3 right-3 px-2 py-1 text-xs bg-orion-gold/20 text-orion-gold pointer-events-none"
              data-testid="html-preview-streaming-chip"
            >
              Streaming…
            </div>
          )}
          <div
            className="h-full w-full"
            data-testid={active ? 'html-preview-zoom-surface' : undefined}
            style={{
              width: htmlPreviewZoom === 1 ? '100%' : `${htmlPreviewZoom * 100}%`,
              height: htmlPreviewZoom === 1 ? '100%' : `${htmlPreviewZoom * 100}%`,
              minWidth: '100%',
              minHeight: '100%',
            }}
          >
            <iframe
              ref={active ? iframeRef : undefined}
              key={`${filePath}-${refreshKey}-${isDark ? 'dark' : 'light'}-${mode}-${active ? 'active' : 'passive'}`}
              srcDoc={previewDocument ?? undefined}
              // SECURITY (IMPL-020): the same-origin sandbox grant is DROPPED so this
              // iframe is a true cross-origin (opaque-origin) sandbox. With that grant
              // gone, in-iframe code can no longer reach into the parent's DOM, storage,
              // or cookies directly — all parent communication is forced through the
              // explicit OrionBridge. That bridge does NOT depend on same-origin:
              // the parent transfers a private MessagePort to this specific
              // contentWindow and Comlink wraps it over postMessage, which works
              // across an opaque-origin boundary.
              sandbox="allow-scripts"
              className="w-full h-full border-none bg-orion-surface"
              style={
                htmlPreviewZoom === 1
                  ? undefined
                  : {
                      width: `${100 / htmlPreviewZoom}%`,
                      height: `${100 / htmlPreviewZoom}%`,
                      transform: `scale(${htmlPreviewZoom})`,
                      transformOrigin: 'top left',
                    }
              }
              title={`HTML Preview (${viewport.label})`}
              data-testid={active ? 'html-preview-iframe' : `html-preview-iframe-${mode}`}
              onLoad={active ? handleIframeLoad : undefined}
            />
          </div>
          {active && <HtmlPreviewAnnotationLayer surfaceRef={previewSurfaceRef} />}
        </div>
      </div>
    );
  };

  const previewChromeButtonClass =
    'rounded-pill h-7 w-7 border border-transparent text-orion-fg-muted no-underline hover:bg-orion-gold/[0.08] hover:text-orion-fg hover:no-underline';

  return (
    <div className="flex flex-col h-full">
      {/* Toolbar */}
      <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 border-b border-orion-border bg-orion-bg-secondary/70 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="text-[11px] font-medium uppercase tracking-[0.16em] text-orion-gold">
            Preview
          </span>
          <span className="min-w-0 truncate text-xs text-orion-fg-muted">
            {fileNameFromPath(filePath)}
          </span>
          {/* Brand provenance (AI-with-you): which design system shaped this
              generated artifact, + a user-owned seam to change it. Only shown
              for in-memory artifacts that resolved an active brand. */}
          {isArtifactMode && artifactBrand ? (
            <span className="flex shrink-0 items-center gap-1 text-xs text-orion-fg-subtle">
              <span aria-hidden className="text-orion-fg-faint">
                ·
              </span>
              <span>using</span>
              <span className="text-orion-fg-muted">
                {artifactBrand.name ?? artifactBrand.slug}
              </span>
              <button
                type="button"
                onClick={() => router.push('/settings#design')}
                className="text-orion-gold transition-colors hover:text-orion-gold/80"
                title="Change the active design system"
              >
                change
              </button>
            </span>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <div
            className="rounded-pill inline-flex h-8 items-center gap-0.5 border border-orion-border/80 bg-orion-bg-secondary/85 px-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.03)]"
            role="toolbar"
            aria-label="Preview file actions"
          >
            <Button
              type="button"
              size="icon"
              variant="tertiary"
              onClick={handleRefresh}
              aria-label="Refresh"
              title="Refresh"
              className={previewChromeButtonClass}
            >
              <RefreshCw className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="tertiary"
              onClick={handleOpenInBrowser}
              aria-label="Open in browser"
              title="Open in browser"
              className={previewChromeButtonClass}
            >
              <ExternalLink className="h-4 w-4" />
            </Button>
          </div>
          {/* IMPL-025 visual editor — element-pick mode toggle. Meaningful only
              for the live-bridge artifact iframe, but always mounted so the
              toolbar control + Cmd+Shift+C have a home. */}
          <CanvasToolbar
            onScreenshot={handlePreviewScreenshot}
            screenshotDisabled={
              isLoading || Boolean(error) || !previewDocument || isScreenshotCapturing
            }
            onZoom={handlePreviewZoom}
            zoomLabel={`${Math.round(htmlPreviewZoom * 100)}%`}
          />
        </div>
        <span className="sr-only">HTML Preview</span>
      </div>

      {/* Loading state — skip in artifact mode (content is already in memory) */}
      {isLoading && !isArtifactMode && (
        <div className="flex-1 flex items-center justify-center">
          <Loader2 className="w-5 h-5 animate-spin text-orion-fg-muted" />
        </div>
      )}

      {/* Error state */}
      {error && (
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="w-full max-w-lg space-y-4">
            <Alert variant="warning">
              <AlertTriangle className="w-4 h-4" />
              <AlertTitle>{loadErrorCopy?.title}</AlertTitle>
              <AlertDescription>
                <p>{loadErrorCopy?.description}</p>
                <details className="mt-3 w-full">
                  <summary className="cursor-pointer text-[11px] uppercase tracking-wide text-orion-warning/80">
                    Technical details
                  </summary>
                  <pre className="mt-2 max-h-28 w-full overflow-auto whitespace-pre-wrap break-words border border-orion-warning/20 bg-orion-bg px-3 py-2 text-[11px] leading-relaxed text-orion-fg-muted">
                    {loadErrorCopy?.detail}
                  </pre>
                </details>
              </AlertDescription>
            </Alert>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={handleOpenInBrowser}>
                Open in default browser
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Iframe — srcdoc injects HTML content directly, no cross-origin issues */}
      {/* Unified display: artifact mode uses wrapped template, file mode uses processed file content */}
      {previewDocument && !error && (
        <div
          className={cn(
            'relative flex-1 overflow-auto bg-orion-bg',
            htmlPreviewCompareMode ? 'flex items-stretch gap-4 p-4' : 'flex justify-center',
          )}
          data-testid="html-preview-viewport-stage"
          data-compare={htmlPreviewCompareMode ? 'true' : 'false'}
          data-active-viewport={htmlPreviewViewportMode}
        >
          {visibleViewports.map(renderPreviewFrame)}
        </div>
      )}
    </div>
  );
}
