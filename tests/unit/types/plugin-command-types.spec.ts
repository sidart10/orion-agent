/**
 * Plugin Command Type Tests
 * Phase 4: Plugin Skill Visibility
 *
 * Tests that the type system supports 'plugin' as a command source
 * and that CommandInfo supports an optional namespace field.
 *
 * Test ID Convention: PCT-{SEQ}
 */

import { describe, it, expect } from 'vitest'
import type { CommandSource, CommandSourceDB } from '@/types/commands'
import type { CommandInfo } from '@/components/chat/CommandAutocomplete/types'

describe('Plugin Command Types', () => {
  it('PCT-001: CommandSourceDB includes plugin as valid value', () => {
    // This test validates at runtime that we can assign 'plugin' to CommandSourceDB
    const source: CommandSourceDB = 'plugin'
    expect(source).toBe('plugin')
  })

  it('PCT-002: CommandSource includes plugin as valid value', () => {
    const source: CommandSource = 'plugin'
    expect(source).toBe('plugin')
  })

  it('PCT-003: CommandInfo supports optional namespace field', () => {
    const withNamespace: CommandInfo = {
      name: '/deploy',
      description: 'Deploy',
      source: 'plugin',
      namespace: 'cloud-tools',
    }
    expect(withNamespace.namespace).toBe('cloud-tools')
  })

  it('PCT-004: CommandInfo works without namespace field', () => {
    const withoutNamespace: CommandInfo = {
      name: '/clear',
      description: 'Clear',
      source: 'builtin',
    }
    expect(withoutNamespace.namespace).toBeUndefined()
  })
})
