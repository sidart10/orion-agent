/**
 * OrionBridge — public entry point (P7a / IMPL-017, read-only handlers / IMPL-019a,
 * state + events / IMPL-019b, tools.invoke + selection.select / IMPL-019c)
 *
 * Re-exports the typed surface + all Zod schemas, and provides
 * `createParentEndpoint(deps)` that returns an OrionBridge.
 *
 *   - READ-ONLY methods (IMPL-019a, LIVE):
 *       resolveMedia, vault.list, vault.readMedia
 *   - STATE + EVENT methods (IMPL-019b, LIVE):
 *       state.save, state.load, events.emit, events.on
 *   - TOOLS + SELECTION methods (IMPL-019c, LIVE):
 *       tools.invoke (routes through the sidecar's active boundCanUseTool —
 *       FIND-001/Codex #4152), selection.select (forwards to onSelectionEvent)
 *   - WRITE PROPOSAL (IMPL-028): vault.proposeWrite (enqueues a proposal via the
 *       `enqueueWriteProposal` dep; never writes to disk)
 *
 * Method liveness scales to the deps supplied; with no deps every method is a
 * `notImplemented` stub (IMPL-017 inert contract). tools.invoke is LIVE only
 * when the `invokeToolFn` IPC seam is supplied (the permission decision happens
 * in the SIDECAR, never the renderer).
 *
 * IMPL-018 wires the live Comlink endpoint (`Comlink.expose(...)`) against a
 * private MessageChannel. This module composes the handler closures the endpoint
 * exposes. When deps are omitted (`createParentEndpoint()` with no args), EVERY
 * method falls back to a `notImplemented` stub, preserving the IMPL-017 contract
 * for any caller that has not yet supplied a vault/state context.
 *
 * LIBRARY-FIRST (AGENTS.md (Repo workflow)): the actual
 * postMessage transport is Comlink (`comlink` npm) and the state persistence is
 * `idb` — we never hand-roll an RPC layer or the raw IndexedDB dance. This module
 * defines the *surface*; IMPL-018 connects it with
 * `Comlink.expose(createParentEndpoint(deps), endpoint)`.
 */

import type { Endpoint } from 'comlink';
import type {
  OrionBridge,
  BridgeEventHandler,
  EventsOnInput,
  EventsOnOutput,
  StateSaveInput,
  StateSaveOutput,
  StateLoadInput,
  StateLoadOutput,
  EventsEmitInput,
  EventsEmitOutput,
  ToolsInvokeInput,
  ToolsInvokeOutput,
  SelectionSelectInput,
  SelectionSelectOutput,
  ProposeWriteInput,
  ProposeWriteOutput,
} from './types';
import type { BridgeError } from './schemas';
import {
  resolveMediaHandler,
  listVaultHandler,
  readMediaHandler,
  createSaveStateHandler,
  createLoadStateHandler,
  createEmitEventHandler,
  createOnEventHandler,
  createInvokeToolHandler,
  createSelectionSelectHandler,
  createProposeWriteHandler,
  type ReadOnlyHandlerDeps,
  type StateHandlerDeps,
  type EventHandlerDeps,
  type ToolsHandlerDeps,
  type SelectionHandlerDeps,
  type ProposeWriteHandlerDeps,
  type InvokeToolFn,
  type EnqueueWriteProposalFn,
} from './handlers';
import { createStateStore, type StateStore } from './state-store';
import { createEventEmitter, type EventEmitter } from './event-emitter';
import type { ApprovalRequestFn } from './policy';

// ---- Re-export the typed surface ------------------------------------------
export type {
  OrionBridge,
  OrionBridgeVault,
  OrionBridgeTools,
  OrionBridgeState,
  OrionBridgeEvents,
  OrionBridgeSelection,
  BridgeEventHandler,
  ResolveMediaInput,
  ResolveMediaOutput,
  VaultListInput,
  VaultListOutput,
  VaultReadMediaInput,
  VaultReadMediaOutput,
  ToolsInvokeInput,
  ToolsInvokeOutput,
  StateSaveInput,
  StateSaveOutput,
  StateLoadInput,
  StateLoadOutput,
  EventsEmitInput,
  EventsEmitOutput,
  EventsOnInput,
  EventsOnOutput,
  SelectionSelectInput,
  SelectionSelectOutput,
  ProposeWriteInput,
  ProposeWriteOutput,
} from './types';

// ---- Re-export the read-only handler surface (IMPL-019a) -------------------
export {
  resolveMediaHandler,
  listVaultHandler,
  readMediaHandler,
  buildAssetUrl,
  assertWithinRoot,
  MAX_READ_MEDIA_BYTES,
} from './handlers';
export type {
  ReadOnlyHandlerDeps,
  ListMediaFn,
  RawMediaItem,
  ReadMediaFsDeps,
} from './handlers';

// ---- Re-export the state + event handler surface (IMPL-019b) ---------------
export {
  createSaveStateHandler,
  createLoadStateHandler,
  createEmitEventHandler,
  createOnEventHandler,
  scopeStateKey,
} from './handlers';
export type { StateHandlerDeps, EventHandlerDeps } from './handlers';

// ---- Re-export the tools.invoke + selection.select surface (IMPL-019c) ------
export {
  createInvokeToolHandler,
  createSelectionSelectHandler,
} from './handlers';
export type { ToolsHandlerDeps, SelectionHandlerDeps, InvokeToolFn } from './handlers';

// ---- Re-export the vault.proposeWrite surface (IMPL-028) -------------------
export { createProposeWriteHandler } from './handlers';
export type { ProposeWriteHandlerDeps, EnqueueWriteProposalFn } from './handlers';

// ---- Re-export the approval policy surface (IMPL-021) ----------------------
export {
  DEFAULT_ALLOW,
  DEFAULT_DENY,
  requiresApproval,
  cacheApproval,
  approvalCacheKey,
  enforcePolicy,
  resetApprovalsForTests,
  PermissionDeniedError,
} from './policy';
export type {
  BridgeMethodName,
  MethodName,
  ApprovalRequest,
  ApprovalRequestFn,
  PolicyDeps,
} from './policy';

// ---- Re-export the state store + event emitter (IMPL-019b) -----------------
export {
  createStateStore,
  StateStoreError,
  DB_NAME,
  STORE_NAME,
  DB_VERSION,
  MAX_STATE_VALUE_BYTES,
  save as stateStoreSave,
  load as stateStoreLoad,
  deleteKey as stateStoreDelete,
  list as stateStoreList,
} from './state-store';
export type { StateStore, StateStoreCtx, StateLoadResult } from './state-store';
export { createEventEmitter } from './event-emitter';
export type { EventEmitter, EventHandler, Unsubscribe } from './event-emitter';

// ---- Re-export every schema (validation surface) --------------------------
export {
  BridgeErrorSchema,
  JsonValueSchema,
  ResolveMediaInputSchema,
  ResolveMediaOutputSchema,
  VaultListInputSchema,
  VaultListOutputSchema,
  VaultReadMediaInputSchema,
  VaultReadMediaOutputSchema,
  ToolsInvokeInputSchema,
  ToolsInvokeOutputSchema,
  StateSaveInputSchema,
  StateSaveOutputSchema,
  StateLoadInputSchema,
  StateLoadOutputSchema,
  EventsEmitInputSchema,
  EventsEmitOutputSchema,
  EventsOnInputSchema,
  EventsOnOutputSchema,
  SelectionSelectInputSchema,
  SelectionSelectOutputSchema,
  ProposeWriteInputSchema,
  ProposeWriteOutputSchema,
} from './schemas';
export type { BridgeError } from './schemas';

// =============================================================================
// Parent endpoint factory
// =============================================================================

/** The error every method resolves to when the deps it needs were not supplied. */
const NOT_IMPLEMENTED: BridgeError = {
  ok: false,
  error: {
    code: 'notImplemented',
    message: 'OrionBridge handler not implemented yet — vault.proposeWrite lands in IMPL-028',
  },
};

/**
 * The full dependency surface for a LIVE parent endpoint.
 *
 * Extends the IMPL-019a read-only deps (`vaultRoot`, `listMedia`, `fs`) with the
 * IMPL-019b state/event coordinates:
 *   - `sessionId` + `artifactId` — the state-scoping coordinates (every state key
 *     is rewritten to `canvas:{sessionId}:{artifactId}:{userKey}`).
 *   - `stateStore` — the IndexedDB-backed key-value store (optional; defaults to a
 *     fresh `createStateStore()` over the global IndexedDB if omitted).
 *   - `eventEmitter` — the in-memory pub-sub (optional; defaults to a fresh
 *     per-endpoint `createEventEmitter()` if omitted).
 *   - `onConsoleEvent` / `onSelectionEvent` — optional parent-side side-effects
 *     wired by later tasks (IMPL-024 console relay, visual-editor forwarding).
 *
 * Sub-shaped so a caller that already has `ReadOnlyHandlerDeps` can spread it in.
 */
export interface ParentEndpointDeps extends ReadOnlyHandlerDeps {
  /** Active session id — state-scoping coordinate (required for live state). */
  sessionId: string;
  /** Canvas artifact id — state-scoping coordinate (required for live state). */
  artifactId: string;
  /** IndexedDB-backed state store; defaults to createStateStore() if omitted. */
  stateStore?: StateStore;
  /** Per-endpoint event emitter; defaults to createEventEmitter() if omitted. */
  eventEmitter?: EventEmitter;
  /** Parent-side side-effect for the `console` event (IMPL-024 relay). */
  onConsoleEvent?: (payload: unknown) => void;
  /**
   * Parent-side side-effect for the visual-editor selection (IMPL-019c +
   * IMPL-025). Invoked by BOTH `selection.select` (typed, first-class) AND the
   * `events.emit('selection', …)` relay. Typed as the validated selection
   * payload (assignable to `unknown` for the event-relay path).
   */
  onSelectionEvent?: (payload: SelectionSelectInput) => void;
  /**
   * The renderer->sidecar IPC seam for `tools.invoke` (canvasBridgeToolCall).
   * When present, `tools.invoke` is LIVE and routes through the sidecar's active
   * `boundCanUseTool`. When absent, `tools.invoke` stays a `notImplemented` stub
   * (IMPL-017 inert contract). NEVER a renderer-side canUseTool (FIND-001/003).
   */
  invokeToolFn?: InvokeToolFn;
  /**
   * The conversation key the sidecar uses to resolve the active
   * `boundCanUseTool` (KEY RECONCILIATION: the sidecar registers it under
   * `conversationId = options.conversationId || id`). In the canvas the bridge
   * `sessionId` already IS `canvasStore.conversationId`, so this defaults to
   * `sessionId` when omitted. Supplied explicitly only if the two ever diverge.
   */
  conversationId?: string;
  /**
   * IMPL-021 approval-prompt seam (sandbox-by-default + ask-on-escape). The
   * parent app's permission UI: resolves `true` to approve a DEFAULT_DENY escape
   * (the handler then caches it per session + proceeds) or `false` to deny (the
   * handler throws `PermissionDeniedError`). OPTIONAL and graceful — when absent,
   * DEFAULT_DENY methods FAIL CLOSED (deny), preserving the IMPL-017 inert
   * contract while NEVER silently allowing a mutating method.
   *
   * `requestApproval` (with `sessionId`) is threaded into EVERY handler's
   * PolicyDeps below. Allow-list handlers ignore it (their methods never prompt).
   */
  requestApproval?: ApprovalRequestFn;
  /**
   * IMPL-028 AI-WITH-YOU seam for `vault.proposeWrite`. ENQUEUES a write proposal
   * (canvasStore.enqueueWriteProposal) — it NEVER writes to disk. When present,
   * `vault.proposeWrite` is LIVE: the iframe's proposed file is staged in
   * `canvasStore.pendingWrites` and surfaced in VaultWritePreviewPanel for the
   * user to Apply / Edit / Discard. When absent, `vault.proposeWrite` stays a
   * `notImplemented` stub (IMPL-017 inert contract). The ACTUAL filesystem write
   * lives in `canvasStore.applyProposal`, behind the user's explicit Apply click —
   * NEVER in the bridge handler (rule #7 `silent-capture-or-edit`).
   */
  enqueueWriteProposal?: EnqueueWriteProposalFn;
}

/** Type guard: are the IMPL-019b state/event coordinates present? */
function hasStateContext(
  deps: ReadOnlyHandlerDeps | ParentEndpointDeps,
): deps is ParentEndpointDeps {
  return (
    typeof (deps as ParentEndpointDeps).sessionId === 'string' &&
    typeof (deps as ParentEndpointDeps).artifactId === 'string'
  );
}

/**
 * Build a parent OrionBridge endpoint.
 *
 * Method liveness depends on the deps supplied:
 *   - With `ReadOnlyHandlerDeps` (vaultRoot + listMedia): the 3 READ-ONLY methods
 *     (resolveMedia, vault.list, vault.readMedia) are LIVE.
 *   - With `ParentEndpointDeps` (also sessionId + artifactId): the 2 STATE
 *     methods (state.save, state.load) + 2 EVENT methods (events.emit, events.on)
 *     + selection.select are ALSO LIVE — backed by the IMPL-019b IndexedDB store
 *     + in-memory emitter (+ the IMPL-019c onSelectionEvent relay).
 *   - tools.invoke goes LIVE only when `invokeToolFn` is ALSO present (the
 *     canvasBridgeToolCall IPC seam); otherwise it stays a `notImplemented` stub.
 *   - vault.proposeWrite goes LIVE only when `enqueueWriteProposal` is ALSO
 *     present; otherwise it stays a `notImplemented` stub.
 *   - With NO deps: EVERY method is a `notImplemented` stub (IMPL-017 inert
 *     contract — lets IMPL-018 wire the endpoint before a context exists).
 *
 * @param deps - read-only deps, or the extended ParentEndpointDeps. Optional.
 * @returns an OrionBridge with live methods scaled to the deps supplied + stubs.
 */
export function createParentEndpoint(
  deps?: ReadOnlyHandlerDeps | ParentEndpointDeps,
): OrionBridge {
  // ---- State + event handlers (LIVE only when state coordinates present) ----
  let saveHandler: ((input: StateSaveInput) => Promise<StateSaveOutput>) | null = null;
  let loadHandler: ((input: StateLoadInput) => Promise<StateLoadOutput>) | null = null;
  let emitHandler: ((input: EventsEmitInput) => Promise<EventsEmitOutput>) | null = null;
  let onHandler:
    | ((input: EventsOnInput, handler: BridgeEventHandler) => Promise<EventsOnOutput>)
    | null = null;
  // selection.select is LIVE alongside the state/event block (IMPL-019c): it
  // shares the state-context gate (its onSelectionEvent dep lives there) and is
  // a graceful no-op when the callback is absent.
  let selectHandler: ((input: SelectionSelectInput) => Promise<SelectionSelectOutput>) | null = null;

  if (deps && hasStateContext(deps)) {
    // IMPL-021: the policy approval seam (sessionId + requestApproval) is threaded
    // into every handler's PolicyDeps. DEFAULT_DENY methods (state.save,
    // events.emit, selection.select, tools.invoke) consult it; DEFAULT_ALLOW
    // methods ignore it (they never prompt). A missing requestApproval fails the
    // DENY methods closed (deny-by-default) rather than silently allowing them.
    const requestApproval = deps.requestApproval;
    const stateDeps: StateHandlerDeps = {
      sessionId: deps.sessionId,
      artifactId: deps.artifactId,
      stateStore: deps.stateStore ?? createStateStore(),
      requestApproval,
    };
    const eventDeps: EventHandlerDeps = {
      eventEmitter: deps.eventEmitter ?? createEventEmitter(),
      onConsoleEvent: deps.onConsoleEvent,
      // The event-relay path types the selection payload as `unknown`; the
      // validated SelectionSelectInput is assignable to it.
      onSelectionEvent: deps.onSelectionEvent as ((payload: unknown) => void) | undefined,
      sessionId: deps.sessionId,
      requestApproval,
    };
    const selectionDeps: SelectionHandlerDeps = {
      onSelectionEvent: deps.onSelectionEvent,
      sessionId: deps.sessionId,
      requestApproval,
    };
    saveHandler = createSaveStateHandler(stateDeps);
    loadHandler = createLoadStateHandler(stateDeps);
    emitHandler = createEmitEventHandler(eventDeps);
    onHandler = createOnEventHandler(eventDeps);
    selectHandler = createSelectionSelectHandler(selectionDeps);
  }

  // ---- tools.invoke handler (LIVE only when the invokeToolFn IPC seam is
  // present — IMPL-019c). The permission decision happens in the SIDECAR, never
  // here (FIND-001/003). No invokeToolFn => notImplemented stub. ----
  let invokeHandler: ((input: ToolsInvokeInput) => Promise<ToolsInvokeOutput>) | null = null;
  if (deps && hasStateContext(deps) && deps.invokeToolFn) {
    const toolsDeps: ToolsHandlerDeps = {
      sessionId: deps.sessionId,
      // KEY RECONCILIATION: defaults to sessionId (= canvasStore.conversationId).
      conversationId: deps.conversationId ?? deps.sessionId,
      invokeToolFn: deps.invokeToolFn,
      // IMPL-021: the bridge-level per-toolName approval seam (SEPARATE FROM the
      // sidecar canUseTool invokeToolFn routes through — defense-in-depth).
      requestApproval: deps.requestApproval,
    };
    invokeHandler = createInvokeToolHandler(toolsDeps);
  }

  // ---- vault.proposeWrite handler (LIVE only when the enqueueWriteProposal
  // seam is present — IMPL-028). The handler ENQUEUES a proposal; it NEVER
  // writes to disk (AI-WITH-YOU rule #7). No enqueue seam => notImplemented
  // stub. The actual write is the user's Apply click (canvasStore.applyProposal),
  // NOT this handler. ----
  let proposeWriteHandler:
    | ((input: ProposeWriteInput) => Promise<ProposeWriteOutput>)
    | null = null;
  if (deps && hasStateContext(deps) && deps.enqueueWriteProposal) {
    const proposeWriteDeps: ProposeWriteHandlerDeps = {
      sessionId: deps.sessionId,
      enqueueWriteProposal: deps.enqueueWriteProposal,
      // IMPL-021: vault.proposeWrite (DEFAULT_DENY) consults the approval seam —
      // defense-in-depth so even STAGING a proposal is gated. Missing => fail-closed.
      requestApproval: deps.requestApproval,
    };
    proposeWriteHandler = createProposeWriteHandler(proposeWriteDeps);
  }

  const nullFrozen = <T extends object>(obj: T): T =>
    Object.freeze(Object.assign(Object.create(null), obj)) as T;

  const bridge: OrionBridge = {
    resolveMedia: deps
      ? (input) => resolveMediaHandler(input, deps)
      : async () => NOT_IMPLEMENTED,
    vault: {
      list: deps
        ? (input) => listVaultHandler(input, deps)
        : async () => NOT_IMPLEMENTED,
      readMedia: deps
        ? (input) => readMediaHandler(input, deps)
        : async () => NOT_IMPLEMENTED,
      // ---- vault.proposeWrite: LIVE (IMPL-028) when enqueueWriteProposal seam
      // present. ENQUEUES a proposal — NEVER writes (AI-WITH-YOU rule #7). ----
      proposeWrite: proposeWriteHandler ?? (async () => NOT_IMPLEMENTED),
    },
    // ---- State + events: LIVE (IMPL-019b) when state coordinates present ----
    state: {
      save: saveHandler ?? (async () => NOT_IMPLEMENTED),
      load: loadHandler ?? (async () => NOT_IMPLEMENTED),
    },
    events: {
      emit: emitHandler ?? (async () => NOT_IMPLEMENTED),
      on:
        onHandler ??
        (async (_input: EventsOnInput, _handler: BridgeEventHandler): Promise<EventsOnOutput> =>
          NOT_IMPLEMENTED),
    },
    // ---- tools.invoke: LIVE (IMPL-019c) when invokeToolFn seam present ------
    tools: {
      invoke: invokeHandler ?? (async () => NOT_IMPLEMENTED),
    },
    // ---- selection.select: LIVE (IMPL-019c) when state coordinates present --
    selection: {
      select: selectHandler ?? (async () => NOT_IMPLEMENTED),
    },
  };

  return nullFrozen({
    resolveMedia: bridge.resolveMedia,
    vault: nullFrozen(bridge.vault),
    state: nullFrozen(bridge.state),
    events: nullFrozen(bridge.events),
    tools: nullFrozen(bridge.tools),
    selection: nullFrozen(bridge.selection),
  });
}

/**
 * Security (#656): Exact allow-list of Comlink `APPLY` paths exposed to the
 * sandboxed preview iframe. Every other path (including prototype/constructor
 * traversal) and every mutating/constructing Comlink message type (`SET`,
 * `CONSTRUCT`, `ENDPOINT`, `GET`) is rejected before Comlink dispatches it.
 */
export const ALLOWED_BRIDGE_APPLY_PATHS: ReadonlySet<string> = new Set([
  'resolveMedia',
  'vault.list',
  'vault.readMedia',
  'vault.proposeWrite',
  'state.save',
  'state.load',
  'events.emit',
  'events.on',
  'tools.invoke',
  'selection.select',
]);

export function isAllowedBridgeComlinkMessage(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  const msg = data as Record<string, unknown>;
  const type = msg.type;
  if (type === 'RELEASE') return true;
  if (type !== 'APPLY') return false;
  const path = msg.path;
  if (!Array.isArray(path) || path.length === 0 || path.length > 2) return false;
  if (!path.every((seg) => typeof seg === 'string')) return false;
  return ALLOWED_BRIDGE_APPLY_PATHS.has(path.join('.'));
}

/**
 * Wrap a MessagePort in a Comlink Endpoint that strictly filters inbound RPC
 * messages against `isAllowedBridgeComlinkMessage` before Comlink sees them.
 */
export function createFilteredBridgeEndpoint(port: MessagePort): Endpoint {
  const listenerMap = new WeakMap<EventListenerOrEventListenerObject, EventListener>();

  return {
    postMessage(message: unknown, transfer?: Transferable[]) {
      if (transfer && transfer.length > 0) {
        port.postMessage(message, transfer);
      } else {
        port.postMessage(message);
      }
    },
    addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      if (type !== 'message') {
        port.addEventListener(type, listener, options);
        return;
      }
      const wrapped: EventListener = (event) => {
        const data = (event as MessageEvent).data;
        if (!isAllowedBridgeComlinkMessage(data)) {
          const id = data && typeof data === 'object' ? (data as Record<string, unknown>).id : undefined;
          if (id !== undefined) {
            port.postMessage({
              id,
              type: 'HANDLER',
              name: 'throw',
              value: {
                isError: true,
                value: {
                  message: 'Blocked disallowed OrionBridge RPC operation',
                  name: 'SecurityError',
                  stack: '',
                },
              },
            });
          }
          return;
        }
        if (typeof listener === 'function') {
          listener(event);
        } else {
          listener.handleEvent(event);
        }
      };
      listenerMap.set(listener, wrapped);
      port.addEventListener(type, wrapped, options);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
      const wrapped = listenerMap.get(listener);
      port.removeEventListener(type, wrapped ?? listener, options);
      if (wrapped) listenerMap.delete(listener);
    },
    start() {
      port.start();
    },
  };
}
