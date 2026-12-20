/**
 * OrionBridge — typed surface (P7a / IMPL-017)
 *
 * The parent<->iframe RPC contract exposed over Comlink. The SAME surface is
 * accessed from the child (iframe) via `Comlink.wrap()` and implemented by the
 * parent (renderer) via `Comlink.expose()`. Both sides see this one interface.
 *
 * TYPE <-> SCHEMA LOCK-STEP: every payload type is `z.infer<typeof XSchema>`
 * from ./schemas. Do NOT hand-write payload shapes here — that is how drift
 * begins (see IMPL-017 risks[].mitigation). If you need a new field, add it to
 * the Zod schema and it flows here automatically.
 *
 * The 9 v1 methods (vault.proposeWrite is added later in IMPL-028 -> 10 total):
 *   1. resolveMedia(path)            — vault path -> asset:// URL
 *   2. vault.list({category,...})    — enumerate vault media
 *   3. vault.readMedia(path)         — read a vault media file as a URL
 *   4. tools.invoke(name, args)      — call an MCP tool (via canUseTool, IMPL-021)
 *   5. state.save(key, value)        — persist artifact-scoped state
 *   6. state.load(key)               — read artifact-scoped state
 *   7. events.emit(name, payload)    — iframe -> parent fire-and-forget event
 *   8. events.on(name, handler)      — subscribe to parent -> iframe events
 *   9. selection.select(payload)     — visual-editor DOM selection forwarding
 *
 * INERT-UNTIL-WIRED (guardrail G-B): this type is DARK — not imported by any
 * live runtime path. IMPL-018 wires the endpoint; IMPL-019* implements handlers.
 *
 * @see ./schemas — the source of truth for every shape below
 */

import type { z } from 'zod';
import type {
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

// =============================================================================
// Schema-inferred payload types (single source of truth = ./schemas)
// =============================================================================

export type ResolveMediaInput = z.infer<typeof ResolveMediaInputSchema>;
export type ResolveMediaOutput = z.infer<typeof ResolveMediaOutputSchema>;

export type VaultListInput = z.infer<typeof VaultListInputSchema>;
export type VaultListOutput = z.infer<typeof VaultListOutputSchema>;

export type VaultReadMediaInput = z.infer<typeof VaultReadMediaInputSchema>;
export type VaultReadMediaOutput = z.infer<typeof VaultReadMediaOutputSchema>;

export type ToolsInvokeInput = z.infer<typeof ToolsInvokeInputSchema>;
export type ToolsInvokeOutput = z.infer<typeof ToolsInvokeOutputSchema>;

export type StateSaveInput = z.infer<typeof StateSaveInputSchema>;
export type StateSaveOutput = z.infer<typeof StateSaveOutputSchema>;

export type StateLoadInput = z.infer<typeof StateLoadInputSchema>;
export type StateLoadOutput = z.infer<typeof StateLoadOutputSchema>;

export type EventsEmitInput = z.infer<typeof EventsEmitInputSchema>;
export type EventsEmitOutput = z.infer<typeof EventsEmitOutputSchema>;

export type EventsOnInput = z.infer<typeof EventsOnInputSchema>;
export type EventsOnOutput = z.infer<typeof EventsOnOutputSchema>;

export type SelectionSelectInput = z.infer<typeof SelectionSelectInputSchema>;
export type SelectionSelectOutput = z.infer<typeof SelectionSelectOutputSchema>;

export type ProposeWriteInput = z.infer<typeof ProposeWriteInputSchema>;
export type ProposeWriteOutput = z.infer<typeof ProposeWriteOutputSchema>;

/**
 * Handler signature for events.on subscriptions. The iframe passes a
 * `Comlink.proxy()`-wrapped callback; it is a function reference, not data, so
 * it is type-checked here rather than Zod-validated (see EventsOnInputSchema).
 */
export type BridgeEventHandler = (payload: unknown) => void;

// =============================================================================
// OrionBridge — the typed RPC surface (nested namespaces)
// =============================================================================

/**
 * Vault access namespace.
 * @method vault.list   — enumerate vault entries by category
 * @method vault.readMedia — read a single vault media file
 * @method vault.proposeWrite — propose (NEVER write) a canvas-generated file into
 *   the vault. The AI-WITH-YOU seam (IMPL-028): it ONLY enqueues a pending
 *   proposal (canvasStore.pendingWrites) and surfaces a diff in
 *   VaultWritePreviewPanel for the user to Apply / Edit / Discard. It NEVER
 *   touches the filesystem — there is no silent vault mutation from canvas code.
 */
export interface OrionBridgeVault {
  list(input: VaultListInput): Promise<VaultListOutput>;
  readMedia(input: VaultReadMediaInput): Promise<VaultReadMediaOutput>;
  proposeWrite(input: ProposeWriteInput): Promise<ProposeWriteOutput>;
}

/**
 * MCP tool-invocation namespace.
 * @method tools.invoke — call an MCP tool, gated by canUseTool (IMPL-021)
 */
export interface OrionBridgeTools {
  invoke(input: ToolsInvokeInput): Promise<ToolsInvokeOutput>;
}

/**
 * Artifact-scoped persistent state namespace.
 * @method state.save — persist a key/value scoped to this artifact
 * @method state.load — read a previously-saved value
 */
export interface OrionBridgeState {
  save(input: StateSaveInput): Promise<StateSaveOutput>;
  load(input: StateLoadInput): Promise<StateLoadOutput>;
}

/**
 * Event namespace.
 * @method events.emit — iframe -> parent fire-and-forget event
 * @method events.on   — subscribe to a parent -> iframe event stream
 */
export interface OrionBridgeEvents {
  emit(input: EventsEmitInput): Promise<EventsEmitOutput>;
  on(input: EventsOnInput, handler: BridgeEventHandler): Promise<EventsOnOutput>;
}

/**
 * Visual-editor selection namespace (Cursor pattern).
 * @method selection.select — forward a DOM selection from iframe to the agent
 */
export interface OrionBridgeSelection {
  select(input: SelectionSelectInput): Promise<SelectionSelectOutput>;
}

/**
 * The complete OrionBridge surface exposed across the iframe boundary.
 *
 * Method index (for convergence verification — these literal references keep
 * the surface discoverable: resolveMedia, vault.list, vault.readMedia,
 * vault.proposeWrite, tools.invoke, state.save, state.load, events.emit,
 * events.on, selection.select).
 */
export interface OrionBridge {
  /** @method resolveMedia — vault-relative path -> resolvable asset URL */
  resolveMedia(input: ResolveMediaInput): Promise<ResolveMediaOutput>;
  /** vault.list + vault.readMedia + vault.proposeWrite */
  vault: OrionBridgeVault;
  /** tools.invoke */
  tools: OrionBridgeTools;
  /** state.save + state.load */
  state: OrionBridgeState;
  /** events.emit + events.on */
  events: OrionBridgeEvents;
  /** selection.select */
  selection: OrionBridgeSelection;
}
