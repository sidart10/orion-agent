/**
 * cronRunEventsStore (IMPL-4)
 *
 * Per-run event buffer for the Run History timeline. A separate store (not the
 * live chat activity store) because cron events must NOT pollute the live chat
 * feed — they belong to the Run History surface only.
 *
 * Sources:
 *   - Live: `cronRunEvent` IPC events from the cron-service sidecar, routed
 *     through Rust via the existing `orion://cron/update` channel. Each
 *     envelope carries `{ type: 'cronRunEvent', runId, event }`.
 *   - Replay: `get_cron_run_events(runId)` Tauri command reads the JSONL
 *     artifact from disk for completed runs.
 *
 * Shape: keyed by runId → array of raw event payloads (the same JSON the
 * sidecar emitted via `emit()`). Consumers choose how to render.
 *
 * Bounded buffer: 500 events per run. On overflow, the oldest event is dropped
 * (FIFO). This prevents runaway memory on long jobs while preserving the
 * recent-activity tail most useful for debugging.
 *
 * Strict-Mode safety: the listener uses a cancelled-flag pattern. Any async
 * `listen()` in flight when cleanup fires is discarded on resolution.
 */

import { create } from "zustand";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

// =============================================================================
// Types
// =============================================================================

/**
 * A single event in a cron run timeline. The shape mirrors whatever the Pi
 * session emitted (tool_start, tool_complete, text, thinking, etc.) — we keep
 * it as `unknown` so the store doesn't couple to a specific engine's event
 * schema. CronRunHistory narrows on `type` when rendering.
 */
export type CronRunEvent = Readonly<Record<string, unknown>>;

/**
 * Live-wire envelope for cronRunEvent IPC. The Rust sidecar forwards each
 * envelope on the `orion://cron/update` channel with this shape (see
 * `src-tauri/sidecar/cron/executor.mjs::createCronEmit` and the serde variant
 * `SidecarEvent::CronRunEvent`).
 */
interface CronRunEventEnvelope {
  type: "cronRunEvent";
  runId: string;
  event: CronRunEvent;
}

export interface CronRunEventsState {
  /** Event buffer keyed by runId. */
  eventsByRun: Record<string, CronRunEvent[]>;
  /** Append one live event to the buffer for a run. */
  appendEvent: (runId: string, event: CronRunEvent) => void;
  /** Replace the buffer for a run (used by the replay-from-JSONL path). */
  loadEvents: (runId: string, events: CronRunEvent[]) => void;
  /** Drop the buffer for a specific run (e.g. user closed detail view). */
  clearEvents: (runId: string) => void;
  /** Reset all buffers (sign-out data isolation). */
  reset: () => void;
}

// =============================================================================
// Constants
// =============================================================================

/**
 * Max events retained per run. Long Pi jobs (heartbeat w/ many tool calls)
 * could theoretically emit thousands — we cap at 500 to protect the renderer.
 * On overflow, oldest events are dropped (FIFO).
 */
export const MAX_EVENTS_PER_RUN = 500;

// =============================================================================
// Store
// =============================================================================

export const useCronRunEventsStore = create<CronRunEventsState>((set) => ({
  eventsByRun: {},

  appendEvent: (runId, event) => {
    if (!runId || !event) return;
    set((state) => {
      const existing = state.eventsByRun[runId] ?? [];
      const next =
        existing.length >= MAX_EVENTS_PER_RUN
          ? [
              ...existing.slice(existing.length - (MAX_EVENTS_PER_RUN - 1)),
              event,
            ]
          : [...existing, event];
      return {
        eventsByRun: { ...state.eventsByRun, [runId]: next },
      };
    });
  },

  loadEvents: (runId, events) => {
    if (!runId) return;
    // Same bounded-buffer rule on replay — if a 30-day JSONL happens to have
    // >500 entries, we show the tail to stay consistent with live behavior.
    const bounded =
      events.length > MAX_EVENTS_PER_RUN
        ? events.slice(events.length - MAX_EVENTS_PER_RUN)
        : events.slice();
    set((state) => ({
      eventsByRun: { ...state.eventsByRun, [runId]: bounded },
    }));
  },

  clearEvents: (runId) => {
    if (!runId) return;
    set((state) => {
      if (!(runId in state.eventsByRun)) return state;
      const copy = { ...state.eventsByRun };
      delete copy[runId];
      return { eventsByRun: copy };
    });
  },

  reset: () => set({ eventsByRun: {} }),
}));

// =============================================================================
// IPC Listener Setup (React Strict Mode safe)
// =============================================================================

/**
 * Subscribe to `cronRunEvent` IPC events from the cron-service sidecar. The
 * Rust side forwards them on the existing `orion://cron/update` channel — we
 * filter by `type === "cronRunEvent"` inside the listener so other cron-channel
 * events (jobStarted, jobCompleted, heartbeat, etc.) are ignored.
 *
 * Returns a cleanup function. Uses the cancelled-flag Strict-Mode pattern: if
 * cleanup fires before the async `listen()` call resolves, the resolved
 * unlisten is immediately invoked so the listener is torn down cleanly.
 */
export function setupCronRunEventListeners(): () => void {
  let cancelled = false;
  const unlisteners: UnlistenFn[] = [];

  const store = useCronRunEventsStore.getState();

  const setup = async () => {
    // Single listener on the cron update channel; filter by envelope `type`.
    // This mirrors the existing `orion://cron/update` subscribers (cronStore,
    // useCronEvents) — same channel, different filter.
    const unlisten = await listen<unknown>(
      "orion://cron/update",
      (tauriEvent) => {
        const payload = tauriEvent.payload as CronRunEventEnvelope | undefined;
        if (!payload || typeof payload !== "object") return;
        if (payload.type !== "cronRunEvent") return;
        if (typeof payload.runId !== "string" || !payload.runId) return;
        if (!payload.event || typeof payload.event !== "object") return;
        store.appendEvent(payload.runId, payload.event);
      },
    );

    if (cancelled) {
      unlisten();
      return;
    }
    unlisteners.push(unlisten);
  };

  setup();

  return () => {
    cancelled = true;
    unlisteners.forEach((fn) => fn());
  };
}

// =============================================================================
// E2E testing hook
// =============================================================================

if (typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__cronRunEventsStore =
    useCronRunEventsStore;
}
