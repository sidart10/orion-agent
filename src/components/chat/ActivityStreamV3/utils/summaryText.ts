/**
 * Summary Text Generation
 *
 * Generates summary strings for collapsed activity stream display.
 * Handles grouping, counting, and tense transformation.
 */

import type { ActivityItem, ToolItem } from '../../activity-types'
import { parseToolName, INTERNAL_SERVERS, formatToolNameForDisplay } from '@/lib/tool-naming'

interface ToolCount {
  name: string
  count: number
  hasError: boolean
}

/**
 * Generate summary text from activity items
 *
 * Groups similar tools and creates a concise summary string.
 *
 * @param items - Array of activity items
 * @returns Summary string (e.g., "Read 3 files, searched 12 patterns")
 *
 * @example
 * generateSummary([
 *   { type: 'tool', name: 'Read', status: 'complete' },
 *   { type: 'tool', name: 'Read', status: 'complete' },
 *   { type: 'tool', name: 'Grep', status: 'complete' },
 * ])
 * // "Read 2 files, Searched 1 pattern"
 */
export function generateSummary(items: ActivityItem[]): string {
  const toolCounts: ToolCount[] = []
  const countedToolIds = new Set<string>()

  for (const item of items) {
    if (item.type === 'tool') {
      // Skip tools that belong to a sub-agent (they're summarized under the agent)
      if ((item as ToolItem).parentSubagentId) continue
      // TOOL_START/TOOL_COMPLETE can describe the same lifecycle; count the tool id once.
      if (countedToolIds.has(item.id)) continue
      countedToolIds.add(item.id)

      const existing = toolCounts.find((t) => normalizeToolName(t.name) === normalizeToolName(item.name))
      if (existing) {
        existing.count++
        if (item.isError) existing.hasError = true
      } else {
        toolCounts.push({
          name: item.name,
          count: 1,
          hasError: item.isError ?? false,
        })
      }
    }
  }

  const parts: string[] = []

  // Group similar tools: "Read 3 files"
  for (const tc of toolCounts) {
    const verb = getToolVerb(tc.name, tc.count)
    parts.push(verb)
  }

  // Count sub-agents
  const subagentCount = items.filter((i) => i.type === 'subagent').length
  if (subagentCount > 0) {
    parts.push(subagentCount === 1 ? 'Ran 1 agent' : `Ran ${subagentCount} agents`)
  }

  if (parts.length === 0) {
    return 'Processing...'
  }

  return parts.join(', ')
}

/**
 * Normalize tool name for comparison
 * Groups external tools by provider (slack, github, etc.)
 * Handles casing and variations like 'Read' vs 'read' vs 'READ'
 */
function normalizeToolName(name: string): string {
  // Parse MCP names first to extract the actual tool name
  const parsed = parseToolName(name)
  if (parsed) {
    // Internal tools: group by server name (orion, canvas, etc.)
    // This collapses mcp__orion__select_project + mcp__orion__list_tasks → "orion"
    if (INTERNAL_SERVERS.has(parsed.server)) {
      return `internal:${parsed.server}`
    }
    // External tools: normalize by server for grouping
    const serverKey = parsed.server.toLowerCase()
    if (serverKey === 'services') return 'services'
    if (serverKey === 'slack') return 'slack'
    if (serverKey === 'github') return 'github'
    if (serverKey === 'gmail') return 'email'
    if (serverKey === 'notion') return 'notion'
    if (serverKey === 'linear') return 'linear'
    if (serverKey === 'jira') return 'jira'
    if (serverKey === 'figma') return 'figma'
    return serverKey
  }

  const lower = name.toLowerCase().replace(/[_-]/g, '')

  // Group external tools by provider (legacy non-MCP format)
  if (lower.includes('slack')) return 'slack'
  if (lower.includes('github')) return 'github'
  if (lower.includes('gmail') || lower.includes('email')) return 'email'
  if (lower.includes('notion')) return 'notion'
  if (lower.includes('linear')) return 'linear'
  if (lower.includes('jira')) return 'jira'
  if (lower.includes('figma')) return 'figma'

  return lower
}

/**
 * Convert tool name + count to past tense summary
 *
 * @param toolName - The tool name
 * @param count - Number of times the tool was used
 * @returns Summary phrase (e.g., "Read 3 files")
 */
function getToolVerb(toolName: string, count: number): string {
  // Use normalized name for matching (same as normalizeToolName)
  const normalized = normalizeToolName(toolName)

  // Integration meta-tools (Tool Router): group under "Services"
  if (normalized === 'services') {
    return count === 1 ? 'Used integration' : `Used ${count} integrations`
  }

  // External tools first (they may contain "search" etc. in the original name)
  if (normalized === 'slack') {
    return `Slack: ${count} action${count > 1 ? 's' : ''}`
  }
  if (normalized === 'github') {
    return `GitHub: ${count} action${count > 1 ? 's' : ''}`
  }
  if (normalized === 'email') {
    return `Email: ${count} action${count > 1 ? 's' : ''}`
  }
  if (normalized === 'notion') {
    return `Notion: ${count} action${count > 1 ? 's' : ''}`
  }
  if (normalized === 'linear') {
    return `Linear: ${count} action${count > 1 ? 's' : ''}`
  }
  if (normalized === 'jira') {
    return `Jira: ${count} action${count > 1 ? 's' : ''}`
  }
  if (normalized === 'figma') {
    return `Figma: ${count} action${count > 1 ? 's' : ''}`
  }

  // Skill tool
  if (normalized === 'skill') {
    return count === 1 ? 'Running skill' : `Running ${count} skills`
  }

  // Internal tools
  if (normalized.includes('read')) {
    return `Read ${count} file${count > 1 ? 's' : ''}`
  }
  if (normalized.includes('grep') || normalized.includes('search')) {
    return `Searched ${count} pattern${count > 1 ? 's' : ''}`
  }
  if (normalized.includes('write') || normalized.includes('edit')) {
    return `Edited ${count} file${count > 1 ? 's' : ''}`
  }
  if (normalized.includes('bash') || normalized.includes('terminal')) {
    return `Ran ${count} command${count > 1 ? 's' : ''}`
  }
  if (normalized.includes('glob')) {
    return `Found files`
  }

  // Orion internal MCP servers — grouped by server
  if (normalized === 'internal:orion') {
    return count === 1 ? 'Used Orion' : `Used Orion (${count}x)`
  }
  if (normalized === 'internal:canvas') {
    return count === 1 ? 'Used Canvas' : `Used Canvas (${count}x)`
  }
  // Legacy schedule/workbench display mappings REMOVED in Phase 6 (migrated to CLI).

  // Default — use clean display name (strips mcp__server__ prefixes)
  const displayName = formatToolNameForDisplay(toolName)
  return `Used ${displayName}${count > 1 ? ` (${count}x)` : ''}`
}

/**
 * Format duration in human-readable form
 *
 * @param ms - Duration in milliseconds
 * @returns Formatted string (e.g., "1.2s", "450ms")
 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/**
 * Format token count for display
 *
 * @param tokens - Number of tokens
 * @returns Formatted string (e.g., "~4.2k", "~500")
 */
export function formatTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `~${(tokens / 1000).toFixed(1)}k`
  }
  return `~${tokens}`
}
