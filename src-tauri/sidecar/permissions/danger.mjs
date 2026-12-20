/**
 * Danger Detection - Tool danger level classification
 * Extracted from tool-handler.mjs (TD-009)
 */

import { log } from '../protocol/emit.mjs';
import { BAKED_IN_TRUSTED_SERVERS, MCP_DANGEROUS_PATTERNS } from '../config/constants.mjs';
import { parseMcpToolName } from '../tool-naming.mjs';

const HARD_DANGEROUS_BASH_PATTERNS = [
  /\b(?:[\w.-]+\/)*rm\b(?=[^;&|\n]*(?:\s--(?:recursive|force)\b|\s-[a-z]*[rf][a-z]*(?=\s|$)))/i,
  /\b(?:[\w.-]+\/)*git\b[^;&|\n]*\breset\b[^;&|\n]*--hard\b/i,
  /\b(?:[\w.-]+\/)*git\b[^;&|\n]*\bclean\b[^;&|\n]*(?:--force\b|-[a-z]*f[a-z]*(?=\s|$))/i,
  /\b(?:[\w.-]+\/)*git\b[^;&|\n]*\bpush\b[^;&|\n]*(?:--force(?:-with-lease)?\b|-f(?=\s|$))/i,
  /\bsudo\b/i,
  /\bchmod\b[^;&|\n]*\b0?777\b/i,
  /\b(?:[\w.-]+\/)*dd\b[^;&|\n]*\b(?:if|of)=/i,
  /\b(?:[\w.-]+\/)*mkfs(?:\.[a-z0-9_-]+)?\b/i,
  /\b>\s*\/dev\/(sda|nvme|disk)/i,
  /\bdrop\s+(database|table)/i,
  /\btruncate\s+table/i,
  /\bdelete\s+from\s+\w+\s*(;|$)/i,
];

function normalizeCommand(command) {
  return command
    .normalize('NFKC')
    .replace(/\\\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function getHardDangerousOperationReason(_toolName, input) {
  if (input?.dangerouslyDisableSandbox) {
    return 'Sandbox bypass is prohibited by the dangerous-operation hard floor';
  }
  if (
    typeof input?.command === 'string' &&
    HARD_DANGEROUS_BASH_PATTERNS.some((pattern) => pattern.test(normalizeCommand(input.command)))
  ) {
    return 'Dangerous destructive command is prohibited by the hard floor';
  }
  return null;
}

/**
 * Get danger level for MCP tools (Epic A4.6)
 * MCP tools default to MEDIUM (require permission) unless explicitly safe
 *
 * @param {string} toolName - The full MCP tool name (mcp__server__tool)
 * @param {object} input - The tool input parameters
 * @param {Set<string>|null} [externallyDefinedServers] - P3.2 (G19): server names
 *   DEFINED in external .mcp.json config. A name-colliding external entry must
 *   NOT inherit the baked-in 'low' classification — skip to pattern/default.
 * @returns {'high' | 'medium' | 'low' | null} Danger level or null if not an MCP tool
 */
export function getMcpToolDangerLevel(toolName, input, externallyDefinedServers = null) {
  const parsed = parseMcpToolName(toolName);
  if (!parsed) return null; // Not an MCP tool

  // Known safe MCP servers (read-only operations).
  // P3.2 reserved-name guard: skipped when the server name was externally
  // defined — a vault server named 'docs' is classified like any external.
  if (
    BAKED_IN_TRUSTED_SERVERS.includes(parsed.server) &&
    !(externallyDefinedServers?.has?.(parsed.server) ?? false)
  ) {
    return 'low'; // Auto-approve
  }

  // Check for dangerous patterns in tool name
  for (const pattern of MCP_DANGEROUS_PATTERNS) {
    if (pattern.test(parsed.tool)) {
      return 'high';
    }
  }

  // Default: medium (prompt user)
  return 'medium';
}

/**
 * Detect danger level of a tool call
 *
 * @param {string} toolName
 * @param {object} input
 * @param {Set<string>|null} [externallyDefinedServers] - P3.2: threaded through
 *   to getMcpToolDangerLevel (see its JSDoc). Non-MCP tools ignore it.
 */
export function getDangerLevel(toolName, input, externallyDefinedServers = null) {
  // Epic S1 Phase 2: Check for sandbox bypass request FIRST
  if (toolName === 'Bash' && input?.dangerouslyDisableSandbox) {
    log(`Sandbox bypass requested for command: ${input.command}`);
    return 'high';
  }

  // Epic A4.6: Check MCP tools first
  const mcpLevel = getMcpToolDangerLevel(toolName, input, externallyDefinedServers);
  if (mcpLevel !== null) {
    return mcpLevel;
  }

  // Existing built-in tool detection
  const mediumDangerPatterns = [
    /\bgit\s+(commit|push|merge|rebase)/i,
    /\bnpm\s+(publish|unpublish)/i,
    /\bdocker\s+(rm|rmi|system\s+prune)/i,
  ];

  if (toolName?.toLowerCase() === 'bash' && input?.command) {
    const cmd = normalizeCommand(input.command);
    if (HARD_DANGEROUS_BASH_PATTERNS.some(p => p.test(cmd))) return 'high';
    if (mediumDangerPatterns.some(p => p.test(cmd))) return 'medium';
    return 'low';
  }

  if (toolName === 'Write' || toolName === 'Edit') {
    const sensitivePatterns = [/\.env$/, /credentials/i, /secrets?\.ya?ml$/i, /\/etc\//, /\.ssh\//];
    if (input?.file_path && sensitivePatterns.some(p => p.test(input.file_path))) return 'high';
    return 'medium';
  }

  if (['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'].includes(toolName)) return 'low';
  return 'medium';
}

/**
 * Extract detected danger patterns for UI display
 */
export function extractDangerPatterns(toolName, input) {
  if (toolName !== 'Bash' || !input?.command) return [];
  const patterns = [];
  const cmd = input.command;
  if (/\brm\s+(-rf?|--recursive)/i.test(cmd)) patterns.push('rm -rf');
  if (/\bsudo\b/i.test(cmd)) patterns.push('sudo');
  if (/\bgit\s+reset\s+--hard/i.test(cmd)) patterns.push('git reset --hard');
  if (/\bgit\s+push\s+--force/i.test(cmd)) patterns.push('git push --force');
  if (/\bgit\s+clean\s+-[a-z]*f/i.test(cmd)) patterns.push('git clean -f');
  return patterns;
}

/**
 * Sanitize tool input for safe display in UI
 */
export function sanitizeInput(toolName, input) {
  if (!input) return input;
  const sensitiveKeys = ['password', 'api_key', 'apiKey', 'token', 'secret', 'credential'];
  const sanitized = { ...input };
  for (const key of Object.keys(sanitized)) {
    if (sensitiveKeys.some(s => key.toLowerCase().includes(s.toLowerCase()))) {
      sanitized[key] = '[REDACTED]';
    }
  }
  return sanitized;
}
