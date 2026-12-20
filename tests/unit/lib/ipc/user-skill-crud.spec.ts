/**
 * Tests for Phase 3: User Skill CRUD IPC wrappers
 *
 * Tests that the frontend IPC wrappers correctly invoke the
 * corresponding Tauri commands with the right parameters.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock @tauri-apps/api/core
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(vi.fn()) }))

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  createUserSkill,
  updateUserSkill,
  deleteUserSkill,
  listUserSkills,
  subscribeToSkillChangedEvents,
} from '../../../../src/lib/ipc/skills'
import type { UserSkill } from '../../../../src/lib/ipc/skills'

describe('user skill discovery after direct file writes', () => {
  it('registers the current user skills only when the app emits skill-changed', async () => {
    vi.clearAllMocks()
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === 'list_user_skills') {
        return { skills: [{ name: 'file-created-skill', description: 'A skill written directly to the vault' }] }
      }
      return []
    })

    const unlisten = await subscribeToSkillChangedEvents()
    expect(invoke).not.toHaveBeenCalled()
    expect(listen).toHaveBeenCalledWith('skill-changed', expect.any(Function))
    const onChange = vi.mocked(listen).mock.calls.at(-1)![1]
    await onChange({
      event: 'skill-changed', id: 1,
      payload: { action: 'updated', skill: 'another-skill' },
    })

    expect(invoke).toHaveBeenCalledWith('list_user_skills')
    expect(invoke).toHaveBeenCalledWith('upsert_commands', {
      commands: [{
        name: '/file-created-skill',
        description: 'A skill written directly to the vault',
        source: 'skill', category: 'custom', priority: 50,
      }],
    })
    unlisten()
    vi.mocked(invoke).mockReset().mockResolvedValue(undefined)
  })
})

describe('createUserSkill', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls invoke with create_user_skill command and required params', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ success: true, skill: 'my-skill' })

    await createUserSkill('my-skill', 'A custom skill')

    expect(invoke).toHaveBeenCalledWith('create_user_skill', {
      skillName: 'my-skill',
      description: 'A custom skill',
      body: undefined,
    })
  })

  it('passes optional body parameter', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ success: true, skill: 'my-skill' })

    await createUserSkill('my-skill', 'A custom skill', 'Do something useful.')

    expect(invoke).toHaveBeenCalledWith('create_user_skill', {
      skillName: 'my-skill',
      description: 'A custom skill',
      body: 'Do something useful.',
    })
  })

  it('propagates errors from invoke', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Skill 'my-skill' already exists"))

    await expect(createUserSkill('my-skill', 'desc')).rejects.toThrow(
      "Skill 'my-skill' already exists",
    )
  })
})

describe('updateUserSkill', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls invoke with update_user_skill and all params', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ success: true, skill: 'my-skill' })

    await updateUserSkill('my-skill', 'New desc', 'New body')

    expect(invoke).toHaveBeenCalledWith('update_user_skill', {
      skillName: 'my-skill',
      description: 'New desc',
      body: 'New body',
    })
  })

  it('passes undefined for optional params when not provided', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ success: true, skill: 'my-skill' })

    await updateUserSkill('my-skill')

    expect(invoke).toHaveBeenCalledWith('update_user_skill', {
      skillName: 'my-skill',
      description: undefined,
      body: undefined,
    })
  })

  it('propagates errors from invoke', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Skill 'missing' does not exist"))

    await expect(updateUserSkill('missing', 'desc')).rejects.toThrow(
      "Skill 'missing' does not exist",
    )
  })
})

describe('deleteUserSkill', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls invoke with delete_user_skill command', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ success: true, skill: 'my-skill' })

    await deleteUserSkill('my-skill')

    expect(invoke).toHaveBeenCalledWith('delete_user_skill', {
      skillName: 'my-skill',
    })
  })

  it('propagates errors from invoke', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Skill 'missing' does not exist"))

    await expect(deleteUserSkill('missing')).rejects.toThrow(
      "Skill 'missing' does not exist",
    )
  })
})

describe('listUserSkills', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('calls invoke with list_user_skills and returns parsed skills', async () => {
    const mockSkills: UserSkill[] = [
      { name: 'my-skill', description: 'A custom skill' },
      { name: 'another-skill', description: 'Another one' },
    ]
    vi.mocked(invoke).mockResolvedValueOnce({ skills: mockSkills })

    const result = await listUserSkills()

    expect(invoke).toHaveBeenCalledWith('list_user_skills')
    expect(result).toEqual(mockSkills)
  })

  it('returns empty array when no user skills exist', async () => {
    vi.mocked(invoke).mockResolvedValueOnce({ skills: [] })

    const result = await listUserSkills()

    expect(result).toEqual([])
  })

  it('propagates errors from invoke', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Failed to read skills dir'))

    await expect(listUserSkills()).rejects.toThrow('Failed to read skills dir')
  })
})
