/**
 * Slash Command Registry (V4 - Auto-Discovered)
 *
 * Re-exports the auto-generated registry and provides classification helpers.
 * The registry itself is generated from prompts/skills/<slug>/SKILL.md frontmatter
 * by scripts/generate-skill-registry.mjs.
 *
 * To regenerate: node scripts/generate-skill-registry.mjs
 */

// Re-export generated registry as the canonical source
export {
  COMMAND_REGISTRY,
  type SkillRegistryEntry as SlashCommandDef,
  type SkillRegistryEntry,
} from './generated-registry'

import { COMMAND_REGISTRY } from './generated-registry'

// Re-export agent registry for palette consumption
export { AGENT_REGISTRY, type AgentRegistryEntry } from '@/lib/agents/generated-agent-registry'

// =============================================================================
// Derived Collections
// =============================================================================

/** Map of command name -> definition for O(1) lookup */
export const COMMAND_MAP = new Map(COMMAND_REGISTRY.map(c => [c.name, c]))

/** Built-in commands only (category: 'command') */
export const COMMANDS = COMMAND_REGISTRY.filter(c => c.category === 'command')

/** Skill commands only (category: 'skill') */
export const SKILLS = COMMAND_REGISTRY.filter(c => c.category === 'skill')

// =============================================================================
// Classification Helpers
// =============================================================================

/**
 * Check if a command requires frontend handling before SDK passthrough.
 * Currently only /clear needs UI-side cleanup.
 */
export function isFrontendHandled(command: string): boolean {
  return command === '/clear' || command === '/terminal'
}

/**
 * Check if a command is in the canonical registry.
 */
export function isBuiltin(command: string): boolean {
  if (!command || command === '/' || !command.startsWith('/')) {
    return false
  }
  return COMMAND_MAP.has(command)
}

