/**
 * Plugin Skill Events Tests
 * Phase 4: Plugin Skill Visibility
 *
 * Tests for the pluginSkillsDiscovered event type and the listener
 * that converts plugin skills into command store entries.
 *
 * Test ID Convention: PSE-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PluginSkillsDiscoveredEvent } from '@/lib/ipc/chat-types'

// =============================================================================
// Type Tests
// =============================================================================

describe('PluginSkillsDiscoveredEvent type', () => {
  it('PSE-001: accepts valid plugin skills map', () => {
    const event: PluginSkillsDiscoveredEvent = {
      pluginSkills: {
        'cloud-tools': ['deploy', 'rollback', 'status'],
        'analytics': ['report', 'dashboard'],
      },
    }
    expect(event.pluginSkills).toHaveProperty('cloud-tools')
    expect(event.pluginSkills['cloud-tools']).toEqual(['deploy', 'rollback', 'status'])
  })

  it('PSE-002: accepts empty plugin skills map', () => {
    const event: PluginSkillsDiscoveredEvent = {
      pluginSkills: {},
    }
    expect(Object.keys(event.pluginSkills)).toHaveLength(0)
  })
})

// =============================================================================
// Plugin Skills to Commands Conversion
// =============================================================================

describe('pluginSkillsToCommands', () => {
  it('PSE-003: converts plugin skills map to command upsert inputs', async () => {
    const { pluginSkillsToCommands } = await import('@/lib/ipc/plugin-skills')

    const pluginSkills: Record<string, string[]> = {
      'cloud-tools': ['deploy', 'rollback'],
      'analytics': ['report'],
    }

    const commands = pluginSkillsToCommands(pluginSkills)

    expect(commands).toHaveLength(3)

    // First plugin's skills
    expect(commands[0]).toEqual({
      name: '/deploy',
      description: 'Plugin skill from cloud-tools',
      source: 'plugin',
      namespace: 'cloud-tools',
    })
    expect(commands[1]).toEqual({
      name: '/rollback',
      description: 'Plugin skill from cloud-tools',
      source: 'plugin',
      namespace: 'cloud-tools',
    })

    // Second plugin's skills
    expect(commands[2]).toEqual({
      name: '/report',
      description: 'Plugin skill from analytics',
      source: 'plugin',
      namespace: 'analytics',
    })
  })

  it('PSE-004: handles empty plugin skills map', async () => {
    const { pluginSkillsToCommands } = await import('@/lib/ipc/plugin-skills')
    const commands = pluginSkillsToCommands({})
    expect(commands).toEqual([])
  })

  it('PSE-005: handles plugin with empty skill array', async () => {
    const { pluginSkillsToCommands } = await import('@/lib/ipc/plugin-skills')
    const commands = pluginSkillsToCommands({ 'empty-plugin': [] })
    expect(commands).toEqual([])
  })

  it('PSE-006: prepends slash to skill names', async () => {
    const { pluginSkillsToCommands } = await import('@/lib/ipc/plugin-skills')
    const commands = pluginSkillsToCommands({ 'my-plugin': ['build'] })
    expect(commands[0].name).toBe('/build')
  })

  it('PSE-007: does not double-slash if skill name starts with slash', async () => {
    const { pluginSkillsToCommands } = await import('@/lib/ipc/plugin-skills')
    const commands = pluginSkillsToCommands({ 'my-plugin': ['/already-slashed'] })
    expect(commands[0].name).toBe('/already-slashed')
  })
})
