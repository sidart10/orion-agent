/**
 * Plugin Skill Badge Tests
 * Phase 4: Plugin Skill Visibility
 *
 * Tests that plugin-contributed skills display a namespace badge
 * in the command autocomplete palette.
 *
 * Test ID Convention: PSB-{SEQ}
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { CommandAutocompleteItem } from '@/components/chat/CommandAutocomplete/CommandAutocompleteItem'
import type { CommandInfo } from '@/components/chat/CommandAutocomplete/types'

// =============================================================================
// Plugin Badge Rendering
// =============================================================================

describe('Plugin Skill Badge in CommandAutocompleteItem', () => {
  it('PSB-001: renders plugin namespace badge for plugin-sourced commands', () => {
    const command: CommandInfo = {
      name: '/deploy',
      description: 'Deploy application to production',
      source: 'plugin',
      namespace: 'cloud-tools',
    }
    render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
      />
    )
    const badge = screen.getByTestId('plugin-namespace-badge')
    expect(badge).toBeInTheDocument()
    expect(badge).toHaveTextContent('cloud-tools')
  })

  it('PSB-002: does NOT render badge for non-plugin commands', () => {
    const command: CommandInfo = {
      name: '/clear',
      description: 'Clear conversation',
      source: 'builtin',
    }
    render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
      />
    )
    expect(screen.queryByTestId('plugin-namespace-badge')).not.toBeInTheDocument()
  })

  it('PSB-003: does NOT render badge for plugin commands without namespace', () => {
    const command: CommandInfo = {
      name: '/mystery',
      description: 'Some command',
      source: 'plugin',
    }
    render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
      />
    )
    expect(screen.queryByTestId('plugin-namespace-badge')).not.toBeInTheDocument()
  })

  it('PSB-004: badge uses Orion design tokens (not raw Tailwind)', () => {
    const command: CommandInfo = {
      name: '/deploy',
      description: 'Deploy',
      source: 'plugin',
      namespace: 'my-plugin',
    }
    render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
      />
    )
    const badge = screen.getByTestId('plugin-namespace-badge')
    // Badge should use Orion fg-subtle and bg-tertiary tokens
    expect(badge.className).toMatch(/text-orion-fg-subtle/)
    expect(badge.className).toMatch(/bg-orion-bg-tertiary/)
  })

  it('PSB-005: badge renders alongside description (after separator)', () => {
    const command: CommandInfo = {
      name: '/deploy',
      description: 'Deploy to production',
      source: 'plugin',
      namespace: 'cloud-tools',
    }
    render(
      <CommandAutocompleteItem
        command={command}
        isSelected={false}
        onSelect={vi.fn()}
        onHover={vi.fn()}
      />
    )
    // Description should still render
    expect(screen.getByTestId('command-description')).toHaveTextContent('Deploy to production')
    // Badge should be present
    expect(screen.getByTestId('plugin-namespace-badge')).toBeInTheDocument()
  })
})
