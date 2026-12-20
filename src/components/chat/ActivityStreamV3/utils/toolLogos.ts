/**
 * Tool Logo Mapping
 *
 * Maps MCP tool names to Iconify logo icons.
 * Used by Activity Stream V3 for external tool brand display.
 *
 * Integration service logos are derived from the integration registry.
 * Additional logos for standalone MCP servers are listed below.
 */

import { INTEGRATIONS } from '@/lib/integrations'

/**
 * Map of tool name patterns to Iconify icon names
 * Format: 'keyword' -> 'logos:icon-name'
 *
 * @see https://icon-sets.iconify.design/logos/ for available brand logos
 */
export const TOOL_LOGO_MAP: Record<string, string> = {
  // From integrations registry (source of truth for service toolkits)
  ...Object.fromEntries(
    Object.entries(INTEGRATIONS).map(([slug, i]) => [slug, i.iconifyIcon])
  ),

  // Additional standalone MCP server logos
  teams: 'logos:microsoft-teams',
  linear: 'logos:linear-icon',
  jira: 'logos:jira',
  asana: 'logos:asana',
  gitlab: 'logos:gitlab',
  bitbucket: 'logos:bitbucket',
  figma: 'logos:figma',
  salesforce: 'logos:salesforce',
}

/**
 * CLI tool logos for Orion CLI delegation (ccw cli)
 * Keyed by the --tool flag value used in `ccw cli --tool <name>`
 */
export const CLI_TOOL_LOGOS: Record<string, string> = {
  gemini: 'simple-icons:googlegemini',
  claude: 'simple-icons:anthropic',
  codex: 'simple-icons:openai',
  qwen: 'simple-icons:alibabacloud',
  opencode: 'lucide:terminal',
}

/**
 * Orion CLI group branding
 * Maps `orion <group>` commands to display labels and Lucide icons.
 * Media is excluded — it has its own detection with prompt extraction.
 */
export const ORION_CLI_GROUPS: Record<string, { label: string; icon: string }> = {
  para:      { label: 'PARA',        icon: 'lucide:list-checks' },
  cron:      { label: 'Automations', icon: 'lucide:clock' },
  session:   { label: 'Session',     icon: 'lucide:message-square' },
  knowledge: { label: 'Knowledge',   icon: 'lucide:brain' },
}

/**
 * Get Iconify logo icon for a tool name
 *
 * Matches tool name against known patterns (case-insensitive).
 * Returns null if no matching logo is found.
 *
 * @param toolName - The tool name to look up (e.g., 'slack_search', 'github-create-pr')
 * @returns Iconify icon name (e.g., 'logos:slack-icon') or null
 *
 * @example
 * getToolLogo('slack_search_messages') // 'logos:slack-icon'
 * getToolLogo('create_github_issue')   // 'logos:github-icon'
 * getToolLogo('read_file')             // null
 */
export function getToolLogo(toolName: string): string | null {
  const normalized = toolName.toLowerCase().replace(/[_-]/g, '')
  for (const [key, icon] of Object.entries(TOOL_LOGO_MAP)) {
    const normalizedKey = key.toLowerCase().replace(/[_-]/g, '')
    if (normalized.includes(normalizedKey)) {
      return icon
    }
  }
  return null // Use default icon
}

/**
 * Check if a tool is an external tool (has a brand logo)
 *
 * @param toolName - The tool name to check
 * @returns true if the tool has a brand logo mapping
 *
 * @example
 * isExternalTool('slack_search')  // true
 * isExternalTool('Read')          // false
 */
export function isExternalTool(toolName: string): boolean {
  return getToolLogo(toolName) !== null
}

/**
 * Get all external tool logos from a list of tool names
 *
 * @param toolNames - Array of tool names
 * @returns Array of unique Iconify icon names
 *
 * @example
 * getExternalLogos(['slack_search', 'gmail_read', 'Read'])
 * // ['logos:slack-icon', 'logos:google-gmail']
 */
export function getExternalLogos(toolNames: string[]): string[] {
  const logos: string[] = []

  for (const name of toolNames) {
    const logo = getToolLogo(name)
    if (logo && !logos.includes(logo)) {
      logos.push(logo)
    }
  }

  return logos
}
