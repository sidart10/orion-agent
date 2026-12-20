/**
 * Events Bus — tiny in-process pub/sub for sidecar-local fan-out.
 *
 * Part of Multica backend port (IMPL-001, plan §5 Phase 1).
 *
 * Shape:
 *   subscribe(topic, handler)          → unsubscribe function
 *   publish(topic, payload)            → synchronous fan-out; panic-isolated
 *   subscribeAll(handler)              → handler(topic, payload) called for every publish
 *   listTopics()                       → debugging helper
 *
 * Invariants (sdk-ipc-naming-convention):
 *   • Topics are camelCase identifiers (e.g. 'taskRunMessageAppended').
 *   • Handlers are wrapped in try/catch — a throwing subscriber does NOT
 *     prevent sibling subscribers from receiving the same publish.
 *   • Handler errors are logged to stderr but never propagate to publisher.
 *
 * Not persistent, not async. A replacement-grade event emitter with explicit
 * panic recovery.
 */

/** @type {Map<string, Set<(payload: unknown) => void>>} */
const topicSubs = new Map();

/** @type {Set<(topic: string, payload: unknown) => void>} */
const wildcardSubs = new Set();

/**
 * Subscribe to a single topic.
 * @param {string} topic
 * @param {(payload: unknown) => void} handler
 * @returns {() => void} unsubscribe
 */
export function subscribe(topic, handler) {
  if (typeof topic !== "string" || topic.length === 0) {
    throw new Error("subscribe: topic must be a non-empty string");
  }
  if (typeof handler !== "function") {
    throw new Error("subscribe: handler must be a function");
  }
  let set = topicSubs.get(topic);
  if (!set) {
    set = new Set();
    topicSubs.set(topic, set);
  }
  set.add(handler);
  return () => {
    const s = topicSubs.get(topic);
    if (!s) return;
    s.delete(handler);
    if (s.size === 0) topicSubs.delete(topic);
  };
}

/**
 * Subscribe to every topic. Handler receives (topic, payload) tuple.
 * @param {(topic: string, payload: unknown) => void} handler
 * @returns {() => void} unsubscribe
 */
export function subscribeAll(handler) {
  if (typeof handler !== "function") {
    throw new Error("subscribeAll: handler must be a function");
  }
  wildcardSubs.add(handler);
  return () => {
    wildcardSubs.delete(handler);
  };
}

/**
 * Publish a payload to all subscribers of `topic` plus all wildcard
 * subscribers. Each handler call is wrapped in try/catch — a thrown error
 * in one subscriber does not prevent other subscribers from running.
 *
 * @param {string} topic
 * @param {unknown} payload
 * @returns {number} count of handlers invoked (including those that threw)
 */
export function publish(topic, payload) {
  if (typeof topic !== "string" || topic.length === 0) {
    throw new Error("publish: topic must be a non-empty string");
  }

  let count = 0;
  const subs = topicSubs.get(topic);
  if (subs) {
    for (const handler of subs) {
      count++;
      try {
        handler(payload);
      } catch (err) {
        // Panic isolation: one broken subscriber must not kill the publisher.
        try {
          // eslint-disable-next-line no-console
          console.error(
            `[events-bus] subscriber for topic "${topic}" threw:`,
            err?.message ?? err,
          );
        } catch {
          /* swallow */
        }
      }
    }
  }

  for (const handler of wildcardSubs) {
    count++;
    try {
      handler(topic, payload);
    } catch (err) {
      try {
        // eslint-disable-next-line no-console
        console.error(
          `[events-bus] wildcard subscriber threw on topic "${topic}":`,
          err?.message ?? err,
        );
      } catch {
        /* swallow */
      }
    }
  }

  return count;
}

/**
 * List topics that currently have at least one subscriber. Debugging helper.
 * @returns {string[]}
 */
export function listTopics() {
  return Array.from(topicSubs.keys()).sort();
}

/**
 * Register the default subscribers that wire cross-cutting bus handlers
 * (IMPL-003 mentions + run-summary comments). Idempotent — safe to call
 * multiple times; the `subscribers.mjs` module guards against duplicate
 * registration.
 *
 * @param {object} [opts]
 * @param {string} [opts.dbPath]
 * @param {(msg: string) => void} [opts.log]
 */
export async function initDefaultSubscribers(opts = {}) {
  // Lazy import avoids a circular edge (subscribers.mjs imports publish/subscribe
  // from this module). Dynamic import keeps bus.mjs free of handler-side deps.
  const mod = await import("./subscribers.mjs");
  mod.initDefaultSubscribers(opts);
}

/**
 * Test-only: remove every subscription. Never call from production code.
 */
export function _reset() {
  topicSubs.clear();
  wildcardSubs.clear();
}
