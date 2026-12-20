/**
 * Canvas Bridge tool-call handler (P7c-3 / IMPL-019c)
 *
 * The sidecar end of the OrionBridge `tools.invoke` round-trip. The bridge runs
 * in the React renderer; the canUseTool permission factory runs HERE in the
 * Node.js sidecar. The renderer calls the `canvas_bridge_tool_call` Tauri
 * command, which forwards a `{ type: 'canvasBridgeToolCall', ... }` IPC message
 * over the per-conversation sidecar channel. This module handles that message.
 *
 * CRITICAL ARCHITECTURE (FIND-001 + Codex bug #4152 lesson — the whole reason
 * this task exists):
 *   tools.invoke MUST be gated by the SAME `boundCanUseTool` FUNCTION REFERENCE
 *   the active SDK query uses — NEVER a fresh `createCanUseTool(...)` call (a
 *   parallel permission path is exactly the #4152 bug). handler.mjs registers
 *   the bound reference per-query into `_activeBridgeCanUseTool`, keyed by
 *   `conversationId`. This handler resolves it by `conversationId` and invokes
 *   it. On a lookup MISS it throws an explicit error — it NEVER silently
 *   default-allows.
 *
 * KEY RECONCILIATION (must stay consistent across register + lookup + cleanup):
 *   handler.mjs computes `conversationId = options.conversationId || id` and
 *   registers under THAT key. The renderer sends `conversationId`. This handler
 *   looks up by `conversationId`. handler.mjs's query-end finally deletes by the
 *   SAME `conversationId`. One key, three sites.
 *
 * @see src-tauri/sidecar/query/handler.mjs — registers + cleans up the Map
 * @see src-tauri/sidecar/permissions/canUseTool.mjs — the bound fn's factory
 * @see src-tauri/src/commands/canvas_bridge.rs — the Tauri command that forwards
 */

/**
 * Per-query registry of the active bound canUseTool, keyed by `conversationId`.
 *
 * Mirrors the proven `_activeMemoryBridges` per-query Map pattern in handler.mjs
 * (register at query start, delete in the query-end finally). The VALUE is the
 * EXACT `boundCanUseTool` reference handler.mjs received from
 * `buildPermissionContext(...)` — function identity is the contract the parity
 * integration test asserts.
 *
 * @type {Map<string, (toolName: string, input: unknown) => Promise<{ behavior: string, message?: string, updatedInput?: unknown }>>}
 */
const _activeBridgeCanUseTool = new Map();

/**
 * Register the active bound canUseTool for a conversation.
 *
 * Called by handler.mjs immediately after it receives
 * `{ boundCanUseTool } = buildPermissionContext(...)`. Idempotent overwrite — a
 * resumed query re-registers under the same key.
 *
 * @param {string} conversationId - the key (`options.conversationId || id`).
 * @param {Function} boundCanUseTool - the EXACT bound fn the SDK query uses.
 */
export function registerBridgeCanUseTool(conversationId, boundCanUseTool) {
  if (!conversationId || typeof boundCanUseTool !== "function") return;
  _activeBridgeCanUseTool.set(conversationId, boundCanUseTool);
}

/**
 * Unregister the bound canUseTool for a conversation.
 *
 * Called by handler.mjs in the SAME query-end finally that deletes
 * `_activeMemoryBridges` — guards against the per-conversation Map leaking.
 *
 * @param {string} conversationId - the key used at registration.
 */
export function unregisterBridgeCanUseTool(conversationId) {
  if (!conversationId) return;
  _activeBridgeCanUseTool.delete(conversationId);
}

/**
 * Resolve the bound canUseTool for a conversation, or undefined on miss.
 * Exposed for the parity/race integration tests (function-identity assertion).
 *
 * @param {string} conversationId
 * @returns {Function | undefined}
 */
export function getBridgeCanUseTool(conversationId) {
  return _activeBridgeCanUseTool.get(conversationId);
}

/**
 * Handle a `canvasBridgeToolCall` IPC message from Rust.
 *
 * Resolves the active bound canUseTool by `conversationId` and invokes it with
 * the requested tool name + args. The canUseTool decision is the response:
 *   - `behavior: 'allow'` -> `{ type: 'canvasBridgeToolResult', id, ok: true,
 *                              result: { approved: true, updatedInput } }`
 *   - `behavior: 'deny'`  -> `{ type: 'canvasBridgeToolResult', id, ok: false,
 *                              code: 'denied', message }`
 *   - lookup MISS         -> `{ type: 'canvasBridgeToolResult', id, ok: false,
 *                              code: 'no_active_canusetool',
 *                              message: 'no active canUseTool for conversation' }`
 *
 * The result is emitted over the SAME IPC channel with the matching `id` so the
 * Rust `send_command_with_response` future resolves. tools.invoke is in
 * DEFAULT_DENY (FIND-011), so an `allow` here means the user approved the prompt.
 *
 * NEVER silently default-allows on a miss (the Codex #4152 mitigation the
 * integration tests assert).
 *
 * @param {object} command - the parsed IPC command.
 * @param {string} command.id - the requestId to correlate the response.
 * @param {string} command.tool - the MCP tool name.
 * @param {unknown} command.args - opaque tool args.
 * @param {string} command.conversationId - the lookup key.
 * @param {object} deps
 * @param {(event: object) => void} deps.emit - the protocol emit function.
 */
export async function handleCanvasBridgeToolCall(command, { emit }) {
  const { id, tool, args, conversationId } = command || {};

  // Resolve the SAME bound canUseTool the active SDK query uses.
  const boundCanUseTool = _activeBridgeCanUseTool.get(conversationId);

  if (typeof boundCanUseTool !== "function") {
    // LOOKUP MISS — explicit error, NEVER a silent default-allow (Codex #4152).
    emit({
      type: "canvasBridgeToolResult",
      id,
      ok: false,
      code: "no_active_canusetool",
      message: "no active canUseTool for conversation",
    });
    return;
  }

  try {
    const decision = await boundCanUseTool(tool, args ?? {});
    if (decision && decision.behavior === "allow") {
      emit({
        type: "canvasBridgeToolResult",
        id,
        ok: true,
        result: {
          approved: true,
          updatedInput: decision.updatedInput ?? args ?? {},
        },
      });
    } else {
      emit({
        type: "canvasBridgeToolResult",
        id,
        ok: false,
        code: "denied",
        message: decision?.message || "tool call denied by canUseTool",
      });
    }
  } catch (err) {
    emit({
      type: "canvasBridgeToolResult",
      id,
      ok: false,
      code: "internal",
      message: String(err?.message ?? err),
    });
  }
}
