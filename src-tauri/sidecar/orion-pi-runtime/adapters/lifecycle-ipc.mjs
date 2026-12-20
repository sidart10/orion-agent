/**
 * lifecycle-ipc adapter — terminal-lifecycle subscription + IPC service
 * seam.
 *
 * TRANSLATION OWNERSHIP (brief M13 — binding for Spec 4): Pi→camelCase IPC
 * translation is currently smeared across pi-session.mjs inline emits and
 * pi-query-lifecycle.mjs terminal branches. An adapter that re-emitted
 * those streams (text/thinking/toolStart/toolComplete/complete/error/
 * cancelled) alongside them would DOUBLE-EMIT every IPC event. This
 * adapter therefore registers NO re-emission of any stream pi-session
 * already owns. Full translation ownership moves into this adapter only
 * when Task 7/8 (Specs 5–6) refactor pi-session's emit paths.
 *
 * What it DOES register: `services.lifecycle.onTerminal(handler)` — the
 * host service is events/bus.mjs `subscribe('taskRunStatusChanged')` with
 * a terminal-status filter (completed | failed | cancelled; published by
 * tasks/runs.mjs). The handler forwards the terminal run through
 * `services.ipc.emit` — whose host binding for THIS adapter must be a
 * non-duplicating channel until the ownership move (the bus→routing.rs
 * window broadcast already exists; binding this to protocol/emit.mjs
 * before Task 7/8 would duplicate it).
 *
 * `services.ipc.emit(type, payload)` arity (brief M12): the real
 * protocol/emit.mjs `emit(event)` takes ONE object with a camelCase `type`
 * and payload fields at top level — the host service wrapper is
 * `(type, payload) => emit({ type, ...payload })`.
 */

export const lifecycleIpcAdapter = {
  id: 'lifecycle-ipc',
  requiredServices: ['ipc.emit', 'lifecycle.onTerminal'],
  async register({ services }) {
    services.lifecycle.onTerminal((run) => {
      services.ipc.emit('taskRunStatusChanged', {
        runId: run?.runId,
        status: run?.status,
        previousStatus: run?.previousStatus,
      });
    });
    return { capabilities: ['lifecycle:terminal-subscription'] };
  },
};
