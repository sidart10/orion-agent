/**
 * Tool Naming Utilities
 *
 * Handles parsing and formatting of tool names from:
 * - MCP servers: mcp__<server>__<tool>
 * - Built-in SDK tools: Write, Edit, Bash, etc.
 *
 * @module tool-naming
 */

/**
 * Parse MCP tool name into components
 *
 * @param {string} fullName - The full tool name
 * @returns {{server: string, tool: string, type: 'mcp'} | null}
 *
 * @example parseMcpToolName('mcp__slack__send_message')
 *          => { server: 'slack', tool: 'send_message', type: 'mcp' }
 * @example parseMcpToolName('mcp__claude-code-docs__searchDocs')
 *          => { server: 'claude-code-docs', tool: 'searchDocs', type: 'mcp' }
 */
export function parseMcpToolName(fullName) {
  if (!fullName || typeof fullName !== 'string') {
    return null;
  }

  // Standard MCP format: mcp__server__tool
  // Note: server and tool names can contain hyphens (e.g., claude-code-docs)
  const mcpMatch = fullName.match(/^mcp__([a-z0-9_-]+)__([a-z0-9_-]+)$/i);
  if (mcpMatch) {
    return { server: mcpMatch[1], tool: mcpMatch[2], type: 'mcp' };
  }

  return null;
}

/**
 * Check if a tool name is from an external source (MCP)
 *
 * @param {string} name - The tool name to check
 * @returns {boolean}
 */
export function isExternalToolName(name) {
  if (!name || typeof name !== 'string') {
    return false;
  }

  // MCP format - note hyphens allowed in server/tool names
  if (/^mcp__[a-z0-9_-]+__[a-z0-9_-]+$/i.test(name)) {
    return true;
  }
  return false;
}

/**
 * Built-in SDK tool names
 * Names of the built-in tools of the removed Claude Agent SDK
 */
const BUILTIN_TOOLS = [
  'Write',
  'Edit',
  'Read',
  'Bash',
  'Glob',
  'Grep',
  'Task',
  'Agent',
  'TodoWrite',
  'AskUserQuestion',
  'WebFetch',
  'WebSearch',
  'NotebookEdit',
  'Skill',
  'EnterPlanMode',
  'ExitPlanMode',
  'KillShell',
  'TaskOutput',
  'ToolSearch',
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
];

/**
 * Check if a tool name is a built-in SDK tool
 *
 * @param {string} name - The tool name to check
 * @returns {boolean}
 */
export function isBuiltinToolName(name) {
  return BUILTIN_TOOLS.includes(name);
}

/**
 * Format external tool name for UI display
 *
 * @param {string} fullName - The full tool name
 * @returns {string} Formatted display name
 *
 * @example formatToolName('mcp__slack__send_message')
 *          => 'Slack › Send Message'
 * @example formatToolName('mcp__claude-code-docs__searchDocs')
 *          => 'Claude Code Docs › Search Docs'
 */
export function formatToolName(fullName) {
  const parsed = parseMcpToolName(fullName);
  if (!parsed) return fullName;

  // Convert server name: claude-code-docs → Claude Code Docs
  const serverLabel = parsed.server
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  // Convert tool name: send_message → Send Message
  const toolLabel = parsed.tool
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  return `${serverLabel} › ${toolLabel}`;
}

/**
 * Icon hints for tool types based on server name
 */
const ICON_MAP = {
  gmail: 'mail',
  slack: 'message-square',
  googlecalendar: 'calendar',
  shadcn: 'component',
  docs: 'book-open',
  'claude-code-docs': 'book-open',
  github: 'github',
  filesystem: 'folder',
  postgres: 'database',
};

/**
 * Get icon hint for a tool based on its server/type
 *
 * @param {string} fullName - The full tool name
 * @returns {string} Icon hint (lucide icon name)
 */
export function getToolIconHint(fullName) {
  const parsed = parseMcpToolName(fullName);
  if (!parsed) return 'tool';

  const serverKey = parsed.server.toLowerCase();
  return ICON_MAP[serverKey] || 'tool';
}

/**
 * Get all built-in tool names
 *
 * @returns {string[]} Array of built-in tool names
 */
export function getBuiltinToolNames() {
  return [...BUILTIN_TOOLS];
}
