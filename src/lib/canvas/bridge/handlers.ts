/**
 * OrionBridge — read-only handlers (P7c-1 / IMPL-019a)
 *
 * The three READ-ONLY handlers of the OrionBridge surface. They are pure
 * functions over the vault filesystem + the IMPL-002 enumeration helper; they
 * carry no permission/state/Comlink-IPC complexity (those land in IMPL-019b/c).
 *
 *   1. resolveMediaHandler({ path })       -> { assetUrl }
 *   2. listVaultHandler({ category, ... })  -> { items[] }
 *   3. readMediaHandler({ path })           -> { assetUrl, mimeType, sizeBytes }
 *
 * SECURITY POSTURE (NomShub Cursor sandbox-breakout CVE lesson + docs/architecture/
 * sdk-sandbox-and-permissions.md):
 *   Every input crossing the iframe boundary is UNTRUSTED. Each handler:
 *     (a) parses its input through the IMPL-017 Zod schema BEFORE doing anything
 *         (SafePathSchema already rejects `..`, absolute paths, drive paths, UNC,
 *         URL schemes, and NUL bytes at the boundary), THEN
 *     (b) re-validates the resolved absolute path with assertSandboxPath() —
 *         a defense-in-depth second gate identical to the IMPL-002 media tool —
 *         so a path can never escape the vault media root even if a future schema
 *         change loosens the first gate, THEN
 *     (c) parses its output through the IMPL-017 Zod schema BEFORE returning.
 *
 * BYTE-IDENTITY CONTRACT (FIND-012): assetUrl is produced by `buildAssetUrl()`
 * — the SAME helper IMPL-002 exports — so a path emitted by `list_media`
 * resolves to a byte-identical URL here and in HtmlPreview's convertFileSrc().
 *
 * APPROVAL POLICY GATE (IMPL-021): every handler now runs `enforcePolicy()` from
 * ./policy at its TOP, BEFORE any side effect. `enforcePolicy()` delegates to
 * `policy.requiresApproval(methodName, sessionId, toolName?)`: read-only methods
 * (DEFAULT_ALLOW) return false and pass through instantly; mutating methods
 * (DEFAULT_DENY) return true and require a one-time per-session approval, FAILING
 * CLOSED (throw PermissionDeniedError) when no approval mechanism is wired. The
 * `tools.invoke` handler additionally passes its `toolName` so different tools
 * re-prompt within a session (FIND-007). This gate is SEPARATE FROM and
 * ADDITIONAL TO the sidecar's `boundCanUseTool` that tools.invoke routes through
 * (defense-in-depth, FIND-036) — it NEVER bypasses canUseTool, only gates entry
 * to the handler.
 *
 * `createParentEndpoint()` (./index.ts) composes these handlers into the bridge
 * surface; HtmlPreview.handleIframeLoad exposes that endpoint over Comlink.
 *
 * @see ./policy — the sandbox-by-default + ask-on-escape approval gate (IMPL-021)
 * @see ./schemas — the source of truth for every shape
 * @see src-tauri/sidecar/canvas/list-media.mjs — buildAssetUrl + assertSandboxPath + listMedia
 */

// NOTE (build-fix 2026-05-31): this module is statically reachable from the
// client bundle (HtmlPreview → CanvasPanel → AppShell), so it MUST NOT import
// any Node builtin — a `node:path` / `node:fs/promises` import here fails the
// production build with `UnhandledSchemeError`. Path math comes from the
// browser-safe `./browser-path` mirror; filesystem access is injected via
// `deps.fs` (ReadMediaFsDeps) and is structurally typed below — never imported.
import { resolve, join, sep, extname } from './browser-path';

import {
  ResolveMediaInputSchema,
  ResolveMediaOutputSchema,
  VaultListInputSchema,
  VaultListOutputSchema,
  VaultReadMediaInputSchema,
  VaultReadMediaOutputSchema,
  StateSaveInputSchema,
  StateSaveOutputSchema,
  StateLoadInputSchema,
  StateLoadOutputSchema,
  EventsEmitInputSchema,
  EventsEmitOutputSchema,
  EventsOnInputSchema,
  EventsOnOutputSchema,
  ToolsInvokeInputSchema,
  ToolsInvokeOutputSchema,
  SelectionSelectInputSchema,
  SelectionSelectOutputSchema,
  ProposeWriteInputSchema,
  ProposeWriteOutputSchema,
  type BridgeError,
} from './schemas';
import type {
  ResolveMediaInput,
  ResolveMediaOutput,
  VaultListInput,
  VaultListOutput,
  VaultReadMediaInput,
  VaultReadMediaOutput,
  StateSaveInput,
  StateSaveOutput,
  StateLoadInput,
  StateLoadOutput,
  EventsEmitInput,
  EventsEmitOutput,
  EventsOnInput,
  EventsOnOutput,
  ToolsInvokeInput,
  ToolsInvokeOutput,
  SelectionSelectInput,
  SelectionSelectOutput,
  ProposeWriteInput,
  ProposeWriteOutput,
  BridgeEventHandler,
} from './types';
import { StateStoreError, type StateStore } from './state-store';
import type { EventEmitter, Unsubscribe } from './event-emitter';
import { enforcePolicy, type PolicyDeps } from './policy';

// =============================================================================
// Constants
// =============================================================================

/**
 * Hard cap on bytes returned by readMedia. A file larger than this is rejected
 * with an explicit error so the caller knows to use a different read path.
 *
 * RISK (IMPL-019a risks[1]): this hits legitimate large media (videos, hi-res
 * images). v1 trade-off is a hard cap with a descriptive message; the N+1
 * follow-up is a chunked/streaming read. Do NOT silently truncate.
 */
export const MAX_READ_MEDIA_BYTES = 5 * 1024 * 1024; // 5 MB

/**
 * The vault media root, relative to the vault root. Mirrors IMPL-002's layout
 * (<vaultRoot>/Resources/media/{images,videos,audio}). resolveMedia /
 * readMedia resolve a vault-relative `path` against THIS root so the bridge can
 * never reach outside the media tree.
 */
const MEDIA_ROOT_SEGMENTS = ['Resources', 'media'] as const;

/**
 * MIME type lookup by lowercase extension (no external dependency).
 * Mirrors the table in IMPL-002's list-media.mjs so both sides agree.
 */
const MIME_TYPES: Record<string, string> = {
  // images
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  // videos
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  // audio
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

// =============================================================================
// Dependency injection surface
// =============================================================================

/**
 * The raw item shape returned by IMPL-002's `listMedia`. Kept loose (the helper
 * lives in a `.mjs` sidecar module without TS types); listVaultHandler maps it
 * onto the strict VaultListOutput item shape and the Zod gate validates it.
 */
export interface RawMediaItem {
  name: string;
  path: string;
  assetUrl: string;
  sizeBytes?: number;
  mtime?: string | null;
  mimeType?: string;
}

/**
 * The signature of IMPL-002's `listMedia({ category, query, limit, vaultRoot })`.
 * Injected as a dependency so the handler is unit-testable without touching the
 * real filesystem AND so the renderer-side bundle never imports a Node `.mjs`.
 */
export type ListMediaFn = (args: {
  category: string;
  query?: string;
  limit?: number;
  vaultRoot: string;
}) => Promise<RawMediaItem[]>;

/**
 * Filesystem deps for readMedia, injected by a Node-capable caller (sidecar /
 * server context). Structurally typed — the minimal subset readMediaHandler
 * actually consumes (`stat().isFile()`, `stat().size`, `readFile()`) — so this
 * browser-reachable module never imports `node:fs/promises`. A `node:fs`
 * `stat`/`readFile` pair is assignable to these signatures. The renderer OMITS
 * `fs` (vault.readMedia is not reachable there); when absent, readMediaHandler
 * returns a BridgeError rather than touching the filesystem.
 */
export interface ReadMediaFsDeps {
  stat: (path: string) => Promise<{ isFile(): boolean; size: number }>;
  readFile: (path: string) => Promise<unknown>;
}

/**
 * Dependencies the read-only handlers operate over. `vaultRoot` is the active
 * vault root (absolute); the renderer resolves it once and threads it in. The
 * function/fs deps are injectable purely for unit tests.
 */
export interface ReadOnlyHandlerDeps extends PolicyDeps {
  /** Absolute path to the active vault root (`~/Orion/vaults/{uid}`). */
  vaultRoot: string;
  /** IMPL-002's listMedia helper, injected (renderer passes a thin wrapper). */
  listMedia: ListMediaFn;
  /** fs deps for readMedia, injected by a Node-capable caller. When omitted
   *  (e.g. the renderer), readMedia returns a BridgeError instead of touching
   *  the filesystem — this module never imports node:fs/promises. */
  fs?: ReadMediaFsDeps;
  // PolicyDeps adds optional `sessionId` + `requestApproval`. The 3 read-only
  // handlers are all on DEFAULT_ALLOW so enforcePolicy is a no-op fast path for
  // them — but they still call it (IMPL-021 uniform gate; FIND-011 coverage).
}

// =============================================================================
// Internal helpers
// =============================================================================

/** Build a typed BridgeError. */
function bridgeError(
  code: BridgeError['error']['code'],
  message: string,
): BridgeError {
  return { ok: false, error: { code, message } };
}

/**
 * Build the asset URL the in-iframe renderer can consume directly.
 *
 * PINNED FORMAT (FIND-012): byte-identical to IMPL-002's `buildAssetUrl()` in
 * `src-tauri/sidecar/canvas/list-media.mjs` —
 *   `'http://asset.localhost/' + encodeURIComponent(absolutePath)`.
 * Reproduced here (NOT imported) because that module is a Node `.mjs` sidecar
 * file that must never be pulled into the renderer bundle. A unit test asserts
 * byte-identity against the sidecar helper for the same absolute path.
 *
 * @param absolutePath - Absolute filesystem path to the media file.
 * @returns asset URL.
 */
export function buildAssetUrl(absolutePath: string): string {
  return 'http://asset.localhost/' + encodeURIComponent(absolutePath);
}

/**
 * Path-traversal guard — the renderer-side mirror of IMPL-002's
 * `assertSandboxPath`. Ensures `relative` (already vault-relative + schema-clean)
 * resolves to a path inside `root`. Returns the resolved absolute path when
 * safe, or null when it escapes root.
 *
 * This is defense-in-depth: SafePathSchema already rejects `..`/absolute inputs
 * at the boundary, but a path that resolves outside the media root for ANY
 * reason (symlink-style root mismatch, future schema loosening) is rejected here
 * before any filesystem access.
 *
 * @param root - The allowed media-root directory (absolute).
 * @param relative - A vault-relative candidate path.
 * @returns resolved absolute path if within root, else null.
 */
export function assertWithinRoot(root: string, relative: string): string | null {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(root, relative);
  if (resolvedCandidate === resolvedRoot) return resolvedCandidate;
  const rootWithSep = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep;
  if (resolvedCandidate.startsWith(rootWithSep)) return resolvedCandidate;
  return null;
}

/** Absolute path to the vault media root for a given vault root. */
function mediaRoot(vaultRoot: string): string {
  return join(vaultRoot, ...MEDIA_ROOT_SEGMENTS);
}

/** Lowercase extension (no leading dot), or '' if none. */
function getExtension(fileName: string): string {
  const ext = extname(fileName);
  return ext ? ext.slice(1).toLowerCase() : '';
}

/** MIME type for a filename by extension, or octet-stream when unknown. */
function getMimeType(fileName: string): string {
  return MIME_TYPES[getExtension(fileName)] ?? 'application/octet-stream';
}

/**
 * Map an enumeration category onto the strict VaultListOutput item category.
 * IMPL-002 only enumerates images/videos/audio; the bridge schema additionally
 * permits 'documents' (future). Returns null for an unmappable category so the
 * item is dropped rather than mislabeled.
 */
function toItemCategory(
  category: string,
): 'images' | 'videos' | 'audio' | 'documents' | null {
  switch (category) {
    case 'images':
    case 'videos':
    case 'audio':
    case 'documents':
      return category;
    default:
      return null;
  }
}

/**
 * Infer an item's category from its filename extension. IMPL-002 items do not
 * carry a category field, so the bridge derives it for the strict output shape.
 */
function inferCategory(
  fileName: string,
): 'images' | 'videos' | 'audio' | 'documents' {
  const ext = getExtension(fileName);
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext)) {
    return 'images';
  }
  if (['mp4', 'mov', 'webm', 'avi', 'mkv'].includes(ext)) return 'videos';
  if (['mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a'].includes(ext)) return 'audio';
  return 'documents';
}

// =============================================================================
// 1. resolveMedia(path) — vault-relative path -> asset URL
// =============================================================================

/**
 * Resolve a vault-relative media path to a renderer-consumable asset URL.
 *
 * Flow: parse input (Zod) -> guard the resolved absolute path against the media
 * root -> buildAssetUrl -> parse output (Zod) -> return.
 *
 * @param input - { path } — a vault-relative media path.
 * @param deps - vault root + injected helpers.
 * @returns { ok:true, assetUrl } or a BridgeError.
 */
export async function resolveMediaHandler(
  input: ResolveMediaInput,
  deps: ReadOnlyHandlerDeps,
): Promise<ResolveMediaOutput> {
  // IMPL-021 policy gate: enforcePolicy() consults policy.requiresApproval()
  // — an allow-list method returns false here (fast path, never prompts).
  await enforcePolicy('resolveMedia', deps);

  const parsed = ResolveMediaInputSchema.safeParse(input);
  if (!parsed.success) {
    return ResolveMediaOutputSchema.parse(
      bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
    );
  }

  const root = mediaRoot(deps.vaultRoot);
  const absolutePath = assertWithinRoot(root, parsed.data.path);
  if (!absolutePath) {
    return ResolveMediaOutputSchema.parse(
      bridgeError('denied', 'path escapes the vault media root'),
    );
  }

  const result = { ok: true as const, assetUrl: buildAssetUrl(absolutePath) };
  return ResolveMediaOutputSchema.parse(result);
}

// =============================================================================
// 2. vault.list({ category, query, limit }) — enumerate vault entries
// =============================================================================

/**
 * Enumerate vault media via IMPL-002's `listMedia`, mapped onto the strict
 * VaultListOutput item shape.
 *
 * Flow: parse input (Zod) -> call deps.listMedia -> map raw items -> parse
 * output (Zod) -> return.
 *
 * @param input - { category, query?, limit? }.
 * @param deps - vault root + injected listMedia.
 * @returns { ok:true, items[] } or a BridgeError.
 */
export async function listVaultHandler(
  input: VaultListInput,
  deps: ReadOnlyHandlerDeps,
): Promise<VaultListOutput> {
  // IMPL-021 policy gate: enforcePolicy() consults policy.requiresApproval()
  // — an allow-list method returns false here (fast path, never prompts).
  await enforcePolicy('vault.list', deps);

  const parsed = VaultListInputSchema.safeParse(input);
  if (!parsed.success) {
    return VaultListOutputSchema.parse(
      bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
    );
  }

  const { category, query, limit } = parsed.data;

  let raw: RawMediaItem[];
  try {
    raw = await deps.listMedia({
      category,
      query,
      limit,
      vaultRoot: deps.vaultRoot,
    });
  } catch (err) {
    return VaultListOutputSchema.parse(
      bridgeError('internal', `failed to enumerate vault media: ${(err as Error).message}`),
    );
  }

  const items = (Array.isArray(raw) ? raw : []).map((it) => {
    const itemCategory =
      category !== 'all' ? toItemCategory(category) : null;
    return {
      path: it.path,
      name: it.name,
      category: itemCategory ?? inferCategory(it.name),
      ...(typeof it.sizeBytes === 'number' ? { sizeBytes: it.sizeBytes } : {}),
      ...(it.mtime ? { modifiedAt: it.mtime } : {}),
    };
  });

  return VaultListOutputSchema.parse({ ok: true as const, items });
}

// =============================================================================
// 3. vault.readMedia(path) — read + size-check a vault media file
// =============================================================================

/**
 * Read a vault media file's metadata, enforcing the 5 MB cap.
 *
 * Per the IMPL-017 VaultReadMediaOutputSchema contract, the success shape is
 * `{ assetUrl, mimeType?, sizeBytes? }` — the bridge returns a resolvable URL
 * (not inline base64) so the renderer streams the bytes through the asset
 * protocol rather than marshaling megabytes across the Comlink boundary. The
 * file IS read (Buffer) to confirm it exists + is readable before returning,
 * and the read is guarded by a `stat`-based 5 MB cap to bound memory.
 *
 * Flow: parse input (Zod) -> guard resolved path -> stat (reject notFound +
 * reject >5MB with explicit message) -> readFile (confirm readability) ->
 * buildAssetUrl + mimeType + sizeBytes -> parse output (Zod) -> return.
 *
 * @param input - { path } — a vault-relative media path.
 * @param deps - vault root + injected fs.
 * @returns { ok:true, assetUrl, mimeType, sizeBytes } or a BridgeError.
 */
export async function readMediaHandler(
  input: VaultReadMediaInput,
  deps: ReadOnlyHandlerDeps,
): Promise<VaultReadMediaOutput> {
  // IMPL-021 policy gate: enforcePolicy() consults policy.requiresApproval()
  // — an allow-list method returns false here (fast path, never prompts).
  await enforcePolicy('vault.readMedia', deps);

  const parsed = VaultReadMediaInputSchema.safeParse(input);
  if (!parsed.success) {
    return VaultReadMediaOutputSchema.parse(
      bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
    );
  }

  const root = mediaRoot(deps.vaultRoot);
  const absolutePath = assertWithinRoot(root, parsed.data.path);
  if (!absolutePath) {
    return VaultReadMediaOutputSchema.parse(
      bridgeError('denied', 'path escapes the vault media root'),
    );
  }

  // fs is injected by a Node-capable caller. The renderer omits it (this
  // handler is not reachable there), so fail-soft with a BridgeError rather
  // than importing node:fs/promises into the client bundle (build-fix
  // 2026-05-31). Documented contract: "vault.readMedia returns its handler's
  // filesystem error" when fs is absent (see HtmlPreview.buildBridgeDeps).
  const fs = deps.fs;
  if (!fs) {
    return VaultReadMediaOutputSchema.parse(
      bridgeError(
        'internal',
        'media read is unavailable in this context (no filesystem dependency injected)',
      ),
    );
  }

  // stat first — reject not-found + oversized files BEFORE reading bytes.
  let sizeBytes: number;
  try {
    const st = await fs.stat(absolutePath);
    if (!st.isFile()) {
      return VaultReadMediaOutputSchema.parse(
        bridgeError('notFound', 'path is not a file'),
      );
    }
    sizeBytes = st.size;
  } catch {
    return VaultReadMediaOutputSchema.parse(
      bridgeError('notFound', 'media file not found'),
    );
  }

  if (sizeBytes > MAX_READ_MEDIA_BYTES) {
    return VaultReadMediaOutputSchema.parse(
      bridgeError(
        'invalidInput',
        `media file too large to read: ${sizeBytes} bytes exceeds the ${MAX_READ_MEDIA_BYTES}-byte (5 MB) cap — use resolveMedia for an asset URL instead`,
      ),
    );
  }

  // Read the bytes to confirm the file is readable (binary-safe). The bytes are
  // NOT marshaled across the bridge per the schema contract; the assetUrl is.
  try {
    await fs.readFile(absolutePath);
  } catch {
    return VaultReadMediaOutputSchema.parse(
      bridgeError('internal', 'media file could not be read'),
    );
  }

  const result = {
    ok: true as const,
    assetUrl: buildAssetUrl(absolutePath),
    mimeType: getMimeType(absolutePath),
    sizeBytes,
  };
  return VaultReadMediaOutputSchema.parse(result);
}

// =============================================================================
// State + Event handler factories (P7c-2 / IMPL-019b)
//
// Unlike the read-only handlers above (pure functions over fs + a vaultRoot),
// the state/event handlers close over stateful deps — an IndexedDB-backed
// StateStore and an in-memory EventEmitter, one of each per parent-endpoint
// instance (so artifacts are isolated). Each factory returns a handler closure
// that createParentEndpoint(deps) wires into the bridge surface.
// =============================================================================

/**
 * Dependencies the state.save / state.load handlers operate over.
 *
 * `sessionId` + `artifactId` are the scoping coordinates: every user key is
 * rewritten to `canvas:{sessionId}:{artifactId}:{userKey}` BEFORE it reaches the
 * store, so one artifact can NEVER read another's state even though they share a
 * single IndexedDB object store.
 */
export interface StateHandlerDeps extends PolicyDeps {
  /**
   * The active chat/canvas session id (scoping coordinate — also the policy
   * approval-cache key per IMPL-021). Required here (it scopes IndexedDB keys),
   * which satisfies PolicyDeps' optional `sessionId`.
   */
  sessionId: string;
  /** The canvas artifact id (scoping coordinate). */
  artifactId: string;
  /** The IndexedDB-backed key-value store (state-store.ts). */
  stateStore: StateStore;
  // PolicyDeps also adds optional `requestApproval` — state.save (DEFAULT_DENY)
  // calls enforcePolicy and fails closed without it; state.load is allow-listed.
}

/**
 * Dependencies the events.emit / events.on handlers operate over.
 *
 * `eventEmitter` is the per-endpoint in-memory pub-sub. The optional side-effect
 * callbacks let the renderer subscribe parent-side logic to specific iframe
 * events WITHOUT the iframe knowing — e.g. IMPL-024 passes `onConsoleEvent` so
 * `events.emit('console', entry)` from in-iframe code is relayed to
 * canvasStore.appendConsoleEntry (FIND-015/016 parent-endpoint architecture).
 */
export interface EventHandlerDeps extends PolicyDeps {
  /** The per-endpoint in-memory event emitter (event-emitter.ts). */
  eventEmitter: EventEmitter;
  /**
   * Optional parent-side side-effect for the canonical `console` event
   * (IMPL-024 console relay). Invoked AFTER the emitter fan-out so in-iframe
   * subscribers and the parent both observe the event.
   */
  onConsoleEvent?: (payload: unknown) => void;
  /**
   * Optional parent-side side-effect for the canonical `selection` event
   * (visual-editor forwarding; selection.select itself stays notImplemented
   * until IMPL-019c, but a raw `events.emit('selection', …)` can already be
   * relayed when this is supplied).
   */
  onSelectionEvent?: (payload: unknown) => void;
  // PolicyDeps adds optional `sessionId` + `requestApproval`. events.emit
  // (DEFAULT_DENY) calls enforcePolicy and fails closed without an approval
  // mechanism; events.on (DEFAULT_ALLOW) passes through instantly.
}

/**
 * The KEY-SCOPING discipline (FIND-015/016). Rewrites a validated user key into
 * the artifact-scoped IndexedDB key. The `canvas:` prefix + the two coordinates
 * guarantee cross-artifact isolation. Exported so a unit test can assert the
 * exact format.
 *
 * @param sessionId - active session id
 * @param artifactId - canvas artifact id
 * @param userKey - the (already Zod-validated) user-supplied key
 * @returns `canvas:{sessionId}:{artifactId}:{userKey}`
 */
export function scopeStateKey(
  sessionId: string,
  artifactId: string,
  userKey: string,
): string {
  return `canvas:${sessionId}:${artifactId}:${userKey}`;
}

/**
 * Build the state.save handler. Validates input (Zod) -> scopes the key ->
 * delegates to stateStore.save -> validates output (Zod). A StateStoreError is
 * mapped onto the right BridgeError code (valueTooLarge -> invalidInput, io ->
 * internal); any other throw -> internal.
 */
export function createSaveStateHandler(
  deps: StateHandlerDeps,
): (input: StateSaveInput) => Promise<StateSaveOutput> {
  return async (input: StateSaveInput): Promise<StateSaveOutput> => {
    // IMPL-021 policy gate (DEFAULT_DENY): enforcePolicy() -> requiresApproval()
    // returns true, so this requires a one-time per-session approval; it throws
    // PermissionDeniedError on refusal / missing approval mechanism.
    await enforcePolicy('state.save', deps);

    const parsed = StateSaveInputSchema.safeParse(input);
    if (!parsed.success) {
      return StateSaveOutputSchema.parse(
        bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
      );
    }
    const scopedKey = scopeStateKey(deps.sessionId, deps.artifactId, parsed.data.key);
    try {
      await deps.stateStore.save(scopedKey, parsed.data.value);
    } catch (err) {
      if (err instanceof StateStoreError) {
        const code = err.kind === 'io' ? 'internal' : 'invalidInput';
        return StateSaveOutputSchema.parse(bridgeError(code, err.message));
      }
      return StateSaveOutputSchema.parse(
        bridgeError('internal', err instanceof Error ? err.message : 'state save failed'),
      );
    }
    return StateSaveOutputSchema.parse({ ok: true as const, saved: true as const });
  };
}

/**
 * Build the state.load handler. Validates input (Zod) -> scopes the key ->
 * delegates to stateStore.load -> validates output (Zod). Returns
 * `{ found:false }` for an absent key (distinct from a stored `null`).
 */
export function createLoadStateHandler(
  deps: StateHandlerDeps,
): (input: StateLoadInput) => Promise<StateLoadOutput> {
  return async (input: StateLoadInput): Promise<StateLoadOutput> => {
    // IMPL-021 policy gate: enforcePolicy() consults policy.requiresApproval()
    // — an allow-list method returns false here (fast path, never prompts).
    await enforcePolicy('state.load', deps);

    const parsed = StateLoadInputSchema.safeParse(input);
    if (!parsed.success) {
      return StateLoadOutputSchema.parse(
        bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
      );
    }
    const scopedKey = scopeStateKey(deps.sessionId, deps.artifactId, parsed.data.key);
    let result: { found: boolean; value?: unknown };
    try {
      result = await deps.stateStore.load(scopedKey);
    } catch (err) {
      return StateLoadOutputSchema.parse(
        bridgeError('internal', err instanceof Error ? err.message : 'state load failed'),
      );
    }
    return StateLoadOutputSchema.parse(
      result.found
        ? { ok: true as const, found: true, value: result.value }
        : { ok: true as const, found: false },
    );
  };
}

/**
 * Build the events.emit handler — the iframe -> parent direction.
 *
 * Validates input (Zod) -> fans the payload out to every parent-side subscriber
 * registered on the emitter -> triggers the canonical side-effect callback when
 * the event name matches (`console` -> onConsoleEvent, `selection` ->
 * onSelectionEvent). This is the FIND-015/016 parent-endpoint architecture:
 * in-iframe `events.emit('console', entry)` reaches canvasStore via the dep
 * callback IMPL-024 will supply.
 */
export function createEmitEventHandler(
  deps: EventHandlerDeps,
): (input: EventsEmitInput) => Promise<EventsEmitOutput> {
  return async (input: EventsEmitInput): Promise<EventsEmitOutput> => {
    // IMPL-021 policy gate (DEFAULT_DENY): enforcePolicy() -> requiresApproval()
    // returns true, so this requires a one-time per-session approval; it throws
    // PermissionDeniedError on refusal / missing approval mechanism.
    await enforcePolicy('events.emit', deps);

    const parsed = EventsEmitInputSchema.safeParse(input);
    if (!parsed.success) {
      return EventsEmitOutputSchema.parse(
        bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
      );
    }
    const { name, payload } = parsed.data;
    try {
      // (1) Fan out to every parent-side subscriber registered for this name.
      deps.eventEmitter.emit(name, payload);
      // (2) Trigger canonical parent-side side-effects (IMPL-024 relay wiring).
      if (name === 'console') deps.onConsoleEvent?.(payload);
      if (name === 'selection') deps.onSelectionEvent?.(payload);
    } catch (err) {
      return EventsEmitOutputSchema.parse(
        bridgeError('internal', err instanceof Error ? err.message : 'event emit failed'),
      );
    }
    return EventsEmitOutputSchema.parse({ ok: true as const, emitted: true as const });
  };
}

/**
 * Build the events.on handler — the parent -> iframe direction.
 *
 * Validates the input name (Zod) — the `handler` is a Comlink.proxy callback and
 * is NOT JSON-serializable, so it is type-checked, not Zod-validated (see
 * EventsOnInputSchema). Registers the proxy on the emitter and returns a
 * subscriptionId. The returned unsubscribe is tracked in a closure-scoped map so
 * a future events.off (IMPL-019c+) can resolve + invoke it; for now the id is the
 * acknowledgement the schema requires.
 */
export function createOnEventHandler(
  deps: EventHandlerDeps,
): (input: EventsOnInput, handler: BridgeEventHandler) => Promise<EventsOnOutput> {
  // subscriptionId -> unsubscribe, so a later events.off can tear down by id.
  const subscriptions = new Map<string, Unsubscribe>();
  let counter = 0;

  return async (
    input: EventsOnInput,
    handler: BridgeEventHandler,
  ): Promise<EventsOnOutput> => {
    // IMPL-021 policy gate: enforcePolicy() consults policy.requiresApproval()
    // — an allow-list method returns false here (fast path, never prompts).
    await enforcePolicy('events.on', deps);

    const parsed = EventsOnInputSchema.safeParse(input);
    if (!parsed.success) {
      return EventsOnOutputSchema.parse(
        bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
      );
    }
    if (typeof handler !== 'function') {
      return EventsOnOutputSchema.parse(
        bridgeError('invalidInput', 'events.on requires a handler function'),
      );
    }
    counter += 1;
    const subscriptionId = `sub-${parsed.data.name}-${counter}`;
    try {
      const unsubscribe = deps.eventEmitter.on(parsed.data.name, handler);
      subscriptions.set(subscriptionId, unsubscribe);
    } catch (err) {
      return EventsOnOutputSchema.parse(
        bridgeError('internal', err instanceof Error ? err.message : 'event subscribe failed'),
      );
    }
    return EventsOnOutputSchema.parse({ ok: true as const, subscriptionId });
  };
}

// =============================================================================
// 4. tools.invoke(name, args) — call an MCP tool, routed through canUseTool
//    (P7c-3 / IMPL-019c)
// =============================================================================

/**
 * The renderer-side IPC function that round-trips a tool call to the sidecar's
 * active `boundCanUseTool` reference. This is `canvasBridgeToolCall` from
 * `src/lib/ipc/canvas-bridge.ts` — injected as a dependency so the handler is
 * unit-testable without a live Tauri runtime AND so the bridge module never
 * imports a Node `.mjs` permission factory.
 *
 * CRITICAL (FIND-001 + Codex #4152): there is NO renderer-side canUseTool. The
 * ONLY permission decision happens in the sidecar, against the SAME bound
 * function the active SDK query uses. This dep is the single seam to that path.
 */
export type InvokeToolFn = (args: {
  tool: string;
  args: unknown;
  sessionId: string;
  conversationId: string;
}) => Promise<unknown>;

/**
 * Dependencies the tools.invoke handler operates over. The `sessionId` +
 * `conversationId` are the coordinates the sidecar uses to resolve the active
 * `boundCanUseTool`; `invokeToolFn` is the IPC seam (canvasBridgeToolCall).
 */
export interface ToolsHandlerDeps extends PolicyDeps {
  /**
   * The active session id (carried to the sidecar for parity / observability —
   * also the IMPL-021 policy approval-cache key). Required here, satisfying
   * PolicyDeps' optional `sessionId`.
   */
  sessionId: string;
  /** The conversation key the sidecar uses to resolve the bound canUseTool. */
  conversationId: string;
  /** The renderer->sidecar IPC seam (canvasBridgeToolCall). */
  invokeToolFn: InvokeToolFn;
  // PolicyDeps also adds optional `requestApproval`. tools.invoke (DEFAULT_DENY)
  // is gated PER-TOOLNAME (FIND-007) — see the handler. This bridge approval is
  // SEPARATE FROM the sidecar canUseTool the IPC seam routes through (FIND-036).
}

/**
 * Build the tools.invoke handler — the iframe -> parent -> sidecar direction.
 *
 * Flow: parse input (Zod) -> `await deps.invokeToolFn({ tool, args, sessionId,
 * conversationId })` (which crosses the Tauri boundary into the sidecar's
 * boundCanUseTool) -> wrap the resolved value as `{ ok:true, result }` ->
 * parse output (Zod) -> return.
 *
 * ERROR MAPPING:
 *   - Zod input rejection            -> `invalidInput` BridgeError
 *   - invokeToolFn rejects with a message containing 'den' (canUseTool denial)
 *                                    -> `denied` BridgeError
 *   - any other invokeToolFn throw   -> `internal` BridgeError (the explicit
 *                                       'no active canUseTool for conversation'
 *                                       lookup-miss message is surfaced verbatim)
 *
 * There is NO silent default-allow path: a missing active query surfaces as an
 * `internal` BridgeError carrying the sidecar's explicit lookup-miss message.
 */
export function createInvokeToolHandler(
  deps: ToolsHandlerDeps,
): (input: ToolsInvokeInput) => Promise<ToolsInvokeOutput> {
  return async (input: ToolsInvokeInput): Promise<ToolsInvokeOutput> => {
    const parsed = ToolsInvokeInputSchema.safeParse(input);
    if (!parsed.success) {
      return ToolsInvokeOutputSchema.parse(
        bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
      );
    }

    // IMPL-021 policy gate (DEFAULT_DENY, gated PER-TOOLNAME per FIND-007):
    // enforcePolicy() -> requiresApproval('tools.invoke', sessionId, toolName)
    // returns true unless this exact (session, tool) was already approved. Runs
    // AFTER Zod parse (so the validated tool name keys the approval cache) but
    // BEFORE the IPC seam. Throws PermissionDeniedError on refusal / missing
    // approval mechanism. SEPARATE FROM the sidecar canUseTool the seam routes
    // through (defense-in-depth, FIND-036) — this NEVER bypasses canUseTool.
    await enforcePolicy('tools.invoke', deps, parsed.data.name);

    let result: unknown;
    try {
      result = await deps.invokeToolFn({
        tool: parsed.data.name,
        args: parsed.data.args ?? {},
        sessionId: deps.sessionId,
        conversationId: deps.conversationId,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // A canUseTool denial round-trips as a rejected IPC with a 'denied'-flavored
      // message; map it onto the `denied` code so the iframe can distinguish a
      // user/permission refusal from an internal failure. Everything else
      // (including the explicit 'no active canUseTool for conversation'
      // lookup-miss) maps to `internal` — NEVER silently allowed.
      const code = /\bden(y|ied|ial)\b/i.test(message) ? 'denied' : 'internal';
      return ToolsInvokeOutputSchema.parse(bridgeError(code, message));
    }

    return ToolsInvokeOutputSchema.parse({ ok: true as const, result: result ?? null });
  };
}

// =============================================================================
// 9. selection.select(payload) — visual-editor: iframe forwards a DOM selection
//    (P7c-3 / IMPL-019c — absorbed from IMPL-019d per AMENDMENT 2026-05-03 A1)
// =============================================================================

/**
 * Dependencies the selection.select handler operates over.
 *
 * `onSelectionEvent` is the parent-side side-effect IMPL-025 will wire to
 * `canvasStore.recordSelection`. It is OPTIONAL — a missing dep is a graceful
 * no-op (the handler still returns `{ ok:true, accepted:true }`), so the bridge
 * acknowledges the selection even before the consumer is wired.
 *
 * NOTE: this is a SECOND, dedicated route to `onSelectionEvent`, distinct from
 * `createEmitEventHandler`'s `events.emit('selection', …)` relay (IMPL-019b).
 * Both feed the same callback; selection.select is the typed, first-class
 * method the visual editor calls directly.
 */
export interface SelectionHandlerDeps extends PolicyDeps {
  /**
   * Optional parent-side side-effect — invoked with the validated selection
   * payload. IMPL-025 wires this to canvasStore.recordSelection. Missing = no-op.
   */
  onSelectionEvent?: (payload: SelectionSelectInput) => void;
  // PolicyDeps adds optional `sessionId` + `requestApproval`. selection.select
  // (DEFAULT_DENY) calls enforcePolicy and fails closed without an approval
  // mechanism (a DOM selection forwarded to the agent is a parent-app mutation).
}

/**
 * Build the selection.select handler — the iframe -> parent direction
 * (Cursor visual-editor pattern, THE differentiator per oracle research).
 *
 * Flow: parse input (Zod) -> invoke `deps.onSelectionEvent?.(payload)` DIRECTLY
 * (FIND-015/016 architectural correction — NOT an events.on indirection) ->
 * return `{ ok:true, accepted:true }`.
 *
 * The dep callback is optional: a missing `onSelectionEvent` is a graceful
 * no-op that still returns success.
 */
export function createSelectionSelectHandler(
  deps: SelectionHandlerDeps,
): (input: SelectionSelectInput) => Promise<SelectionSelectOutput> {
  return async (input: SelectionSelectInput): Promise<SelectionSelectOutput> => {
    // IMPL-021 policy gate (DEFAULT_DENY): enforcePolicy() -> requiresApproval()
    // returns true, so this requires a one-time per-session approval; it throws
    // PermissionDeniedError on refusal / missing approval mechanism.
    await enforcePolicy('selection.select', deps);

    const parsed = SelectionSelectInputSchema.safeParse(input);
    if (!parsed.success) {
      return SelectionSelectOutputSchema.parse(
        bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
      );
    }
    try {
      // Direct dep invocation (graceful no-op if absent).
      deps.onSelectionEvent?.(parsed.data);
    } catch (err) {
      return SelectionSelectOutputSchema.parse(
        bridgeError('internal', err instanceof Error ? err.message : 'selection relay failed'),
      );
    }
    return SelectionSelectOutputSchema.parse({ ok: true as const, accepted: true as const });
  };
}

// =============================================================================
// 10. vault.proposeWrite({ path, contents, summary? }) — propose (NEVER write)
//     a canvas-generated vault file. The AI-WITH-YOU seam (P10 / IMPL-028).
// =============================================================================

/**
 * The renderer-side function that ENQUEUES a write proposal (it does NOT write).
 * Injected as a dependency so the handler is unit-testable without a live store
 * AND so the bridge module never imports the Zustand store directly. In
 * production this is `canvasStore.enqueueWriteProposal` — it stages a
 * {@link WriteProposal} in `canvasStore.pendingWrites` for VaultWritePreviewPanel
 * to surface; the ACTUAL filesystem write happens ONLY later in
 * `canvasStore.applyProposal` after the user clicks Apply.
 *
 * AI-WITH-YOU INVARIANT (`docs/design/reference/ai-with-you-gate.md` violation #7,
 * `silent-capture-or-edit`): this function returns a proposal id; it MUST NEVER
 * write to disk. The handler below calls ONLY this — never `writeFile`, never a
 * Tauri write IPC, never `fs`.
 *
 * @returns the id of the enqueued proposal.
 */
export type EnqueueWriteProposalFn = (input: {
  path: string;
  contents: string;
  summary?: string;
}) => string;

/**
 * Dependencies the proposeWrite handler operates over. `enqueueWriteProposal` is
 * the ONLY side-effect seam — and it is an ENQUEUE, not a write.
 */
export interface ProposeWriteHandlerDeps extends PolicyDeps {
  /**
   * The enqueue seam (canvasStore.enqueueWriteProposal). REQUIRED when wired —
   * absent in the no-deps inert stub. It stages the proposal; it never writes.
   */
  enqueueWriteProposal: EnqueueWriteProposalFn;
  // PolicyDeps adds optional `sessionId` + `requestApproval`. vault.proposeWrite
  // (DEFAULT_DENY) calls enforcePolicy and fails closed without an approval
  // mechanism — defense-in-depth so the proposal-staging itself is gated.
}

/**
 * Build the vault.proposeWrite handler — the iframe -> parent direction.
 *
 * Flow: enforcePolicy (DEFAULT_DENY — approval gate) -> parse input (Zod;
 * SafePathSchema rejects traversal/absolute, contents capped at 5 MB) ->
 * `deps.enqueueWriteProposal(...)` (ENQUEUE ONLY — NEVER a filesystem write) ->
 * return `{ ok:true, proposalId, status:'pending' }`.
 *
 * CRITICAL (AI-WITH-YOU rule #7 `silent-capture-or-edit`): this handler MUST
 * NOT write to the vault. It calls `enqueueWriteProposal` and nothing else —
 * there is NO `writeFile`/`writeTextFile`/Tauri-write path here. The real write
 * is the user's explicit Apply click in VaultWritePreviewPanel, which routes
 * through `canvasStore.applyProposal`. A unit test asserts zero write-IPC calls.
 */
export function createProposeWriteHandler(
  deps: ProposeWriteHandlerDeps,
): (input: ProposeWriteInput) => Promise<ProposeWriteOutput> {
  return async (input: ProposeWriteInput): Promise<ProposeWriteOutput> => {
    // IMPL-021 policy gate (DEFAULT_DENY): enforcePolicy() -> requiresApproval()
    // returns true, so staging a proposal requires a one-time per-session
    // approval; it throws PermissionDeniedError on refusal / missing mechanism.
    await enforcePolicy('vault.proposeWrite', deps);

    const parsed = ProposeWriteInputSchema.safeParse(input);
    if (!parsed.success) {
      return ProposeWriteOutputSchema.parse(
        bridgeError('invalidInput', parsed.error.issues[0]?.message ?? 'invalid input'),
      );
    }

    let proposalId: string;
    try {
      // ENQUEUE ONLY — this stages a pending proposal; it NEVER writes to disk.
      proposalId = deps.enqueueWriteProposal({
        path: parsed.data.path,
        contents: parsed.data.contents,
        summary: parsed.data.summary,
      });
    } catch (err) {
      return ProposeWriteOutputSchema.parse(
        bridgeError('internal', err instanceof Error ? err.message : 'propose write failed'),
      );
    }

    return ProposeWriteOutputSchema.parse({
      ok: true as const,
      proposalId,
      status: 'pending' as const,
    });
  };
}
