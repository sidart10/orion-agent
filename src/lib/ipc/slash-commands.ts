/**
 * Slash Commands IPC Wrappers
 *
 * Frontend functions for slash command registry IPC calls.
 * Provides CRUD operations for command management.
 *
 * Epic A5.7 - Slash Command Registry (Phase 3)
 */

import { invoke } from '@tauri-apps/api/core'
import type { CommandInfo } from '@/components/chat/CommandAutocomplete/types'

// Re-export types from shared location
export type { CommandSource, CommandCategory } from '@/types/commands'
import type { CommandSource, CommandCategory } from '@/types/commands'

export interface CommandRecord {
  id: number
  name: string
  description: string | null
  source: CommandSource
  category: CommandCategory | null
  priority: number
  isEnabled: boolean
  skillPath: string | null
  createdAt: string
  updatedAt: string
}

export interface UpsertCommandInput {
  name: string
  description?: string
  source: CommandSource
  category?: CommandCategory
  priority?: number
}

export interface UpdateCommandInput {
  description?: string
  category?: CommandCategory
  priority?: number
}

// =============================================================================
// Read Functions
// =============================================================================

/**
 * Get all enabled commands from the database.
 *
 * @returns Array of enabled CommandRecord objects
 */
export async function getEnabledCommands(): Promise<CommandRecord[]> {
  return invoke('get_enabled_commands')
}

/**
 * Get all commands (both enabled and disabled) from the database.
 *
 * @returns Array of all CommandRecord objects
 */
export async function getAllCommands(): Promise<CommandRecord[]> {
  return invoke('get_all_commands')
}

// =============================================================================
// Write Functions
// =============================================================================

/**
 * Upsert (insert or update) multiple commands.
 *
 * @param commands - Array of commands to upsert
 * @returns Array of updated CommandRecord objects
 */
export async function upsertCommands(commands: UpsertCommandInput[]): Promise<CommandRecord[]> {
  return invoke('upsert_commands', { commands })
}

/**
 * Toggle a command's enabled state.
 *
 * @param id - Command ID
 * @param isEnabled - New enabled state
 */
export async function toggleCommand(id: number, isEnabled: boolean): Promise<void> {
  await invoke('toggle_command', { id, isEnabled })
}

/**
 * Update a command's metadata.
 *
 * @param id - Command ID
 * @param updates - Fields to update
 */
export async function updateCommand(id: number, updates: UpdateCommandInput): Promise<void> {
  await invoke('update_command', {
    id,
    description: updates.description,
    category: updates.category,
    priority: updates.priority,
  })
}

/**
 * Delete a command from the database.
 *
 * @param id - Command ID to delete
 */
export async function deleteCommand(id: number): Promise<void> {
  await invoke('delete_command', { id })
}

// =============================================================================
// Helper Functions
// =============================================================================

/**
 * Convert a CommandRecord from the database to CommandInfo for UI display.
 *
 * @param record - Database command record
 * @returns CommandInfo for autocomplete UI
 */
export function toCommandInfo(record: CommandRecord): CommandInfo & { id: number; category?: CommandCategory; priority: number } {
  return {
    id: record.id,
    name: record.name,
    description: record.description ?? '',
    source: record.source,
    category: record.category ?? undefined,
    priority: record.priority,
  }
}
