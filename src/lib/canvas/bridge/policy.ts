/**
 * OrionBridge — sandbox-by-default + ask-on-escape approval policy (P7e / IMPL-021)
 *
 * The capability gate that sits IN FRONT of every OrionBridge handler. It
 * implements the Cursor/Codex "sandbox-by-default, ask-only-on-escape" pattern
 * (oracle research synthesis §Architectural Patterns Adopted #1): a fixed
 * allow-list of read-only methods runs with ZERO user prompts, and everything
 * that mutates parent-app state requires a one-time-per-session approval.
 *
 * WHY THIS EXISTS (oracle research): prompting on every bridge call produces
 * prompt fatigue (~40% more interruptions). Allow-listing the read-only surface
 * keeps the common case instant while still gating the dangerous one.
 *
 * SECURITY RATIONALE — the approval cache is scoped PER-SESSION, PER-METHOD, and
 * PER-TOOLNAME-FOR-tools.invoke (FIND-007, Cursor model option (b)):
 *   - Per-session  : an approval granted in session A never authorizes session B.
 *     A fresh `sessionApprovals` Set is keyed by sessionId; cross-session calls
 *     re-prompt. (Prevents a stale approval from leaking across chats.)
 *   - Per-method   : approving `state.save` does NOT silently approve
 *     `events.emit`. Each mutating method earns its own approval.
 *   - Per-toolName for tools.invoke ONLY : because `tools.invoke` is the one
 *     method that fans out to arbitrary downstream MCP tools, its cache key
 *     additionally carries `toolName`. Approving `tools.invoke(mcp__canvas__canvas)`
 *     does NOT authorize `tools.invoke(mcp__orion__delete_everything)` — a
 *     different tool re-prompts within the same session. `toolName` is meaningful
 *     for `tools.invoke` ALONE; every other method ignores it (a no-op suffix),
 *     so the cache key collapses to the method name. This is precisely Cursor's
 *     "approve this tool once per session" UX and prevents one approval from
 *     authorizing all future tool calls (risk[1] mitigation in IMPL-021).
 *
 * RELATIONSHIP TO IMPL-019c's sidecar canUseTool (DEFENSE-IN-DEPTH, FIND-036):
 *   This bridge-level gate is SEPARATE FROM and ADDITIONAL TO the sidecar's
 *   `boundCanUseTool` that `tools.invoke` already routes through. They answer
 *   DIFFERENT questions:
 *     - bridge policy  : "may this CANVAS call method X (tool Y) at all?"
 *     - sidecar canUseTool : "is THIS specific tool invocation allowed right now?"
 *   On a first `tools.invoke` for a (canvas, tool) pair the user may therefore
 *   see up to TWO prompts. That is intentional for v1 (a single-prompt path is an
 *   N+1 follow-up). This module NEVER short-circuits or bypasses canUseTool — it
 *   only gates entry to the handler; the sidecar remains the source of truth.
 *
 * @see docs/architecture/sdk-sandbox-and-permissions.md
 */

// =============================================================================
// Method allow / deny lists — together they cover ALL 10 bridge methods (FIND-011)
// =============================================================================

/**
 * Read-only bridge methods that run WITHOUT any user prompt (the sandbox
 * default-allow surface). These never mutate parent-app state — they resolve
 * media URLs, enumerate the vault, read media metadata, load this artifact's own
 * scoped state, or subscribe to parent->iframe events. Safe to allow-list.
 *
 * NOTE: `state.load` is artifact-scoped per IMPL-019 (keys are rewritten to
 * `canvas:{sessionId}:{artifactId}:{key}`), so allow-listing it cannot leak
 * cross-canvas data (IMPL-021 risk[0] mitigation).
 */
export const DEFAULT_ALLOW = [
  'resolveMedia',
  'vault.list',
  'vault.readMedia',
  'state.load',
  'events.on',
] as const;

/**
 * Mutating bridge methods that REQUIRE approval before executing (the
 * ask-on-escape surface). These either call out to MCP tools, persist state,
 * emit events back to the parent, forward a DOM selection to the agent, or
 * propose a vault write — every one of them changes something the user owns.
 *
 * `vault.proposeWrite` has a handler (createProposeWriteHandler); it goes live
 * only when the endpoint receives an `enqueueWriteProposal` dep, and it only
 * stages a proposal — it never writes to disk.
 */
export const DEFAULT_DENY = [
  'tools.invoke',
  'state.save',
  'events.emit',
  'selection.select',
  'vault.proposeWrite',
] as const;

/** Union of every bridge method name the policy knows about (all 10). */
export type BridgeMethodName =
  | (typeof DEFAULT_ALLOW)[number]
  | (typeof DEFAULT_DENY)[number];

/**
 * A bridge method name as a plain string. Handlers pass string literals, so the
 * policy accepts `string` and treats any unknown method as deny-by-default (an
 * unrecognized method is, by definition, not on the allow-list).
 */
export type MethodName = BridgeMethodName | (string & {});

// Frozen so the lists cannot be mutated at runtime (tamper-resistance).
const ALLOW_SET: ReadonlySet<string> = new Set(DEFAULT_ALLOW);

// =============================================================================
// Per-session approval cache (FIND-007)
// =============================================================================

/**
 * sessionId -> Set of approved cache keys. A cache key is
 * `${methodName}:${toolName ?? ''}` (see `approvalCacheKey`). One Set per session
 * guarantees cross-session re-prompting.
 *
 * Module-scoped (process-singleton): the renderer hosts one bridge process, so a
 * single map is the correct lifetime. `resetApprovalsForTests` clears it between
 * unit tests.
 */
const sessionApprovals = new Map<string, Set<string>>();

/**
 * Build the approval cache key. For `tools.invoke` the `toolName` makes the key
 * tool-specific (different tools re-prompt); for every other method `toolName`
 * is irrelevant and the key collapses to `${methodName}:` so the method is
 * cached as a whole (FIND-007).
 *
 * @param methodName - the bridge method (e.g. 'tools.invoke', 'state.save')
 * @param toolName   - the MCP tool name (meaningful ONLY for 'tools.invoke')
 * @returns the cache key string
 */
export function approvalCacheKey(methodName: string, toolName?: string): string {
  return `${methodName}:${toolName ?? ''}`;
}

/**
 * Decide whether a bridge method invocation needs a user approval prompt.
 *
 * Returns:
 *   - `false` (skip prompt) when `methodName` is on `DEFAULT_ALLOW` — the
 *     read-only sandbox-default surface.
 *   - `false` (skip prompt) when the `(sessionId, methodName[, toolName])` cache
 *     key has ALREADY been approved this session.
 *   - `true`  (prompt) otherwise — i.e. a deny-list (or unknown) method that has
 *     not yet been approved for this exact cache key.
 *
 * Unknown methods (not in either list) fall through to `true` (deny-by-default).
 *
 * @param methodName - the bridge method being invoked
 * @param sessionId  - the active session (scoping coordinate)
 * @param toolName   - the MCP tool name, passed ONLY by the tools.invoke handler
 * @returns true if an approval prompt is required, false to proceed immediately
 */
export function requiresApproval(
  methodName: string,
  sessionId: string,
  toolName?: string,
): boolean {
  // Sandbox default-allow: read-only methods never prompt.
  if (ALLOW_SET.has(methodName)) return false;

  // Already approved this session for this exact (method[, tool]) key?
  const approved = sessionApprovals.get(sessionId);
  if (approved?.has(approvalCacheKey(methodName, toolName))) return false;

  // Deny-list (or unknown) method, not yet approved -> prompt.
  return true;
}

/**
 * Record an approval so subsequent calls for the same `(sessionId, methodName[,
 * toolName])` key skip the prompt this session (FIND-007). Idempotent.
 *
 * @param sessionId  - the active session (scoping coordinate)
 * @param methodName - the approved bridge method
 * @param toolName   - the MCP tool name (meaningful ONLY for 'tools.invoke')
 */
export function cacheApproval(
  sessionId: string,
  methodName: string,
  toolName?: string,
): void {
  let approved = sessionApprovals.get(sessionId);
  if (!approved) {
    approved = new Set<string>();
    sessionApprovals.set(sessionId, approved);
  }
  approved.add(approvalCacheKey(methodName, toolName));
}

/**
 * Test-only: clear the entire per-session approval cache. Production code never
 * calls this — the cache lives for the renderer process lifetime.
 */
export function resetApprovalsForTests(): void {
  sessionApprovals.clear();
}

// =============================================================================
// PermissionDeniedError — thrown when an escape is refused / cannot be requested
// =============================================================================

/**
 * Thrown by a bridge handler when a mutating method's approval is REFUSED by the
 * user, or when no approval mechanism is wired and the method is deny-by-default
 * (fail-closed). Distinct error class so callers (and tests) can `instanceof`
 * it apart from a generic failure.
 */
export class PermissionDeniedError extends Error {
  /** The bridge method that was denied (e.g. 'tools.invoke'). */
  readonly method: string;
  /** The MCP tool name, when the denied method was tools.invoke. */
  readonly toolName?: string;

  constructor(method: string, toolName?: string, message?: string) {
    super(
      message ??
        `permission denied for bridge method '${method}'${
          toolName ? ` (tool '${toolName}')` : ''
        }`,
    );
    this.name = 'PermissionDeniedError';
    this.method = method;
    if (toolName !== undefined) this.toolName = toolName;
    // Restore prototype chain for `instanceof` across the TS->ES5 transpile gap.
    Object.setPrototypeOf(this, PermissionDeniedError.prototype);
  }
}

// =============================================================================
// Approval request mechanism (graceful, optional dependency)
// =============================================================================

/**
 * The shape passed to an `ApprovalRequestFn` describing the escape being asked
 * about. The parent app renders this into its normal permission UI.
 */
export interface ApprovalRequest {
  /** The bridge method requesting the escape (e.g. 'tools.invoke'). */
  method: string;
  /** The active session id (scoping coordinate for the cache). */
  sessionId: string;
  /** The MCP tool name — present ONLY for tools.invoke. */
  toolName?: string;
}

/**
 * The renderer-supplied callback that asks the user to approve an escape. It
 * resolves `true` to approve (the handler then caches + proceeds) or `false` to
 * deny (the handler throws `PermissionDeniedError`). It is an OPTIONAL handler
 * dependency: when absent, deny-list methods FAIL CLOSED (see `enforcePolicy`).
 */
export type ApprovalRequestFn = (request: ApprovalRequest) => Promise<boolean>;

/**
 * The optional policy dependencies threaded into every handler. Kept optional so
 * existing handler call sites (and the IMPL-017 inert-when-no-deps contract)
 * stay backward-compatible: a handler with no `sessionId`/`requestApproval` runs
 * allow-list methods normally and fails CLOSED on deny-list methods.
 */
export interface PolicyDeps {
  /** Active session id — the approval-cache scoping coordinate. */
  sessionId?: string;
  /**
   * The approval-prompt callback (parent app's permission UI seam). OPTIONAL:
   * when absent, an un-approved deny-list method is refused (fail-closed) rather
   * than silently allowed.
   */
  requestApproval?: ApprovalRequestFn;
}

/**
 * Enforce the approval policy for one bridge method invocation. Call this at the
 * TOP of every handler, BEFORE any side effect.
 *
 * Flow:
 *   1. `requiresApproval(method, sessionId, toolName)` -> false? return (proceed;
 *      this is the allow-list fast path AND the already-approved-this-session
 *      path — neither prompts).
 *   2. Needs approval but NO `requestApproval` dep is wired -> FAIL CLOSED: throw
 *      `PermissionDeniedError`. We NEVER silently allow a deny-list escape.
 *   3. Ask via `requestApproval`. Approved -> `cacheApproval(...)` then return.
 *      Refused (or the prompt itself throws) -> throw `PermissionDeniedError`.
 *
 * SECURITY: there is no path here that allows a deny-list method without either a
 * live approval OR a previously-cached one. Missing dep == deny.
 *
 * @param method  - the bridge method name
 * @param deps    - optional policy deps (sessionId + requestApproval)
 * @param toolName - the MCP tool name (pass ONLY from the tools.invoke handler)
 * @throws PermissionDeniedError when the escape is refused or cannot be requested
 */
export async function enforcePolicy(
  method: string,
  deps: PolicyDeps | undefined,
  toolName?: string,
): Promise<void> {
  const sessionId = deps?.sessionId ?? '';

  // (1) Allow-list or already-approved-this-session -> proceed, no prompt.
  if (!requiresApproval(method, sessionId, toolName)) return;

  // (2) Needs approval but no mechanism wired -> fail closed (NEVER silent allow).
  if (typeof deps?.requestApproval !== 'function') {
    throw new PermissionDeniedError(
      method,
      toolName,
      `permission denied for bridge method '${method}'${
        toolName ? ` (tool '${toolName}')` : ''
      }: no approval mechanism available (fail-closed)`,
    );
  }

  // (3) Ask the user. Approve -> cache + proceed. Refuse/throw -> denied.
  let approved: boolean;
  try {
    approved = await deps.requestApproval({ method, sessionId, toolName });
  } catch {
    throw new PermissionDeniedError(
      method,
      toolName,
      `permission denied for bridge method '${method}'${
        toolName ? ` (tool '${toolName}')` : ''
      }: approval request failed`,
    );
  }

  if (!approved) {
    throw new PermissionDeniedError(method, toolName);
  }

  cacheApproval(sessionId, method, toolName);
}
