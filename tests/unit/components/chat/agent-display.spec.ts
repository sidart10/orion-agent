/**
 * agent-display utils — DF2 (resolveDisplayName consolidation) + DF4
 * (resolveAgentColor identity colors). chat-v3-subagent-streaming.
 *
 * resolveDisplayName is now the single runtime/vault-aware resolver;
 * getAgentDisplayName delegates to it with no runtime list. resolveAgentColor
 * returns a CSS-var string for the dynamic subagent identity dot.
 */

import { describe, it, expect } from 'vitest'
import {
  resolveDisplayName,
  getAgentDisplayName,
  resolveAgentColor,
} from '@/components/chat/ActivityStreamV3/utils/agent-display'

describe('resolveDisplayName (DF2 — single resolver)', () => {
  it('preserves a proper-cased runtime DB row name (authoritative for user/vault agents)', () => {
    const runtime = [{ slug: 'code-developer', name: 'Code Developer' }]
    expect(resolveDisplayName('code-developer', runtime)).toBe('Code Developer')
  })

  it('capitalizes a lowercase runtime name for display polish (librarian → Librarian)', () => {
    const runtime = [{ slug: 'librarian', name: 'librarian' }]
    expect(resolveDisplayName('librarian', runtime)).toBe('Librarian')
  })

  it('runtime row wins over the build-time registry', () => {
    const runtime = [{ slug: 'architect', name: 'Vault Architect' }]
    // Registry would capitalize to "Architect"; the runtime name overrides it.
    expect(resolveDisplayName('architect', runtime)).toBe('Vault Architect')
  })

  it('falls back to the capitalized build-time registry name (no runtime)', () => {
    // AGENT_REGISTRY stores name === slug (lowercase) → capitalized.
    expect(resolveDisplayName('architect')).toBe('Architect')
  })

  it('falls back to static non-agent labels', () => {
    expect(resolveDisplayName('agent')).toBe('Agent')
    expect(resolveDisplayName('Explore')).toBe('Explorer')
    expect(resolveDisplayName('general-purpose')).toBe('General')
  })

  it('capitalizes an unknown slug as a last resort', () => {
    expect(resolveDisplayName('mystery-helper')).toBe('Mystery-helper')
  })
})

describe('getAgentDisplayName (delegates to resolveDisplayName, static-only)', () => {
  it('preserves the prior static behavior', () => {
    expect(getAgentDisplayName('agent')).toBe('Agent')
    expect(getAgentDisplayName('Explore')).toBe('Explorer')
    expect(getAgentDisplayName('architect')).toBe('Architect')
    expect(typeof getAgentDisplayName('custom-agent')).toBe('string')
    expect(getAgentDisplayName('researcher')).toBeTruthy()
  })
})

describe('resolveAgentColor (DF4 — identity colors)', () => {
  it('maps built-in slugs to their identity color var', () => {
    expect(resolveAgentColor('general')).toBe('var(--color-orion-gold)')
    expect(resolveAgentColor('librarian')).toBe('var(--color-orion-agent-red)')
    expect(resolveAgentColor('architect')).toBe('var(--color-orion-agent-purple)')
    expect(resolveAgentColor('memory-bridge')).toBe('var(--color-orion-agent-purple)')
    expect(resolveAgentColor('seeker')).toBe('var(--color-orion-agent-blue)')
    expect(resolveAgentColor('code-developer')).toBe('var(--color-orion-agent-blue)')
    expect(resolveAgentColor('connector')).toBe('var(--color-orion-agent-green)')
    expect(resolveAgentColor('universal-executor')).toBe('var(--color-orion-agent-green)')
    expect(resolveAgentColor('scribe')).toBe('var(--color-orion-agent-teal)')
    expect(resolveAgentColor('sorter')).toBe('var(--color-orion-agent-orange)')
    expect(resolveAgentColor('transcriber')).toBe('var(--color-orion-agent-cyan)')
  })

  it('returns the generic purple identity for an empty slug', () => {
    expect(resolveAgentColor('')).toBe('var(--color-orion-agent-identity)')
  })

  it('hashes an unmapped slug into the palette deterministically', () => {
    const a = resolveAgentColor('totally-custom-agent')
    const b = resolveAgentColor('totally-custom-agent')
    expect(a).toBe(b) // stable: same slug → same color
    expect(a).toMatch(/^var\(--color-orion-agent-[a-z]+\)$/)
    // never the reserved gold (gold is the default Orion identity)
    expect(a).not.toBe('var(--color-orion-gold)')
  })
})
