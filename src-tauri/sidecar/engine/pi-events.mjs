/**
 * Pi AI Event Translator - Pi stream events to Orion IPC events
 *
 * Translates @earendil-works/pi-ai/compat AssistantMessageEvent types into
 * Orion's camelCase IPC protocol events.
 *
 * Pi event types:
 *   start, text_start, text_delta, text_end,
 *   thinking_start, thinking_delta, thinking_end,
 *   toolcall_start, toolcall_delta, toolcall_end,
 *   done, error
 *
 * Orion IPC event types:
 *   text, thinking, toolStart, toolComplete, complete, error
 *
 * Events with no Orion equivalent (start, text_start, text_end,
 * thinking_start, thinking_end, toolcall_delta) are skipped (return null).
 *
 * IMPL-008.5 PHASE 3 — task_run persistence accumulator:
 *   When taskRunId is supplied as the 3rd arg, text_delta / thinking_delta
 *   chunks accumulate per requestId and flush a SINGLE appendMessage call
 *   on text_end / thinking_end. This matches the pre-Spec-9 Claude emit
 *   per-block persistence granularity — rows in task_run_messages correspond
 *   to logical blocks, not every streaming chunk.
 *
 *   IPC return values are UNCHANGED — the UI still receives per-delta
 *   streaming. Persistence is a side-effect orthogonal to IPC.
 *
 *   Accumulator state lives in a module-scoped Map<requestId, {text, thinking}>.
 *   Entries are cleared on text_end / thinking_end flush OR on error (after
 *   flushing any pending content). For defensive cleanup on lifecycle exit
 *   (e.g. query aborted before text_end fired), callers can invoke
 *   clearTaskRunAccumulator(requestId).
 *
 * @module engine/pi-events
 */

import { appendMessage } from "../tasks/message-log.mjs";

/** @type {Map<string, {text: string, thinking: string}>} */
const _accumulators = new Map();

function _getBuffer(requestId) {
  let buf = _accumulators.get(requestId);
  if (!buf) {
    buf = { text: "", thinking: "" };
    _accumulators.set(requestId, buf);
  }
  return buf;
}

function _flushText(requestId, taskRunId) {
  const buf = _accumulators.get(requestId);
  if (!buf || !buf.text) return;
  const content = buf.text;
  buf.text = "";
  if (!buf.text && !buf.thinking) _accumulators.delete(requestId);
  try {
    appendMessage({ taskRunId, type: "text", content });
  } catch {
    // Persistence failure must not break the IPC stream.
  }
}

function _flushThinking(requestId, taskRunId) {
  const buf = _accumulators.get(requestId);
  if (!buf || !buf.thinking) return;
  const content = buf.thinking;
  buf.thinking = "";
  if (!buf.text && !buf.thinking) _accumulators.delete(requestId);
  try {
    appendMessage({ taskRunId, type: "thinking", content });
  } catch {
    // Persistence failure must not break the IPC stream.
  }
}

/**
 * Clear any pending accumulator state for a request. Called by
 * pi-query-lifecycle.mjs on terminal lifecycle events to guard against
 * leaks when a stream aborts without a clean text_end / thinking_end.
 *
 * @param {string} requestId
 */
export function clearTaskRunAccumulator(requestId) {
  _accumulators.delete(requestId);
}

/**
 * Translate a single Pi stream event into an Orion IPC event.
 *
 * @param {object} piEvent - A Pi AssistantMessageEvent from streamSimple()
 * @param {string} piEvent.type - The Pi event type
 * @param {string} requestId - The Orion request ID for this query
 * @param {string} [taskRunId] - IMPL-008.5: task_run id for DB persistence.
 *   When supplied, text_end / thinking_end flush a single appendMessage per
 *   block and error events emit an error row (after flushing pending
 *   content). When absent, zero persistence side-effects occur.
 * @returns {object|null} Orion IPC event object, or null if the event should be skipped
 */
export function translatePiEvent(piEvent, requestId, taskRunId) {
  if (!piEvent || !piEvent.type) return null;

  switch (piEvent.type) {
    case "text_delta": {
      // Pi-AI 0.66.x emits `delta` on text_delta — NOT `text`. Previously we read
      // piEvent.text which is always undefined for pi 0.66+, producing empty
      // IPC content. `?? piEvent.text` preserves compat for older Pi versions.
      const chunk = piEvent.delta ?? piEvent.text ?? "";
      if (taskRunId && chunk) {
        _getBuffer(requestId).text += chunk;
      }
      return {
        type: "text",
        id: requestId,
        content: chunk,
        isPartial: true,
      };
    }

    case "text_end":
      if (taskRunId) _flushText(requestId, taskRunId);
      return null;

    case "thinking_delta": {
      const chunk = piEvent.delta ?? piEvent.text ?? "";
      if (taskRunId && chunk) {
        _getBuffer(requestId).thinking += chunk;
      }
      return {
        type: "thinking",
        id: requestId,
        content: chunk,
        isPartial: true,
      };
    }

    case "thinking_end":
      if (taskRunId) _flushThinking(requestId, taskRunId);
      return null;

    case "toolcall_start":
    case "toolcall_end":
      // Intentionally skip — the Pi agent path (pi-session.mjs) handles tool events
      // via `tool_execution_start`/`tool_execution_end` AgentSessionEvent types,
      // which carry the canonical `toolCallId`, `toolName`, `args`, and `result` fields.
      // Pi's lower-level `AssistantMessageEvent.toolcall_start`/`toolcall_end` events
      // have a different shape (contentIndex + partial AssistantMessage) that does NOT
      // expose a flat toolId/input — the translations here were referencing fields
      // that don't exist on the Pi event type. Emitting null prevents malformed IPC.
      return null;

    case "done":
      // Intentionally skip — the lifecycle wrapper (runPiAgentQuery)
      // emits the canonical `complete` event with sessionId, costUsd, tokenCount,
      // durationMs populated from session.getSessionStats(). Emitting here would
      // produce a malformed complete (missing required Rust-enum fields) and
      // trigger a Rust parse error.
      return null;

    case "error": {
      // Rust SidecarEvent::Error requires { id, code, message, recoverable } — all
      // non-optional. Emitting `{ id, error: string }` (legacy shape) silently fails
      // serde deserialization and the frontend stays stuck in `streaming` forever.
      const message =
        piEvent.error?.message ??
        piEvent.message ??
        String(piEvent.error ?? "Unknown Pi AI error");

      if (taskRunId) {
        // Flush any in-flight content BEFORE the error row so transcripts show
        // the partial output that preceded the failure.
        _flushText(requestId, taskRunId);
        _flushThinking(requestId, taskRunId);
        try {
          appendMessage({
            taskRunId,
            type: "error",
            content: message,
            isError: true,
          });
        } catch {
          // Persistence failure must not break the IPC error propagation.
        }
      }

      return {
        type: "error",
        id: requestId,
        code: "PI_STREAM_ERROR",
        message,
        recoverable: false,
      };
    }

    // Events with no Orion equivalent — skip
    case "start":
    case "text_start":
    case "thinking_start":
    case "toolcall_delta":
      return null;

    default:
      // Unknown Pi event type — skip silently
      return null;
  }
}
