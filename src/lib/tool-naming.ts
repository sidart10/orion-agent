/**
 * Tool Naming Utilities (Frontend)
 *
 * TypeScript version of sidecar/tool-naming.mjs for UI use.
 * Keep in sync with sidecar implementation.
 *
 * @module tool-naming
 */

/**
 * Tool name parsing result
 */
export interface ParsedToolName {
  server: string;
  tool: string;
  type: 'mcp';
}

/**
 * Parse tool name into components
 *
 * @example parseToolName('mcp__slack__send_message')
 *          => { server: 'slack', tool: 'send_message', type: 'mcp' }
 * @example parseToolName('mcp__claude-code-docs__searchDocs')
 *          => { server: 'claude-code-docs', tool: 'searchDocs', type: 'mcp' }
 */
export function parseToolName(fullName: string): ParsedToolName | null {
  if (!fullName || typeof fullName !== 'string') {
    return null;
  }

  // MCP format (with hyphens allowed)
  const mcpMatch = fullName.match(/^mcp__([a-z0-9_-]+)__([a-z0-9_-]+)$/i);
  if (mcpMatch) {
    return { server: mcpMatch[1], tool: mcpMatch[2], type: 'mcp' };
  }

  return null;
}

/**
 * Check if a tool name is from an external source (MCP)
 */
export function isExternalTool(name: string): boolean {
  if (!name || typeof name !== 'string') {
    return false;
  }

  return /^mcp__[a-z0-9_-]+__[a-z0-9_-]+$/i.test(name);
}

/**
 * Built-in SDK tool names
 * Mirrors the built-in tool list of the removed Claude Agent SDK runtime (ADR-008)
 */
export const BUILTIN_TOOLS = [
  'Write',
  'Edit',
  'Read',
  'Bash',
  'Glob',
  'Grep',
  'Task',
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
] as const;

export type BuiltinToolName = (typeof BUILTIN_TOOLS)[number];

/**
 * Internal MCP servers whose tools display without the server prefix.
 * These are Orion's own tool servers, not external integrations.
 */
export const INTERNAL_SERVERS = new Set(['orion', 'canvas']);
// Legacy schedule/workbench servers REMOVED in Phase 6 (migrated to CLI).

/**
 * Internal / agent-plumbing tools that should NOT clutter the chat activity
 * stream — tool-discovery, agent-catalog lookups, runtime model switching, and
 * the Pi MCP-proxy gateway. These are mechanics the agent uses to find and route
 * tools, not user-meaningful work, so they are hidden from BOTH the rendered
 * tool rows and the activity summary.
 *
 * Deliberately EXCLUDES `knowledge_search` (a real memory/RAG search the user
 * cares about) and `spawn_subagent` (already card-deduped in the render-map —
 * hiding it unconditionally would drop the no-card fallback row).
 *
 * Deliberately EXCLUDES `ToolSearch` (since 2026-06-12): on claude-* models
 * large MCP servers (Notion etc.) defer their tools behind ToolSearch, so a
 * ToolSearch call is often the ONLY visible evidence the model is engaging
 * the user's connected tools. Hiding it made MCP turns look like the model
 * did nothing ("tool calls don't show on the UI"). It renders with a
 * friendly "Tool Search" label in ToolItemV3.
 */
export const INTERNAL_TOOLS = new Set<string>([
  // Claude SDK built-in plumbing
  'ListMcpResourcesTool',
  'ReadMcpResourceTool',
  // Pi internal discovery / lifecycle
  'agents_list',
  'agent_info',
  'switch_model',
  'mcp',
]);

/** True for agent-plumbing tools hidden from the chat stream + summary. */
export function isInternalTool(name: string): boolean {
  return INTERNAL_TOOLS.has(name);
}

/**
 * Check if a tool name is a built-in SDK tool
 */
export function isBuiltinTool(name: string): name is BuiltinToolName {
  return (BUILTIN_TOOLS as readonly string[]).includes(name);
}

/**
 * Format tool name for UI display
 *
 * @example formatToolNameForDisplay('mcp__slack__send_message')
 *          => 'Slack › Send Message'
 * @example formatToolNameForDisplay('mcp__claude-code-docs__searchDocs')
 *          => 'Claude Code Docs › Search Docs'
 */
export function formatToolNameForDisplay(fullName: string): string {
  const parsed = parseToolName(fullName);
  if (!parsed) return fullName;

  const toolLabel = parsed.tool
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  // Internal servers: show just the tool name (no server prefix)
  if (INTERNAL_SERVERS.has(parsed.server)) {
    return toolLabel;
  }

  // External servers: show "Server › Tool"
  const serverLabel = parsed.server
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  return `${serverLabel} › ${toolLabel}`;
}

/**
 * Icon hints for tool types
 */
export type ToolIconHint =
  | 'mail'
  | 'message-square'
  | 'calendar'
  | 'component'
  | 'book-open'
  | 'github'
  | 'folder'
  | 'database'
  | 'tool';

const ICON_MAP: Record<string, ToolIconHint> = {
  gmail: 'mail',
  slack: 'message-square',
  googlecalendar: 'calendar',
  shadcn: 'component',
  docs: 'book-open',
  'claude-code-docs': 'book-open',
  github: 'github',
  filesystem: 'folder',
  postgres: 'database',
  orion: 'database',
  canvas: 'component',
  // Legacy schedule-server icon REMOVED in Phase 6 (server removed).
};

/**
 * Get icon hint for a tool based on its server/type
 */
export function getToolIconHint(fullName: string): ToolIconHint {
  const parsed = parseToolName(fullName);
  if (!parsed) return 'tool';

  const serverKey = parsed.server.toLowerCase();
  return ICON_MAP[serverKey] || 'tool';
}
