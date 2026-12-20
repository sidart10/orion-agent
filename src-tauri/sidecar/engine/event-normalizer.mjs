/**
 * Event Normalizer — CliOutputUnit → Orion IPC SidecarEvent payload
 *
 * Maps the intermediate `CliOutputUnit` shape produced by
 * `src-tauri/sidecar/ccw/cli/output-converter.mjs` parsers into
 * fully-typed Orion IPC event payload objects that Rust's
 * `SidecarEvent` enum will deserialize via serde.
 *
 * Per F-003 plan §"CliOutputUnit → SidecarEvent mapping" (Conflict
 * Decision C4): map the 7 actually-emitted `unit.type` values to 7
 * dedicated new Orion event variants + 1 generic-fallback variant
 * (`orionCliOutput`) for unknown / future unit.type values.
 *
 * IMPORTANT — F.H1 spread-bug guard:
 *   The CliOutputUnit object has its own `type` field (e.g. 'agent_message').
 *   The outer IPC payload also has a `type` field (the SidecarEvent
 *   serde tag, e.g. 'orionAgentMessage'). Spreading the unit into the
 *   payload (`{ type: '...', ...unit }`) would silently clobber the
 *   outer tag with the inner `unit.type` and corrupt the payload.
 *   This module uses EXPLICIT fields only — never `...unit` spread.
 *
 * IMPORTANT — None vs Some(null) for Rust Option<T>:
 *   Optional ctx fields (`source`, `transactionId`, `subagentSessionId`)
 *   are emitted ONLY when truthy. An undefined / null / empty-string
 *   ctx field is omitted from the payload entirely so serde sees
 *   `Option::None`, not `Some(null)`.
 *
 * Pure function: no I/O, no global state. Safe for concurrent use.
 *
 * @module engine/event-normalizer
 */

// ── Constants ───────────────────────────────────────────────────────────

/**
 * Map from `CliOutputUnit.type` → SidecarEvent serde tag (camelCase).
 *
 * The 7 actually-emitted unit types per F-003 C4 decision. Anything
 * NOT in this map falls through to the generic `orionCliOutput`
 * fallback (see `normalizeCliUnit`).
 */
const TYPE_TO_EVENT_TAG = Object.freeze({
  agent_message: 'orionAgentMessage',
  thought: 'orionThought',
  tool_call: 'orionToolCall',
  tool_result: 'orionToolResult',
  progress: 'orionProgress',
  metadata: 'orionMetadata',
  stdout: 'orionStdout',
});

// ── Helpers ─────────────────────────────────────────────────────────────

/**
 * Append optional ctx fields to an event payload IFF they are truthy.
 *
 * Omitting (rather than emitting `null` / `undefined`) is critical so
 * Rust serde sees `Option::None` for an absent field. Emitting
 * `{ source: null }` would deserialize as `Some(None)` in some serde
 * configs and is a footgun.
 *
 * @param {Record<string, unknown>} payload — the event payload (mutated)
 * @param {{ source?: string, transactionId?: string, subagentSessionId?: string }} ctx
 * @returns {Record<string, unknown>} the same payload, for chaining
 */
function attachOptionalCtx(payload, ctx) {
  if (ctx.source) payload.source = ctx.source;
  if (ctx.transactionId) payload.transactionId = ctx.transactionId;
  if (ctx.subagentSessionId) payload.subagentSessionId = ctx.subagentSessionId;
  return payload;
}

// ── Public API ──────────────────────────────────────────────────────────

/**
 * Normalize a single `CliOutputUnit` into an Orion IPC SidecarEvent
 * payload object.
 *
 * Return shape — typed paths (agent_message / thought / tool_call /
 * tool_result / progress / metadata / stdout):
 *
 *   {
 *     type: 'orion<X>',
 *     id: ctx.requestId,
 *     tool: ctx.tool,
 *     content: unit.content,
 *     meta: unit.meta,
 *     timestamp: unit.timestamp,
 *     source?: ctx.source,
 *     transactionId?: ctx.transactionId,
 *     subagentSessionId?: ctx.subagentSessionId,
 *   }
 *
 * Return shape — generic fallback (unknown unit.type):
 *
 *   {
 *     type: 'orionCliOutput',
 *     id: ctx.requestId,
 *     tool: ctx.tool,
 *     unit,                              // ← nested, not spread
 *     source?: ctx.source,
 *     transactionId?: ctx.transactionId,
 *     subagentSessionId?: ctx.subagentSessionId,
 *   }
 *
 * The fallback payload nests the full unit under `unit` so Rust's
 * `OrionCliOutput` variant deserializes it opaquely for the frontend.
 *
 * R4 invariant: NEVER throws on an unknown `unit.type`. Always emits.
 *
 * @param {{ type: string, content?: string, timestamp?: string, meta?: object }} unit
 *   — the CliOutputUnit (from output-converter.mjs)
 * @param {{
 *   tool: string,
 *   requestId: string,
 *   source?: 'gemini' | 'codex' | 'claude' | 'qwen' | 'opencode',
 *   transactionId?: string,
 *   subagentSessionId?: string,
 * }} ctx — execution context (tool / requestId required)
 * @returns {Record<string, unknown>} a SidecarEvent-shaped payload object
 *   ready for `emit(...)`
 *
 * @example  // agent_message → orionAgentMessage
 *   normalizeCliUnit(
 *     { type: 'agent_message', content: 'Hi', timestamp: '2026-05-21T00:00:00Z' },
 *     { tool: 'gemini', requestId: 'req-1' }
 *   )
 *   // => { type: 'orionAgentMessage', id: 'req-1', tool: 'gemini',
 *   //      content: 'Hi', meta: undefined, timestamp: '2026-05-21T00:00:00Z' }
 *
 * @example  // unknown type → orionCliOutput (generic fallback)
 *   normalizeCliUnit(
 *     { type: 'future_kind_xyz', content: 'x' },
 *     { tool: 'codex', requestId: 'req-2' }
 *   )
 *   // => { type: 'orionCliOutput', id: 'req-2', tool: 'codex',
 *   //      unit: { type: 'future_kind_xyz', content: 'x' } }
 *
 * @example  // optional ctx fields propagate only when truthy
 *   normalizeCliUnit(
 *     { type: 'thought', content: 'hmm' },
 *     { tool: 'claude', requestId: 'req-3', source: 'claude', transactionId: 'txn-9' }
 *   )
 *   // => { type: 'orionThought', id: 'req-3', tool: 'claude',
 *   //      content: 'hmm', meta: undefined, timestamp: undefined,
 *   //      source: 'claude', transactionId: 'txn-9' }
 */
export function normalizeCliUnit(unit, ctx) {
  const safeUnit = unit && typeof unit === 'object' ? unit : { type: undefined };
  const safeCtx = ctx && typeof ctx === 'object' ? ctx : {};
  const unitType = safeUnit.type;
  const eventTag = unitType ? TYPE_TO_EVENT_TAG[unitType] : undefined;

  // ── Generic fallback (R4): unknown unit.type → orionCliOutput ─────────
  //
  // Nest the full unit under `unit` (NOT spread) so the outer `type`
  // ('orionCliOutput') is not clobbered by the inner unit.type (F.H1).
  if (eventTag === undefined) {
    const payload = {
      type: 'orionCliOutput',
      id: safeCtx.requestId,
      tool: safeCtx.tool,
      unit: safeUnit,
    };
    return attachOptionalCtx(payload, safeCtx);
  }

  // ── Typed path (7 emitted unit types) ────────────────────────────────
  //
  // Explicit fields only — never `...unit` spread (F.H1).
  const payload = {
    type: eventTag,
    id: safeCtx.requestId,
    tool: safeCtx.tool,
    content: safeUnit.content,
    meta: safeUnit.meta,
    timestamp: safeUnit.timestamp,
  };
  return attachOptionalCtx(payload, safeCtx);
}
