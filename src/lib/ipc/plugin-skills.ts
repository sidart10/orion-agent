/**
 * Plugin Skills IPC Utilities
 * Phase 4: Plugin Skill Visibility
 *
 * Converts plugin skill discovery events into command store entries.
 * Plugin skills appear in the command autocomplete palette with namespace badges.
 */

import type { CommandInfo } from '@/components/chat/CommandAutocomplete/types'

/**
 * Convert a pluginSkills map (pluginName -> skillName[]) into CommandInfo entries
 * suitable for upserting into the command store.
 *
 * Each skill gets:
 * - name: '/skillName' (with leading slash)
 * - source: 'plugin'
 * - namespace: pluginName (displayed as badge in autocomplete)
 */
export function pluginSkillsToCommands(
  pluginSkills: Record<string, string[]>
): CommandInfo[] {
  const commands: CommandInfo[] = []

  for (const [pluginName, skills] of Object.entries(pluginSkills)) {
    for (const skill of skills) {
      const name = skill.startsWith('/') ? skill : `/${skill}`
      commands.push({
        name,
        description: `Plugin skill from ${pluginName}`,
        source: 'plugin',
        namespace: pluginName,
      })
    }
  }

  return commands
}
