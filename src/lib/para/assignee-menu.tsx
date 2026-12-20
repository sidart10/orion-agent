'use client'

/**
 * Assignee menu builder — shared by the project Tasks board card, TaskListView,
 * and the TaskDetailPanel so all pickers stay identical (one source of truth).
 *
 * Order: Orion → Me → agents →
 * Unassigned. Orion is the agent itself — NOT a catalog agent — represented by
 * the sentinel ORION_ASSIGNEE_ID. Choosing Orion both assigns AND hands the
 * task off ("hands it off now"); callers detect `choice.id === ORION_ASSIGNEE_ID`
 * and trigger execution after persisting.
 *
 * The chosen value is persisted via updateTask(id, { assigneeType, assigneeId,
 * assignee }); the Rust field_map in task_invoke.rs maps all three to their
 * snake_case columns.
 */

import type { DropdownMenuItem } from '@/components/ui/dropdown-menu'

/**
 * Sentinel assigneeId meaning "Orion itself". Catalog agent ids are
 * `agent_<slug>`, so a bare 'orion' can never collide.
 */
export const ORION_ASSIGNEE_ID = 'orion'

/** A task assignment selection emitted by a menu item. */
export interface AssigneeChoice {
  type: 'user' | 'agent' | null
  id: string | null
  name: string | null
}

/** Minimal agent shape the picker needs (subset of the IPC Agent). */
export interface AssigneeMenuAgent {
  id: string
  name: string
}

/** Square dot factory mirroring TaskDetailPanel's makeDot (ignores incoming className). */
function makeDot(colorClass: string, round = false) {
  return function Dot() {
    return <span className={`w-2 h-2 ${round ? 'rounded-dot ' : ''}${colorClass}`} />
  }
}
const OrionDot = makeDot('bg-orion-gold', true)
const AgentDot = makeDot('bg-orion-gold')
const UserDot = makeDot('bg-orion-fg-muted')

/** True when a stored assignee means "handed to Orion" (sentinel id, or the legacy raw string). */
export function isOrionAssignee(task: { assigneeId?: string | null; assignee?: string | null }): boolean {
  return task.assigneeId === ORION_ASSIGNEE_ID || (task.assignee ?? '').toLowerCase() === 'orion'
}

/**
 * Build the assignee dropdown items.
 *
 * @param agents  Chat-pickable agents (caller filters via isPickableVisibility).
 * @param onAssign  Called with the selected choice; the caller persists it (and
 *                  hands off to execution when choice.id === ORION_ASSIGNEE_ID).
 */
export function buildAssigneeMenuItems(
  agents: AssigneeMenuAgent[],
  onAssign: (choice: AssigneeChoice) => void,
): DropdownMenuItem[] {
  const items: DropdownMenuItem[] = [
    {
      label: 'Orion',
      icon: OrionDot,
      onClick: () => onAssign({ type: 'agent', id: ORION_ASSIGNEE_ID, name: 'Orion' }),
    },
    { label: 'Me', icon: UserDot, onClick: () => onAssign({ type: 'user', id: null, name: 'me' }) },
  ]
  agents.forEach((a, i) => {
    items.push({
      label: a.name,
      icon: AgentDot,
      // Group divider between the system choices (Orion/Me) and the agents.
      separator: i === 0,
      onClick: () => onAssign({ type: 'agent', id: a.id, name: a.name }),
    })
  })
  items.push({
    label: 'Unassigned',
    separator: true,
    onClick: () => onAssign({ type: null, id: null, name: null }),
  })
  return items
}
