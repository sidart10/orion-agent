/**
 * Agent visibility resolution (chat picker vs subagent dispatch).
 *
 * Part of PLAN-agent-visibility-prompt-fix Phase 1.
 *
 * An agent's `visibility` controls which surfaces it appears on:
 *   - 'chat'     → pickable in the chat agent-prefix picker only
 *   - 'subagent' → dispatchable as a subagent (Agent/Task, spawn_subagent) only
 *   - 'both'     → both surfaces
 *
 * The field is parsed from config.yaml by the loader (may be null when
 * unset). `resolveVisibility` applies the default policy:
 *   - explicit valid value wins
 *   - built-in persona slugs (CHAT_ALLOWLIST) default to 'both'
 *   - other built-ins default to 'subagent' (helper agents, not chat personas)
 *   - vault/user agents default to 'both'
 *
 * Like the other agents/*.mjs modules: ESM, pure functions, JSDoc.
 *
 * @module agents/visibility
 */

/**
 * The persona built-in slugs that default to 'both' (chat-pickable AND
 * dispatchable). Every other built-in defaults to 'subagent'.
 *
 * Culled 2026-06-17 (Phase 5.3a) from 12 → 2: the PARA knowledge personas
 * (architect/librarian/seeker/scribe/sorter/connector/postman/transcriber/
 * universal-executor + the phantom memory-bridge) were archived because they
 * were redundant with the cheaper tool/skill layers (PARA MCP tools, the
 * vault-audit / inbox-triage skills, the auto-link knowledge graph) and Orion
 * had no per-agent signal to dispatch them. The survivors: `general` (the light
 * default executor) and `generative-expression` (real RAG → widget → canvas flow).
 *
 * @type {Set<string>}
 */
export const CHAT_ALLOWLIST = new Set([
  "general",
  "generative-expression",
]);

/** Valid visibility values. */
const VISIBILITY_VALUES = new Set(["chat", "subagent", "both"]);

/**
 * Resolve an agent's effective visibility.
 *
 * @param {string} slug - The agent slug.
 * @param {'chat'|'subagent'|'both'|null|undefined} parsed - Parsed config value.
 * @param {{ isBuiltin: boolean }} opts
 * @returns {'chat'|'subagent'|'both'}
 */
export function resolveVisibility(slug, parsed, { isBuiltin } = {}) {
  if (typeof parsed === "string" && VISIBILITY_VALUES.has(parsed)) {
    return parsed;
  }
  if (isBuiltin) {
    return CHAT_ALLOWLIST.has(slug) ? "both" : "subagent";
  }
  return "both";
}

/**
 * True when an agent may be dispatched as a subagent.
 *
 * @param {string} v
 * @returns {boolean}
 */
export function isDispatchable(v) {
  return v === "subagent" || v === "both";
}

/**
 * True when an agent may be picked in the chat agent-prefix picker.
 *
 * @param {string} v
 * @returns {boolean}
 */
export function isPickable(v) {
  return v === "chat" || v === "both";
}
