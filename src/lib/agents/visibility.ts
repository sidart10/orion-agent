/**
 * Agent visibility predicates (chat picker vs subagent dispatch).
 *
 * Frontend mirror of the sidecar module
 * `src-tauri/sidecar/agents/visibility.mjs`. The .mjs version is NOT
 * importable from `src/` (different runtime/build target), so the two
 * predicates are duplicated here with EXACTLY the same semantics:
 *
 *   - 'chat'     → pickable in the chat agent-prefix picker only
 *   - 'subagent' → dispatchable as a subagent (Agent/Task, spawn_subagent) only
 *   - 'both'     → both surfaces
 *
 * Used at call sites (AgentPrefixPill, MentionAutocomplete) to filter the
 * RENDERED picker options without touching the base `useAgents` hook
 * contract (locked decision #3 — filtering is a call-site concern). Label
 * resolution for an already-selected slug must NOT use these predicates:
 * a session pinned to a now-`subagent` agent still dispatches that agent's
 * prompt, so its display name must still resolve from the full list.
 *
 * @module lib/agents/visibility
 */

import type { Agent } from "@/lib/ipc/agents";

/** Agent visibility value (matches the IPC `Agent.visibility` union). */
export type AgentVisibility = Agent["visibility"];

/**
 * True when an agent may be picked in the chat agent-prefix picker.
 * Mirror of `isPickable` in agents/visibility.mjs.
 */
export function isPickableVisibility(v: AgentVisibility): boolean {
  return v === "chat" || v === "both";
}

/**
 * True when an agent may be dispatched as a subagent.
 * Mirror of `isDispatchable` in agents/visibility.mjs.
 */
export function isDispatchableVisibility(v: AgentVisibility): boolean {
  return v === "subagent" || v === "both";
}
