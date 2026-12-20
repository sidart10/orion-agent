/**
 * Pi Prompt Adapter - Strips Claude-specific patterns from text
 *
 * Used by:
 * - pi-subagent-runner.mjs (IMPL-3) to clean agent body text for child sessions
 *
 * @module engine/pi-prompt-adapter
 */

/**
 * Patterns to strip from text when routing to non-Claude models.
 * Each entry is { pattern: RegExp, replacement: string }.
 */
const STRIP_PATTERNS = [
  // MCP tool name references (mcp__orion__*, mcp__services__*, mcp__canvas__*, etc.)
  { pattern: /mcp__[a-z_]+__[a-zA-Z_]+/g, replacement: '' },

  // Tool use XML blocks (Claude-specific format)
  { pattern: /<tool_use>[\s\S]*?<\/tool_use>/g, replacement: '' },
  { pattern: /<tool_result>[\s\S]*?<\/tool_result>/g, replacement: '' },

  // Claude Code-specific instructions (lines mentioning "Claude Code" or "Agent SDK")
  { pattern: /^.*(?:Claude Code|Agent SDK|claude_code|CLAUDE_CONFIG_DIR).*$/gm, replacement: '' },

  // Hook-specific instructions (lines about hooks, settingSources, CLAUDE_SKILL_DIR)
  { pattern: /^.*(?:settingSources|CLAUDE_SKILL_DIR|PreToolUse|PostToolUse).*$/gm, replacement: '' },

  // SDK-specific tool names (Read, Write, Edit, Bash, Glob, Grep, Agent, Task)
  // Only strip when they appear as tool references, not as English words
  { pattern: /\b(?:the (?:Read|Write|Edit|Bash|Glob|Grep|Agent|Task) tool)\b/g, replacement: '' },

  // Collapse multiple blank lines left by stripping
  { pattern: /\n{3,}/g, replacement: '\n\n' },
];

/**
 * Strip Claude-specific patterns from text for non-Claude models.
 *
 * Handles both string input and legacy preset objects (extracts `append`).
 * Pure text transform — no skill/agent concatenation.
 *
 * @param {string|object|undefined} input - Text string or { type: 'preset', append: '...' }
 * @returns {string} Cleaned text suitable for non-Claude models
 */
export function stripClaudePatterns(input) {
  if (!input) return '';

  // Extract text from preset objects (stream path safety — T2 mitigation)
  let text;
  if (typeof input === 'string') {
    text = input;
  } else if (typeof input === 'object') {
    text = input.append || '';
  } else {
    return '';
  }

  for (const { pattern, replacement } of STRIP_PATTERNS) {
    text = text.replace(pattern, replacement);
  }

  return text.trim();
}

// Backward-compatible alias (will be removed after all callers migrate)
export const adaptPromptForPi = stripClaudePatterns;
