/**
 * taskRunActivityAdapter — Track C4 (2026-06-01).
 *
 * The ENGINE-AGNOSTIC mapper that turns a run's persisted+live message stream
 * ({@link DedupedMessage}[], from `useDedupedMessages(runId)`) into the
 * {@link ActivityItem}[] union that {@link ActivityStreamV3} renders.
 *
 * This is the acceptance keystone for Track B's Pi/Claude parity: the Rust
 * task-run batcher emits the SAME `task_run_messages` payload shape for both
 * engines (the B3-locked vocabulary: `tool_use` / `tool_result` / `thinking` /
 * `text` / `error`). Because this adapter contains ZERO engine branching — no
 * `if (provider === 'pi')` anywhere in the mapping path — a Pi background run
 * and a Claude background run that performed the same work produce
 * byte-identical ActivityItem[] (modulo the runId baked into stable ids). The
 * provider is surfaced ONLY as a provenance chip label elsewhere
 * (RunActivityView), never in this render mapping.
 *
 * Tool pairing (R2 — task_run_messages carry NO tool-use id):
 *   We walk messages in seq order. Each `tool_use` opens a pending ToolItem
 *   keyed by its tool name. A subsequent `tool_result` matches the NEAREST
 *   still-open `tool_use` of the same tool name (seq-adjacency) and closes it
 *   (status complete | error from `result.isError`). A `tool_use` never closed
 *   by a result stays `running`.
 *
 * id contract: every emitted item id is `${runId}:${seq}` (the seq of the
 * message that OPENED the item — the `tool_use` for tools), stable across the
 * live-delta → persisted-row upsert in useDedupedMessages.
 *
 * Rules: docs/architecture/task-runs.md (live task_run_messages seq is gap-free);
 * ai-with-you-gate (read-only — no write path here); engine parity invariant.
 */

import type {
  ActivityItem,
  ThinkingItem,
  ToolItem,
  ToolStatus,
} from "@/components/chat/activity-types";
import type { DedupedMessage } from "@/hooks/useDedupedMessages";

/**
 * The message `type` values the Rust task-run batcher emits — the B3-locked
 * vocabulary. `task_run_messages.type` is a free-form string at the schema
 * boundary; these are the values produced in practice. Unknown types are
 * ignored (forward-compatible).
 */
export const TASK_RUN_MESSAGE_TYPES = {
  TOOL_USE: "tool_use",
  TOOL_RESULT: "tool_result",
  THINKING: "thinking",
  TEXT: "text",
  ERROR: "error",
} as const;

/** Parse a JSON string field defensively; returns the raw string on failure. */
function parseJsonField(raw: string | null): unknown {
  if (raw == null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    // Not valid JSON — surface the raw string so nothing is silently dropped.
    return raw;
  }
}

/** Convert an ISO timestamp string to epoch-ms (or undefined). */
function toEpochMs(iso: string | null): number | undefined {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
}

/** Stable item id — `${runId}:${seq}`, matching useDedupedMessages keying. */
function itemId(runId: string, seq: number): string {
  return `${runId}:${seq}`;
}

interface AdapterOptions {
  /**
   * When false (the run is terminal — completed/failed/cancelled), any
   * `tool_use` left without a matching `tool_result` is shown as `cancelled`
   * rather than `running` (a terminal run has no live tools). Default true.
   */
  runActive?: boolean;
}

/**
 * A `tool_use` that has not yet been closed by a matching `tool_result`.
 * Tracked by emit-index so the result can patch the already-emitted ToolItem
 * in place (seq-adjacency pairing, R2).
 */
interface PendingTool {
  /** Index into the output array where this tool's ToolItem lives. */
  index: number;
}

/**
 * Map a run's deduped message stream to ActivityStreamV3 items.
 *
 * ENGINE-AGNOSTIC by construction: the mapping reads only the engine-neutral
 * `task_run_messages` fields (type / tool / inputJson / outputJson / content /
 * isError / seq / createdAt). It never inspects which engine produced them.
 */
export function taskRunMessagesToActivityItems(
  messages: DedupedMessage[],
  runId: string,
  opts: AdapterOptions = {},
): ActivityItem[] {
  const runActive = opts.runActive ?? true;

  // Stable seq order (useDedupedMessages already sorts, but be defensive so the
  // adapter is correct in isolation / in tests that pass unsorted fixtures).
  const ordered = [...messages].sort((a, b) => a.seq - b.seq);

  const items: ActivityItem[] = [];
  // Open tool_use messages awaiting a result, keyed by tool name (FIFO per name
  // → "nearest unmatched same-name tool_use before this result").
  const openByTool = new Map<string, PendingTool[]>();

  // Track the latest thinking item so only it streams while the run is live.
  let latestThinkingIndex = -1;

  for (const msg of ordered) {
    switch (msg.type) {
      case TASK_RUN_MESSAGE_TYPES.TOOL_USE: {
        const name = msg.tool ?? "tool";
        const started = toEpochMs(msg.createdAt);
        const tool: ToolItem = {
          id: itemId(runId, msg.seq),
          type: "tool",
          timestamp: started ?? msg.seq,
          name,
          rawInput: parseJsonField(msg.inputJson),
          args: msg.inputJson ?? undefined,
          status: "running",
          startedAt: started,
        };
        const index = items.push(tool) - 1;
        const queue = openByTool.get(name);
        if (queue) queue.push({ index });
        else openByTool.set(name, [{ index }]);
        break;
      }

      case TASK_RUN_MESSAGE_TYPES.TOOL_RESULT: {
        const name = msg.tool ?? "tool";
        const queue = openByTool.get(name);
        const completed = toEpochMs(msg.createdAt);
        const result = parseJsonField(msg.outputJson);
        const status: ToolStatus = msg.isError ? "error" : "complete";

        if (queue && queue.length > 0) {
          // Close the nearest unmatched same-name tool_use (seq-adjacency, R2).
          const pending = queue.shift()!;
          const tool = items[pending.index] as ToolItem;
          tool.status = status;
          tool.result = result;
          tool.isError = msg.isError;
          tool.completedAt = completed;
          if (queue.length === 0) openByTool.delete(name);
        } else {
          // Orphan result (no preceding tool_use captured) — emit a closed
          // ToolItem so the work is still visible rather than dropped.
          const tool: ToolItem = {
            id: itemId(runId, msg.seq),
            type: "tool",
            timestamp: completed ?? msg.seq,
            name,
            status,
            result,
            isError: msg.isError,
            completedAt: completed,
          };
          items.push(tool);
        }
        break;
      }

      case TASK_RUN_MESSAGE_TYPES.THINKING: {
        const thinking: ThinkingItem = {
          id: itemId(runId, msg.seq),
          type: "thinking",
          timestamp: toEpochMs(msg.createdAt) ?? msg.seq,
          content: msg.content ?? "",
          isStreaming: false,
        };
        latestThinkingIndex = items.push(thinking) - 1;
        break;
      }

      case TASK_RUN_MESSAGE_TYPES.ERROR: {
        // An error message becomes an errored ToolItem (red row in
        // ActivityStreamV3) — the tool name is the failing surface, or a
        // generic "Error" label when none was reported.
        const completed = toEpochMs(msg.createdAt);
        const tool: ToolItem = {
          id: itemId(runId, msg.seq),
          type: "tool",
          timestamp: completed ?? msg.seq,
          name: msg.tool ?? "Error",
          status: "error",
          isError: true,
          result: msg.content ?? parseJsonField(msg.outputJson),
          completedAt: completed,
        };
        items.push(tool);
        break;
      }

      case TASK_RUN_MESSAGE_TYPES.TEXT:
        // Prose belongs in the chat transcript, not the activity stream
        // (ActivityStreamV3 renders text items as null). Drop it here so the
        // panel shows tools + thinking only.
        break;

      default:
        // Unknown message type — ignore (forward-compatible).
        break;
    }
  }

  // Terminal run → any tool still 'running' was never completed: mark cancelled
  // so a frozen transcript never shows a perpetual spinner.
  if (!runActive) {
    for (const item of items) {
      if (item.type === "tool" && item.status === "running") {
        item.status = "cancelled";
      }
    }
  } else if (latestThinkingIndex >= 0) {
    // Live run → the most recent thinking block is the one in flight.
    (items[latestThinkingIndex] as ThinkingItem).isStreaming = true;
  }

  return items;
}
