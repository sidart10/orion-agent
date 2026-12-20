/**
 * pluginDisplayName Utility Tests
 *
 * Tests the kebab-case to Title Case conversion utility
 * used across the marketplace UI.
 *
 * @see src/lib/plugins/display-name.ts
 */

import { describe, it, expect } from 'vitest'
import { pluginDisplayName } from '@/lib/plugins/display-name'

describe('pluginDisplayName', () => {
  it('converts kebab-case to Title Case', () => {
    expect(pluginDisplayName('inbox-process')).toBe('Inbox Process')
  })

  it('handles single word', () => {
    expect(pluginDisplayName('productivity')).toBe('Productivity')
  })

  it('handles multiple hyphens', () => {
    expect(pluginDisplayName('social-media-tools')).toBe('Social Media Tools')
  })

  it('handles empty string', () => {
    expect(pluginDisplayName('')).toBe('')
  })
})
