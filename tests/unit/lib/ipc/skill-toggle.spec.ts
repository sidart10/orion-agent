/**
 * Tests for Phase 2: Frontend IPC wrapper for skill toggle
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock @tauri-apps/api/core
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}))

import { invoke } from '@tauri-apps/api/core'
import { toggleSkill } from '../../../../src/lib/ipc/skills'

describe('toggleSkill', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls invoke with toggle_skill command and correct params', async () => {
    await toggleSkill('recall', false)

    expect(invoke).toHaveBeenCalledWith('toggle_skill', {
      skillName: 'recall',
      enabled: false,
    })
  })

  it('calls invoke with enabled: true to re-enable', async () => {
    await toggleSkill('capture', true)

    expect(invoke).toHaveBeenCalledWith('toggle_skill', {
      skillName: 'capture',
      enabled: true,
    })
  })

  it('propagates errors from invoke', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Skill name invalid'))

    await expect(toggleSkill('../bad', true)).rejects.toThrow(
      'Skill name invalid',
    )
  })
})
