/**
 * Subagent Detection Helpers (Epic A5 Phase 2)
 * Extracted from tool-handler.mjs (TD-009)
 */

export function isTaskTool(toolName) {
  return toolName === 'Task' || toolName === 'Agent';
}

/**
 * Known agent type keywords for inference from description text.
 * Populated at runtime via initAgentKeywords() — no hardcoded agent names.
 * This is a best-effort heuristic — cosmetic-only (affects display name, not routing).
 */
const AGENT_KEYWORDS = new Set(['general-purpose']);

/**
 * Initialize agent keywords from loaded agent names.
 * Called once per query after agents are loaded from filesystem + SDK options.
 * @param {string[]} agentNames - Agent type names (from filenames + programmatic agents)
 */
export function initAgentKeywords(agentNames) {
  for (const name of agentNames) {
    if (name) AGENT_KEYWORDS.add(name.toLowerCase());
  }
}

/**
 * Register additional agent keywords (e.g., from plugins).
 * @param {string[]} keywords - Agent type names to add
 */
export function registerAgentKeywords(keywords) {
  for (const kw of keywords) {
    if (kw) AGENT_KEYWORDS.add(kw.toLowerCase());
  }
}

/**
 * Infer agent type from description text when subagent_type is not provided.
 * @param {string} text - Description or prompt text
 * @returns {string} Agent type or 'general-purpose'
 */
export function inferAgentType(text) {
  if (!text) return 'general-purpose';
  const lower = text.toLowerCase();
  for (const keyword of AGENT_KEYWORDS) {
    if (lower.includes(keyword)) return keyword;
  }
  return 'general-purpose';
}

/**
 * Extract agentId from Task tool result content.
 * @param {unknown} content - Result content (string, object, or array)
 * @returns {string|undefined} agentId if found
 */
export function extractAgentIdFromResult(content) {
  if (content == null) {
    return undefined;
  }

  let text;
  if (typeof content === 'string') {
    text = content;
  } else {
    try {
      text = JSON.stringify(content);
    } catch {
      return undefined;
    }
  }

  if (!text || !text.trim()) {
    return undefined;
  }

  const match = text.match(/agentId:\s*([a-f0-9-]+)/);
  return match ? match[1] : undefined;
}

