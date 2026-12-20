/**
 * Canvas Bridge IPC wrapper (P7c-3 / IMPL-019c)
 *
 * The renderer-side entry point for the OrionBridge `tools.invoke` round-trip.
 * The bridge runs in the React renderer; the canUseTool permission factory lives
 * in the Node.js sidecar (`src-tauri/sidecar/permissions/canUseTool.mjs`). This
 * wrapper crosses that boundary via the NEW `canvas_bridge_tool_call` Tauri
 * command (`src-tauri/src/commands/canvas_bridge.rs`), which forwards the request
 * over the existing per-conversation sidecar IPC channel and awaits the matching
 * response by requestId.
 *
 * CRITICAL ARCHITECTURE (FIND-001 + Codex bug #4152 lesson):
 *   tools.invoke MUST route through the SAME `boundCanUseTool` reference the
 *   active SDK query uses — never a parallel permission path in the renderer.
 *   The sidecar handler resolves that bound reference from the per-conversation
 *   registry populated in `query/handler.mjs`. This wrapper carries the
 *   `conversationId` so the sidecar can look up the right bound function.
 *
 * SCHEMA OWNERSHIP (FIND-034): `CanvasBridgeToolCallInputSchema` validates the
 * IPC ENVELOPE (tool + args + sessionId + conversationId), NOT a bridge method's
 * I/O. The bridge method I/O schemas live in `src/lib/canvas/bridge/schemas.ts`
 * (reserved by IMPL-017); the envelope schema lives HERE because it is an IPC
 * concern, not a bridge-surface concern.
 *
 * @module lib/ipc/canvas-bridge
 */

import { invoke } from '@tauri-apps/api/core';
import { z } from 'zod';

/**
 * The IPC envelope for a canvas bridge tool call. Validated BEFORE the
 * `invoke()` so a malformed renderer request never reaches the Tauri boundary.
 *
 * - `tool`           — the MCP tool name (e.g. `mcp__canvas__list_media`).
 * - `args`           — opaque tool arguments (untrusted; the sidecar canUseTool
 *                      decision + the SDK's own validation gate the real call).
 * - `sessionId`      — the active session id (carried for parity / observability).
 * - `conversationId` — the conversation key the sidecar uses to resolve the
 *                      active `boundCanUseTool` reference.
 */
export const CanvasBridgeToolCallInputSchema = z.object({
  tool: z.string(),
  args: z.unknown(),
  sessionId: z.string(),
  conversationId: z.string(),
});

export type CanvasBridgeToolCallInput = z.infer<typeof CanvasBridgeToolCallInputSchema>;

/**
 * Round-trip a canvas bridge tool call through the sidecar's active
 * `boundCanUseTool` reference.
 *
 * Flow: validate the envelope (Zod) -> `invoke('canvas_bridge_tool_call', ...)`
 * -> Rust forwards over the sidecar channel -> sidecar resolves the bound
 * canUseTool by conversationId -> permission decision round-trips back.
 *
 * On allow, the resolved value is the tool result payload (or the approved
 * decision). On deny, the Rust command rejects with the canUseTool denial
 * message. On a missing active query, the sidecar throws
 * `no active canUseTool for conversation` (NEVER a silent default-allow — the
 * Codex #4152 mitigation).
 *
 * @param input - the IPC envelope; validated via CanvasBridgeToolCallInputSchema.
 * @returns the tool result payload (opaque `unknown` — the caller Zod-validates).
 */
export async function canvasBridgeToolCall(
  input: CanvasBridgeToolCallInput,
): Promise<unknown> {
  const parsed = CanvasBridgeToolCallInputSchema.parse(input);
  return invoke<unknown>('canvas_bridge_tool_call', {
    tool: parsed.tool,
    args: parsed.args,
    sessionId: parsed.sessionId,
    conversationId: parsed.conversationId,
  });
}
