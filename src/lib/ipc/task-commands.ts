/**
 * Task IPC Commands
 *
 * Frontend wrappers for task CRUD Tauri commands.
 * Emits `para-entity-synced` custom event after each mutation
 * so useCommandCenterData hook refreshes task data.
 */

import { invoke } from '@tauri-apps/api/core'

// ---------------------------------------------------------------------------
// Event helper
// ---------------------------------------------------------------------------

function emitTaskSync() {
  window.dispatchEvent(new CustomEvent('para-entity-synced'))
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/**
 * Create a new task inline from the Command Center.
 * `entityPath` is the PARA entity directory (e.g., ~/Orion/vaults/{uid}/Projects/my-project/).
 * If no entityPath, creates in the inbox area.
 */
export async function createTaskInline(
  title: string,
  entityPath: string,
  options?: {
    projectId?: string
    priority?: number | string
    status?: string
    dueDate?: string
    notes?: string
  }
): Promise<unknown> {
  const result = await invoke('create_task', {
    title,
    entityPath,
    projectId: options?.projectId,
    priority: options?.priority ?? 3,
    status: options?.status ?? 'todo',
    dueDate: options?.dueDate,
    notes: options?.notes,
  })
  emitTaskSync()
  return result
}

/**
 * Update fields on an existing task.
 */
export async function updateTask(
  taskId: string,
  updates: Record<string, unknown>
): Promise<unknown> {
  const result = await invoke('update_task', {
    taskId,
    updates,
  })
  emitTaskSync()
  return result
}

/**
 * Toggle task completion. If currently done, marks as todo.
 * If not done, marks as done via complete_task.
 */
export async function toggleTaskComplete(
  taskId: string,
  currentStatus: string
): Promise<unknown> {
  if (currentStatus === 'done') {
    // Undo completion
    return updateTask(taskId, { status: 'todo' })
  }
  const result = await invoke('complete_task', {
    taskId,
    completedBy: 'user',
  })
  emitTaskSync()
  return result
}

/**
 * Archive all completed tasks (set is_archived = 1).
 * Takes an array of task IDs to archive.
 */
export async function archiveCompletedTasks(taskIds: string[]): Promise<{ archived: number; failed: number }> {
  const results = await Promise.allSettled(
    taskIds.map((id) => updateTask(id, { isArchived: 1 }))
  )
  const archived = results.filter((r) => r.status === 'fulfilled').length
  const failed = results.filter((r) => r.status === 'rejected').length
  return { archived, failed }
}

/**
 * Delete a task permanently.
 */
export async function deleteTask(taskId: string): Promise<unknown> {
  const result = await invoke('delete_task', { taskId })
  emitTaskSync()
  return result
}
