/**
 * Orion Pi runtime context — session-scoped service handoff for the
 * @orion/pi-runtime package extension (Spec 4 / mega-plan Task 6 Step 2).
 *
 * The host binds a frozen context (hooksConfig, hookOptions, services,
 * registrationReceipt) around `loader.reload()`; the package extension reads
 * it back with `requireOrionRuntimeContext()` while Pi loads the extension.
 *
 * WHY a globalThis Symbol slot, not AsyncLocalStorage (brief M1): Pi's
 * extension loader (pi-coding-agent dist/core/extensions/loader.js) imports
 * extension files through jiti with `moduleCache: false`, aliasing only the
 * bare pi/typebox specifiers. Whenever jiti does not delegate to native
 * import it re-evaluates the extension AND its relative imports — this
 * module included — in an isolated module graph: a module-level
 * AsyncLocalStorage would then exist twice, and the copy the extension sees
 * never observes the host's run() scope (getStore() → undefined →
 * ORION_PI_PACKAGE_CONTEXT_MISSING on every load). Empirically the current
 * plain-.mjs extension DOES share the native module graph in Node mode, but
 * nothing pins that behavior; a `globalThis[Symbol.for(...)]` slot is
 * visible across module graphs unconditionally, so the host copy's
 * `withOrionRuntimeContext()` and any jiti copy's
 * `requireOrionRuntimeContext()` always meet at the same slot. The
 * regression test drives a genuine second module instance
 * (tests/unit/sidecar/engine/orion-runtime-package.spec.ts).
 *
 * A bare global slot is racy under concurrent session construction
 * (cron + interactive) — package loads are serialized by the module-level
 * promise mutex in engine/orion-runtime-package.mjs, which is the ONLY
 * sanctioned caller of withOrionRuntimeContext around loader.reload().
 *
 * SPEC 5 HARDENING (verify F7 — DONE): `Symbol.for` is the GLOBAL symbol
 * registry — any code in the process can mint the same key — so during the
 * load window `globalThis[CONTEXT_SLOT].services` (closures over
 * permissions.authorize, mcp.callTool, ipc.emit, subagents.spawn) is
 * reachable ambient authority. The context is now DEEP-frozen (M6):
 * `withOrionRuntimeContext` recursively freezes the payload — every nested
 * plain object AND every function object — so no co-resident code can
 * reassign a service method, add members, or swap authority during a load.
 * Function CLOSURES are inherently opaque (freezing a function cannot seal
 * its captured scope) — acceptable: the closures are host-built and the
 * mutation surface is what mattered. The slot (not a per-load handoff) is
 * kept deliberately — same posture, smaller blast radius. Contract 3
 * boundary preserved: the branded RunPolicyContext never rides this slot —
 * services close over it host-side — locked by the slot-payload scan in
 * tests/unit/sidecar/engine/orion-runtime-package.spec.ts.
 */

const CONTEXT_SLOT = Symbol.for('orion.pi-runtime-context');

/**
 * Recursively freeze a value: plain objects, arrays, AND function objects
 * (a frozen function keeps its behavior but its properties cannot be
 * reassigned; its closure is inherently opaque). Cycle-safe. Exotic
 * objects (Map/Set/class instances) are frozen shallowly at their own
 * level — the runtime context payload is plain data + functions by
 * contract.
 */
function deepFreeze(value, visited = new Set()) {
  if (value === null) return value;
  const type = typeof value;
  if (type === 'function') {
    // Freeze the function OBJECT (its slot on the parent is sealed by the
    // parent's freeze; this blocks property tacking) but do NOT recurse
    // into its own properties — instrumented functions (spies) keep
    // internal mutable state there, and a closure is opaque regardless.
    return Object.isFrozen(value) ? value : Object.freeze(value);
  }
  if (type !== 'object') return value;
  if (visited.has(value)) return value;
  visited.add(value);
  for (const key of Object.getOwnPropertyNames(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && 'value' in descriptor) {
      deepFreeze(descriptor.value, visited);
    }
  }
  return Object.freeze(value);
}

/**
 * Run `fn` with a DEEP-frozen runtime context bound to the cross-graph
 * slot (M6). Restores the previous slot value (normally: clears it) when
 * `fn` settles.
 *
 * @param {object} context
 * @param {() => Promise<any>|any} fn
 */
export async function withOrionRuntimeContext(context, fn) {
  // `registrationReceipt` + `registeredToolDefs` (Spec 6 — the guard-wrapped
  // tool sink for assertPiToolRegistration definition identity) are the
  // sanctioned write channels — the adapter registry appends entries in
  // place during the load — so they are excluded from the deep freeze (kept
  // by reference, mutable). Everything else (services, hooksConfig,
  // hookOptions) is deep-frozen.
  const { registrationReceipt, registeredToolDefs, ...rest } = context ?? {};
  const frozen = Object.freeze({
    ...deepFreeze({ ...rest }),
    ...(registrationReceipt !== undefined ? { registrationReceipt } : {}),
    ...(registeredToolDefs !== undefined ? { registeredToolDefs } : {}),
  });
  const previous = globalThis[CONTEXT_SLOT];
  globalThis[CONTEXT_SLOT] = frozen;
  try {
    return await fn();
  } finally {
    if (previous === undefined) {
      delete globalThis[CONTEXT_SLOT];
    } else {
      globalThis[CONTEXT_SLOT] = previous;
    }
  }
}

/**
 * Read the bound runtime context. Throws ORION_PI_PACKAGE_CONTEXT_MISSING
 * when the extension is loaded without a bound session context.
 */
export function requireOrionRuntimeContext() {
  const context = globalThis[CONTEXT_SLOT];
  if (!context) {
    const error = new Error(
      'Orion Pi runtime extension loaded without a bound session context',
    );
    error.code = 'ORION_PI_PACKAGE_CONTEXT_MISSING';
    throw error;
  }
  return context;
}
