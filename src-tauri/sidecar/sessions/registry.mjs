/**
 * Active-session registry (PLAN §3.2)
 *
 * In-memory, transient registry of currently-streaming interactive Pi
 * sessions. Keyed by `sessionId`. Lives for the lifetime of the sidecar
 * process — there is no persistence and no DB write. The registry is the
 * source of truth for "what is happening right now" while the database is
 * the source of truth for "what has happened".
 *
 * One instance per sidecar process via the module-level `_sharedRegistry`
 * singleton (see `getRegistry()`).
 *
 * --- IMPL-007: sessionBroadcast emission ---
 *
 * The registry emits a `sessionBroadcast` IPC event ONLY on state
 * transitions (upsert-new, updateState where state actually differs, and
 * remove). It does NOT emit on:
 *   - upsert that re-asserts the same state (idempotent calls)
 *   - setTool / clearTool (currentTool changes within the same state are
 *     too high-frequency to broadcast)
 *
 * The Rust side fans these out to ALL active windows on
 * `orion://sessions/broadcast` (see `src-tauri/src/sidecar/registry/routing.rs`).
 *
 * --- Feature flag ---
 *
 * Gated by `ORION_ACTIVE_SESSIONS_REGISTRY=1`. Read when a registry is
 * constructed (the `getRegistry()` singleton on its first call). When the
 * flag is off,
 * `createRegistry()` and `getRegistry()` return a no-op shim with the
 * same shape so call sites never need to branch — every method is safe
 * to invoke and never throws.
 *
 * --- Public surface ---
 *
 * createRegistry()                   -> Registry
 * getRegistry()                      -> Registry  (process-wide singleton)
 * isRegistryEnabled()                -> boolean
 *
 * Registry methods:
 *   upsert(entry)                    -> Entry | null
 *   updateState(id, state)           -> Entry | null
 *   setTool(id, toolName)            -> Entry | null
 *   clearTool(id)                    -> Entry | null
 *   get(id)                          -> Entry | null
 *   list(filter?)                    -> Entry[]
 *   remove(id)                       -> boolean
 *   countActiveChildren(parentId)    -> number   (IMPL-009: breadth cap support)
 *   countRecentSpawns(parentId, ms)  -> number   (IMPL-009: rate cap support)
 *   size()                           -> number          (test/debug helper)
 *   clear()                          -> void            (test/debug helper)
 *
 * Returned `Entry` objects are always shallow clones so callers cannot
 * mutate registry state by accident.
 *
 * --- Entry shape (PLAN §3.2) ---
 *
 *   {
 *     sessionId: string,
 *     conversationId: string,
 *     agentId: string,
 *     projectId: string | null,
 *     state: 'running' | 'idle' | 'blocked' | 'completed',
 *     startedAt: number,           // epoch ms
 *     lastMessageAt: number,
 *     currentTool: string | null,
 *     messageCount: number,
 *     spawnDepth: number,          // 0 for top-level, >0 for spawned children
 *     parentSessionId: string|null // IMPL-009: who spawned me; null for top-level
 *   }
 *
 * --- spawnDepth semantics (IMPL-008) ---
 *
 *   spawnDepth = 0  → user-initiated top-level session (a real chat the user
 *                     opened from the sidebar / Command Center). The
 *                     `spawn_session` MCP tool (IMPL-009) is gated to ONLY
 *                     these sessions: a depth-0 entry is the only place where
 *                     the model is allowed to see and call spawn_session.
 *
 *   spawnDepth = N  → child session created via `spawn_session` from a
 *                     parent at depth (N-1). Children inherit their parent's
 *                     depth + 1. Child sessions never see `spawn_session` in
 *                     their tool list (query/neutral-mcp-catalog.mjs omits
 *                     it when building the orion server's tools).
 *
 * The hard depth cap is enforced at TWO layers (defense-in-depth):
 *   1. Tool registration (query/neutral-mcp-catalog.mjs, allowSpawn): if
 *      `spawnDepth >= 1` or sessionType is not `chat`, the `spawn_session`
 *      tool is omitted from the orion server's tools array.
 *   2. Tool handler (IMPL-009, memory/tools.mjs): re-checks
 *      `registry.get(callerSessionId)` and rejects if
 *      `entry.spawnDepth >= 1` (no entry exists when the flag is off).
 */

import { emit as ipcEmit } from "../protocol/emit.mjs";

const VALID_STATES = new Set(["running", "idle", "blocked", "completed"]);

/**
 * Read the feature flag. Exposed so tests (and callers) can poll without
 * importing the env var name directly.
 *
 * @returns {boolean}
 */
export function isRegistryEnabled() {
  return process.env.ORION_ACTIVE_SESSIONS_REGISTRY === "1";
}

/**
 * IMPL-007: Emit a `sessionBroadcast` IPC event for a state transition.
 *
 * Wrapped in try/catch — a broken stdout pipe (EPIPE) or any other emit
 * failure must NEVER propagate into the registry's call sites. The
 * registry is observability-grade infrastructure; correctness of the
 * registry itself is independent of whether anyone is listening.
 *
 * Test seam: callers can pass a custom emit function via
 * `createRegistry({ emit })`. When omitted, falls back to the IPC emit
 * helper.
 *
 * @param {(event: object) => void} emit
 * @param {Entry} entry  The post-transition registry entry.
 * @param {string} effectiveState  The state to broadcast (allows remove() to
 *   broadcast 'completed' even though the entry is gone from the map).
 */
function broadcastTransition(emit, entry, effectiveState) {
  try {
    emit({
      type: "sessionBroadcast",
      sessionId: entry.sessionId,
      conversationId: entry.conversationId,
      state: effectiveState,
      currentTool: entry.currentTool ?? null,
      at: Date.now(),
    });
  } catch {
    // Pipe broken or emit threw — registry must not crash. The Rust side
    // will simply miss this transition; UI will recover on the next event.
  }
}

/**
 * Build a no-op registry shim. Returned when the feature flag is off so
 * the query lifecycle wiring (query/build-query-context.mjs) can call into
 * the registry unconditionally
 * without branching on the flag at every call site.
 *
 * Every method matches the shape of the real registry but performs no
 * work and returns a benign value (null / [] / true / false / undefined).
 *
 * @returns {Registry}
 */
function createNoopRegistry() {
  return {
    upsert: () => null,
    updateState: () => null,
    setTool: () => null,
    clearTool: () => null,
    get: () => null,
    list: () => [],
    remove: () => false,
    // IMPL-009: counter helpers — flag-off path always reports zero, so the
    // spawn_session breadth/rate caps are not enforced when the flag is off
    // (the tool is still registered: query/neutral-mcp-catalog.mjs gates it
    // on sessionType and spawnDepth only).
    countActiveChildren: () => 0,
    countRecentSpawns: () => 0,
    size: () => 0,
    clear: () => undefined,
  };
}

/**
 * Validate an entry payload at upsert time. Throws if required fields are
 * missing or if `state` is outside the allowed set. Optional fields are
 * normalized (currentTool defaults to null, spawnDepth defaults to 0).
 *
 * @param {Partial<Entry>} entry
 * @returns {Entry}
 */
function normalizeEntry(entry) {
  if (!entry || typeof entry !== "object") {
    throw new Error("registry.upsert: entry must be an object");
  }
  if (typeof entry.sessionId !== "string" || entry.sessionId.length === 0) {
    throw new Error(
      "registry.upsert: sessionId is required (non-empty string)",
    );
  }
  if (
    typeof entry.conversationId !== "string" ||
    entry.conversationId.length === 0
  ) {
    throw new Error(
      "registry.upsert: conversationId is required (non-empty string)",
    );
  }
  if (typeof entry.agentId !== "string" || entry.agentId.length === 0) {
    throw new Error("registry.upsert: agentId is required (non-empty string)");
  }
  if (!VALID_STATES.has(entry.state)) {
    throw new Error(
      `registry.upsert: state must be one of [${[...VALID_STATES].join(", ")}], got ${String(entry.state)}`,
    );
  }
  const now = Date.now();
  return {
    sessionId: entry.sessionId,
    conversationId: entry.conversationId,
    agentId: entry.agentId,
    projectId: entry.projectId ?? null,
    state: entry.state,
    startedAt: typeof entry.startedAt === "number" ? entry.startedAt : now,
    lastMessageAt:
      typeof entry.lastMessageAt === "number" ? entry.lastMessageAt : now,
    currentTool:
      typeof entry.currentTool === "string" ? entry.currentTool : null,
    messageCount:
      typeof entry.messageCount === "number" ? entry.messageCount : 0,
    spawnDepth: typeof entry.spawnDepth === "number" ? entry.spawnDepth : 0,
    // IMPL-009: parentSessionId — null for top-level user sessions, set to
    // the parent's sessionId when the entry was created via spawn_session.
    // Used by countActiveChildren / countRecentSpawns to enforce caps.
    parentSessionId:
      typeof entry.parentSessionId === "string" ? entry.parentSessionId : null,
  };
}

/**
 * Shallow clone an entry. Returned to all read paths so callers cannot
 * mutate registry state by holding the reference.
 *
 * @param {Entry} entry
 * @returns {Entry}
 */
function cloneEntry(entry) {
  return { ...entry };
}

/**
 * Create a fresh registry instance. The module exports a process-wide
 * singleton via `getRegistry()` — call this directly only in tests where
 * isolation is required.
 *
 * Honors the `ORION_ACTIVE_SESSIONS_REGISTRY` flag at call time. When the
 * flag is off, returns a no-op shim with the same surface.
 *
 * @param {object} [opts]
 * @param {(event: object) => void} [opts.emit]  IMPL-007: optional emit
 *   override. Defaults to the IPC stdout emitter. Tests pass a spy here
 *   to assert broadcast behavior without touching stdout.
 * @returns {Registry}
 */
export function createRegistry({ emit = ipcEmit } = {}) {
  if (!isRegistryEnabled()) {
    return createNoopRegistry();
  }

  /** @type {Map<string, Entry>} */
  const sessions = new Map();

  return {
    /**
     * Insert or update a session entry. On update, only the fields
     * provided in `entry` overwrite — other fields on the existing entry
     * are preserved. `sessionId` is the primary key.
     *
     * IMPL-007: Emits `sessionBroadcast` ONLY when this call results in a
     * state transition — either a brand-new entry (state = whatever the
     * caller passed, typically 'running') OR an existing entry whose
     * `state` field actually changes. Re-asserting the same state is a
     * no-op for broadcast purposes.
     *
     * @param {Partial<Entry>} entry
     * @returns {Entry} a clone of the stored entry
     */
    upsert(entry) {
      // Validate sessionId up front — required for both create and update.
      if (
        !entry ||
        typeof entry !== "object" ||
        typeof entry.sessionId !== "string" ||
        entry.sessionId.length === 0
      ) {
        throw new Error(
          "registry.upsert: sessionId is required (non-empty string)",
        );
      }
      const existing = sessions.get(entry.sessionId);
      if (existing) {
        // Update path: merge only the fields the caller passed. Required
        // fields (conversationId, agentId) are NOT re-validated because the
        // existing entry already has them. State, if provided, is re-checked.
        const merged = { ...existing };
        for (const [k, v] of Object.entries(entry)) {
          if (v !== undefined) merged[k] = v;
        }
        if (!VALID_STATES.has(merged.state)) {
          throw new Error(
            `registry.upsert: state must be one of [${[...VALID_STATES].join(", ")}]`,
          );
        }
        sessions.set(merged.sessionId, merged);
        // Broadcast only if state actually changed — re-upserting the same
        // state (re-attach, idempotent boot) shouldn't spam listeners.
        if (merged.state !== existing.state) {
          broadcastTransition(emit, merged, merged.state);
        }
        return cloneEntry(merged);
      }
      // Create path: full validation (conversationId, agentId, state).
      const incoming = normalizeEntry(entry);
      sessions.set(incoming.sessionId, incoming);
      // First appearance is always a state transition (no entry → some state).
      broadcastTransition(emit, incoming, incoming.state);
      return cloneEntry(incoming);
    },

    /**
     * Transition a session's state. Bumps `lastMessageAt`. When state is
     * `idle` or `completed`, also clears `currentTool` (PLAN §3.2 risk
     * mitigation: `complete` may fire before `toolComplete`).
     *
     * IMPL-007: Emits `sessionBroadcast` ONLY when the new state differs
     * from the current state. Self-transitions (e.g. running → running on
     * permission revert when state was never actually flipped) are a no-op
     * for broadcast purposes.
     *
     * @param {string} sessionId
     * @param {'running'|'idle'|'blocked'|'completed'} state
     * @returns {Entry|null}
     */
    updateState(sessionId, state) {
      if (!VALID_STATES.has(state)) {
        throw new Error(
          `registry.updateState: state must be one of [${[...VALID_STATES].join(", ")}], got ${String(state)}`,
        );
      }
      const existing = sessions.get(sessionId);
      if (!existing) return null;
      const stateChanged = existing.state !== state;
      const updated = {
        ...existing,
        state,
        lastMessageAt: Date.now(),
      };
      // Side-effect per PLAN §3.2 risk row: idle/completed clears any
      // stale currentTool that a missed toolComplete would have left set.
      if (state === "idle" || state === "completed") {
        updated.currentTool = null;
      }
      // Bump messageCount on idle (assistant turn finished).
      if (state === "idle") {
        updated.messageCount = (existing.messageCount ?? 0) + 1;
      }
      sessions.set(sessionId, updated);
      // Broadcast only on real transitions. setTool/clearTool flow through
      // their own methods (no broadcast); updateState with same state is
      // a no-op for the rail (state and currentTool unchanged from the
      // listener's perspective).
      if (stateChanged) {
        broadcastTransition(emit, updated, state);
      }
      return cloneEntry(updated);
    },

    /**
     * Mark a session as currently executing the given tool. Bumps
     * `lastMessageAt` — tool start is real activity. State remains
     * `running`; this method intentionally does NOT change state so a
     * `blocked` session that gets a tool call (shouldn't happen) is
     * left in `blocked` for diagnosability.
     *
     * @param {string} sessionId
     * @param {string} toolName
     * @returns {Entry|null}
     */
    setTool(sessionId, toolName) {
      const existing = sessions.get(sessionId);
      if (!existing) return null;
      if (typeof toolName !== "string" || toolName.length === 0) {
        throw new Error(
          "registry.setTool: toolName must be a non-empty string",
        );
      }
      const updated = {
        ...existing,
        currentTool: toolName,
        lastMessageAt: Date.now(),
      };
      sessions.set(sessionId, updated);
      return cloneEntry(updated);
    },

    /**
     * Clear `currentTool` (tool execution complete). Bumps `lastMessageAt`.
     *
     * @param {string} sessionId
     * @returns {Entry|null}
     */
    clearTool(sessionId) {
      const existing = sessions.get(sessionId);
      if (!existing) return null;
      const updated = {
        ...existing,
        currentTool: null,
        lastMessageAt: Date.now(),
      };
      sessions.set(sessionId, updated);
      return cloneEntry(updated);
    },

    /**
     * Get a single entry by sessionId.
     *
     * @param {string} sessionId
     * @returns {Entry|null}
     */
    get(sessionId) {
      const entry = sessions.get(sessionId);
      return entry ? cloneEntry(entry) : null;
    },

    /**
     * List all entries, optionally filtered. Filters are AND-combined.
     * Returned array is always a fresh array of clones.
     *
     * @param {{state?: string, projectId?: string|null, agentId?: string}} [filter]
     * @returns {Entry[]}
     */
    list(filter = {}) {
      const out = [];
      for (const entry of sessions.values()) {
        if (filter.state !== undefined && entry.state !== filter.state)
          continue;
        if (
          filter.projectId !== undefined &&
          entry.projectId !== filter.projectId
        )
          continue;
        if (filter.agentId !== undefined && entry.agentId !== filter.agentId)
          continue;
        out.push(cloneEntry(entry));
      }
      return out;
    },

    /**
     * Remove a session from the registry. Returns true if a row was
     * removed, false if no entry existed.
     *
     * IMPL-007: Emits `sessionBroadcast` with `state: 'completed'` when
     * the entry actually existed (so the Command Center rail can drop the
     * row). No broadcast for a no-op delete (no entry → false).
     *
     * @param {string} sessionId
     * @returns {boolean}
     */
    remove(sessionId) {
      const existing = sessions.get(sessionId);
      const removed = sessions.delete(sessionId);
      if (removed && existing) {
        // Broadcast a synthetic 'completed' transition so listeners can
        // remove the row from the rail. currentTool is implicitly cleared
        // by 'completed' semantics.
        broadcastTransition(
          emit,
          { ...existing, currentTool: null },
          "completed",
        );
      }
      return removed;
    },

    /**
     * IMPL-009: Count entries whose `parentSessionId` matches `parentId` AND
     * whose `state` is one of {'running', 'idle', 'blocked'} (i.e. not
     * 'completed'). Used by `spawn_session` to enforce the breadth cap of
     * 5 concurrent active children per parent.
     *
     * Returns 0 (not null) on no matches so cap arithmetic stays trivial.
     *
     * @param {string} parentId
     * @returns {number}
     */
    countActiveChildren(parentId) {
      if (typeof parentId !== "string" || parentId.length === 0) return 0;
      let count = 0;
      for (const entry of sessions.values()) {
        if (entry.parentSessionId !== parentId) continue;
        if (
          entry.state === "running" ||
          entry.state === "idle" ||
          entry.state === "blocked"
        ) {
          count += 1;
        }
      }
      return count;
    },

    /**
     * IMPL-009: Count entries whose `parentSessionId` matches `parentId` AND
     * whose `startedAt` is within the last `sinceMs` milliseconds. Used by
     * `spawn_session` to enforce the rate-limit cap of 10 spawns per parent
     * per 60 seconds.
     *
     * Note: this is a v1 single-process approximation — counting via
     * `startedAt` works because (a) parentSessionId is set at upsert time
     * by spawn_session, and (b) the registry is in-memory per sidecar
     * process. If we ever shard sidecars, this needs to move to a shared
     * store (e.g. SQLite) — but that's well beyond v1.
     *
     * @param {string} parentId
     * @param {number} sinceMs  Window size in milliseconds (e.g. 60000 for 1 min).
     * @returns {number}
     */
    countRecentSpawns(parentId, sinceMs) {
      if (typeof parentId !== "string" || parentId.length === 0) return 0;
      if (typeof sinceMs !== "number" || sinceMs <= 0) return 0;
      const threshold = Date.now() - sinceMs;
      let count = 0;
      for (const entry of sessions.values()) {
        if (entry.parentSessionId !== parentId) continue;
        if (entry.startedAt >= threshold) count += 1;
      }
      return count;
    },

    /** Test/debug helper. */
    size() {
      return sessions.size;
    },

    /** Test/debug helper. */
    clear() {
      sessions.clear();
    },
  };
}

// ---------------------------------------------------------------------------
// Process-wide singleton
// ---------------------------------------------------------------------------

/** @type {Registry|null} */
let _sharedRegistry = null;

/**
 * Get the process-wide registry singleton. Created lazily on first call.
 *
 * Note on flag re-evaluation: the flag is read at construction time. If a
 * test stubs `ORION_ACTIVE_SESSIONS_REGISTRY` AFTER the singleton has been
 * built, that test should call `__resetRegistryForTests()` to force a
 * rebuild with the new flag value.
 *
 * @returns {Registry}
 */
export function getRegistry() {
  if (_sharedRegistry === null) {
    _sharedRegistry = createRegistry();
  }
  return _sharedRegistry;
}

/**
 * Reset the singleton. Test-only helper — prefixed with `__` to discourage
 * production use. Clears the cached registry so the next `getRegistry()`
 * call re-reads the feature flag.
 *
 * @returns {void}
 */
export function __resetRegistryForTests() {
  _sharedRegistry = null;
}

/**
 * @typedef {object} Entry
 * @property {string} sessionId
 * @property {string} conversationId
 * @property {string} agentId
 * @property {string|null} projectId
 * @property {'running'|'idle'|'blocked'|'completed'} state
 * @property {number} startedAt
 * @property {number} lastMessageAt
 * @property {string|null} currentTool
 * @property {number} messageCount
 * @property {number} spawnDepth
 * @property {string|null} parentSessionId  IMPL-009: who spawned me
 */

/**
 * @typedef {object} Registry
 * @property {(entry: Partial<Entry>) => Entry|null} upsert
 * @property {(sessionId: string, state: string) => Entry|null} updateState
 * @property {(sessionId: string, toolName: string) => Entry|null} setTool
 * @property {(sessionId: string) => Entry|null} clearTool
 * @property {(sessionId: string) => Entry|null} get
 * @property {(filter?: {state?: string, projectId?: string|null, agentId?: string}) => Entry[]} list
 * @property {(sessionId: string) => boolean} remove
 * @property {(parentId: string) => number} countActiveChildren  IMPL-009: breadth cap
 * @property {(parentId: string, sinceMs: number) => number} countRecentSpawns  IMPL-009: rate cap
 * @property {() => number} size
 * @property {() => void} clear
 */

/**
 * @typedef {object} CreateRegistryOpts
 * @property {(event: object) => void} [emit]  IMPL-007 test seam.
 */
