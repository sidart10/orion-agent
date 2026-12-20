/**
 * Secret Scrubbing
 *
 * Extracted from memory/tools.mjs for shared use between MCP tools and CLI.
 * Patterns detect common API keys, tokens, and secret assignments.
 */

export const SECRET_PATTERNS = [
  /sk-ant-[a-zA-Z0-9-_]{20,}/g,
  /sk-[a-zA-Z0-9]{32,}/g,
  /ghp_[a-zA-Z0-9]{36,}/g,
  /ghu_[a-zA-Z0-9]{36,}/g,
  /AKIA[A-Z0-9]{16}/g,
  /eyJ[a-zA-Z0-9_-]{50,}\.[a-zA-Z0-9_-]{50,}/g,
  /xox[bpsar]-[a-zA-Z0-9-]{10,}/g,
  /[a-zA-Z0-9_-]*[Ss]ecret[a-zA-Z0-9_-]*\s*[:=]\s*['"][^'"]{8,}['"]/g,
];

/**
 * Replace known secret patterns in text with [REDACTED].
 * @param {string} text
 * @returns {string}
 */
export function scrubSecrets(text) {
  if (!text || typeof text !== 'string') return text;
  let result = text;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, '[REDACTED]');
  }
  return result;
}
