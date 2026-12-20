/**
 * assignee-menu — shared picker builder (board card + TaskListView + TaskDetailPanel).
 *
 * Locks the 2026-06-10 contract:
 * Orion FIRST (the butler — sentinel id, "hands it off now"), then Me, then
 * chat-pickable agents, Unassigned LAST. Choosing Orion emits the sentinel so
 * callers can trigger the hand-off execution.
 */

import { describe, it, expect, vi } from 'vitest'
import {
  buildAssigneeMenuItems,
  isOrionAssignee,
  ORION_ASSIGNEE_ID,
  type AssigneeChoice,
} from '@/lib/para/assignee-menu'

const AGENTS = [
  { id: 'agent_seeker', name: 'seeker' },
  { id: 'agent_scribe', name: 'scribe' },
]

describe('buildAssigneeMenuItems', () => {
  it('orders items Orion → Me → agents → Unassigned', () => {
    const items = buildAssigneeMenuItems(AGENTS, vi.fn())
    expect(items.map(i => i.label)).toEqual(['Orion', 'Me', 'seeker', 'scribe', 'Unassigned'])
  })

  it('separates the agent group and Unassigned from the system choices', () => {
    const items = buildAssigneeMenuItems(AGENTS, vi.fn())
    expect(items[2].separator).toBe(true) // first agent
    expect(items[3].separator).toBeFalsy()
    expect(items[4].separator).toBe(true) // Unassigned
  })

  it('emits the Orion sentinel choice (callers hand off on it)', () => {
    const onAssign = vi.fn()
    const items = buildAssigneeMenuItems(AGENTS, onAssign)
    items[0].onClick?.()
    expect(onAssign).toHaveBeenCalledWith({ type: 'agent', id: ORION_ASSIGNEE_ID, name: 'Orion' } satisfies AssigneeChoice)
  })

  it('emits typed choices for Me, agents, and Unassigned', () => {
    const onAssign = vi.fn()
    const items = buildAssigneeMenuItems(AGENTS, onAssign)
    items[1].onClick?.()
    expect(onAssign).toHaveBeenLastCalledWith({ type: 'user', id: null, name: 'me' })
    items[2].onClick?.()
    expect(onAssign).toHaveBeenLastCalledWith({ type: 'agent', id: 'agent_seeker', name: 'seeker' })
    items[4].onClick?.()
    expect(onAssign).toHaveBeenLastCalledWith({ type: null, id: null, name: null })
  })

  it('still offers Orion / Me / Unassigned with zero agents', () => {
    const items = buildAssigneeMenuItems([], vi.fn())
    expect(items.map(i => i.label)).toEqual(['Orion', 'Me', 'Unassigned'])
  })
})

describe('isOrionAssignee', () => {
  it('matches the sentinel id and the legacy raw string', () => {
    expect(isOrionAssignee({ assigneeId: ORION_ASSIGNEE_ID })).toBe(true)
    expect(isOrionAssignee({ assignee: 'orion' })).toBe(true)
    expect(isOrionAssignee({ assignee: 'Orion' })).toBe(true)
    expect(isOrionAssignee({ assigneeId: 'agent_seeker', assignee: 'seeker' })).toBe(false)
    expect(isOrionAssignee({})).toBe(false)
  })
})
