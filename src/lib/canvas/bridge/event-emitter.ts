/**
 * OrionBridge — in-memory typed EventEmitter (P7c-2 / IMPL-019b)
 *
 * A tiny pub-sub used by the bridge's events.emit / events.on handlers. Scoped
 * per parent-endpoint instance (one emitter per live canvas artifact), it is
 * PURELY in-memory — there is intentionally NO `idb` import here. Events are
 * ephemeral signals (theme changes, form submits, console relay), not persisted
 * state; persistence is state.save's job (state-store.ts).
 *
 * PARENT-ENDPOINT ARCHITECTURE (FIND-015/016): events flow BOTH directions —
 *   - iframe -> parent: in-iframe code calls `events.emit(name, payload)`; the
 *     parent's emitEventHandler pushes the payload to every parent-side
 *     subscriber registered here. The console relay is the exception: it
 *     reaches canvasStore.appendConsoleEntry through the onConsoleEvent dep,
 *     not an emitter subscription.
 *   - parent -> iframe: parent code calls `emit(name, payload)`; in-iframe code
 *     subscribed via `events.on(name, handler)` receives it (the handler is a
 *     Comlink.proxy callback). onEventHandler registers that proxy here.
 *
 * The emitter does not know or care which side a subscriber lives on — it just
 * fans a payload out to every handler registered for a name. The handlers.ts
 * factories decide the direction.
 *
 * ISOLATION: each createParentEndpoint(deps) gets its OWN emitter, so one
 * artifact's events never reach another's subscribers. (State scoping is by key
 * prefix; event scoping is by emitter instance.)
 *
 * INERT-UNTIL-WIRED (guardrail G-B): the events.* handlers stay `notImplemented`
 * until createParentEndpoint(deps) receives deps with a state context
 * (sessionId + artifactId); it then uses deps.eventEmitter or a fresh
 * createEventEmitter().
 *
 * @see ./handlers — createEmitEventHandler / createOnEventHandler delegate here
 * @see ./index — createParentEndpoint wires one emitter per endpoint instance
 */

/** A subscriber callback. Receives the emitted payload (may be undefined). */
export type EventHandler = (payload: unknown) => void;

/** An unsubscribe function returned by `on()`; idempotent. */
export type Unsubscribe = () => void;

/**
 * The in-memory event emitter surface.
 */
export interface EventEmitter {
  /**
   * Fan `payload` out to every handler registered for `name`. A handler that
   * throws does NOT abort the fan-out (the remaining handlers still run); the
   * error is swallowed so one bad subscriber cannot break the bridge. Returns
   * the number of handlers invoked.
   */
  emit(name: string, payload?: unknown): number;
  /**
   * Subscribe `handler` to `name`. Returns an idempotent unsubscribe function.
   * The same handler reference registered twice for the same name is stored once
   * (Set semantics) — re-registering is a no-op.
   */
  on(name: string, handler: EventHandler): Unsubscribe;
  /** Number of handlers currently registered for `name` (0 if none). */
  listenerCount(name: string): number;
  /** Remove ALL handlers for every name (teardown on endpoint disposal). */
  clear(): void;
}

/**
 * Create a fresh, isolated in-memory EventEmitter.
 *
 * Backed by `Map<eventName, Set<EventHandler>>`. Set semantics dedupe the same
 * handler reference; empty sets are pruned on unsubscribe so listenerCount stays
 * accurate and the map does not leak empty entries.
 *
 * @returns an EventEmitter with emit / on / listenerCount / clear.
 */
export function createEventEmitter(): EventEmitter {
  const handlers = new Map<string, Set<EventHandler>>();

  return {
    emit(name: string, payload?: unknown): number {
      const set = handlers.get(name);
      if (!set || set.size === 0) return 0;
      // Snapshot so a handler that (un)subscribes during dispatch does not
      // mutate the set we are iterating.
      const snapshot = Array.from(set);
      let invoked = 0;
      for (const handler of snapshot) {
        try {
          handler(payload);
          invoked += 1;
        } catch {
          // A throwing subscriber must not abort fan-out or break the bridge.
          invoked += 1;
        }
      }
      return invoked;
    },

    on(name: string, handler: EventHandler): Unsubscribe {
      let set = handlers.get(name);
      if (!set) {
        set = new Set();
        handlers.set(name, set);
      }
      set.add(handler);

      let unsubscribed = false;
      return function unsubscribe(): void {
        if (unsubscribed) return; // idempotent
        unsubscribed = true;
        const current = handlers.get(name);
        if (!current) return;
        current.delete(handler);
        if (current.size === 0) handlers.delete(name); // prune empty sets
      };
    },

    listenerCount(name: string): number {
      return handlers.get(name)?.size ?? 0;
    },

    clear(): void {
      handlers.clear();
    },
  };
}
