/**
 * Command Store
 * Slash Commands - Database-backed command management
 *
 * Holds the slash-command rows the database returns (`getEnabledCommands`).
 * The frontend writes those rows from:
 * - `registerSkillCommands()` (`src/lib/para/register-commands.ts`) upserts
 *   every user-invocable skill entry of COMMAND_REGISTRY during app
 *   initialization.
 * - `upsertFromSdk()` adds the plugin skills carried by the
 *   `orion://plugin/skills-discovered` event (`src/hooks/useStreamingSession.ts`).
 * - `subscribeToSkillChangedEvents()` (`src/lib/ipc/skills.ts`) upserts the
 *   user skills from `listUserSkills()` on each `skill-changed` event.
 *
 * COMMAND_REGISTRY (`src/lib/slash-commands/generated-registry.ts`, the
 * checked-in output of `scripts/generate-skill-registry.mjs`) is the canonical
 * command list: the hardcoded built-ins (/clear, /compact, /terminal) plus
 * one entry per non-hidden `prompts/skills/<slug>/SKILL.md`.
 * `useCommandAutocomplete` starts from the registry and merges this store's
 * rows on top.
 */

import { create } from 'zustand'
import type { CommandInfo } from '@/components/chat/CommandAutocomplete/types'
import {
  getEnabledCommands,
  upsertCommands,
  toCommandInfo,
} from '@/lib/ipc/slash-commands'
import type { UpsertCommandInput } from '@/lib/ipc/slash-commands'

// Extended CommandInfo with database fields
type CommandInfoV2 = CommandInfo & {
  id?: number
  category?: string
  priority?: number
}

interface CommandStore {
  /** Database-backed commands */
  commands: CommandInfoV2[]
  /** Loading state */
  isLoading: boolean
  /** Last error */
  error: string | null

  /** Check if input starts with a known command */
  isCommand: (input: string) => boolean
  /** Load commands from database */
  loadCommands: () => Promise<void>
  /** Upsert SDK commands to database */
  upsertFromSdk: (commands: Array<{ name: string; description?: string; source?: string; category?: string; priority?: number }>) => Promise<void>
  /** Get sorted commands (by priority, then alphabetically) */
  getCommands: () => CommandInfoV2[]
  /** Clear error state */
  clearError: () => void

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void
}

export const useCommandStore = create<CommandStore>((set, get) => ({
  commands: [],
  isLoading: false,
  error: null,

  isCommand: (input) => {
    const trimmed = input.trim()
    if (!trimmed || !trimmed.startsWith('/')) return false

    // Extract command name (first word)
    const commandName = trimmed.split(/\s+/)[0]
    if (commandName === '/') return false

    // Check commands array
    return get().commands.some((cmd) => cmd.name === commandName)
  },

  loadCommands: async () => {
    set({ isLoading: true, error: null })
    try {
      const records = await getEnabledCommands()
      const commands = records.map((record) => toCommandInfo(record))
      set({ commands, isLoading: false })
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : 'Failed to load commands',
        isLoading: false,
      })
    }
  },

  upsertFromSdk: async (commands) => {
    try {
      const inputs: UpsertCommandInput[] = commands.map((cmd) => ({
        name: cmd.name,
        description: cmd.description,
        source: (cmd.source as UpsertCommandInput['source']) ?? 'sdk',
        category: cmd.category as UpsertCommandInput['category'],
        priority: cmd.priority,
      }))

      const records = await upsertCommands(inputs)
      const newCommands = records.map(toCommandInfo)

      // Merge with existing commands, updating by name
      set((state) => {
        const existingByName = new Map(state.commands.map((c) => [c.name, c]))
        for (const cmd of newCommands) {
          existingByName.set(cmd.name, cmd)
        }
        return { commands: Array.from(existingByName.values()) }
      })
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : 'Failed to upsert commands',
      })
    }
  },

  getCommands: () => {
    const commands = [...get().commands]
    return commands.sort((a, b) => {
      const priorityA = a.priority ?? Number.MAX_SAFE_INTEGER
      const priorityB = b.priority ?? Number.MAX_SAFE_INTEGER
      if (priorityA !== priorityB) return priorityA - priorityB
      return a.name.localeCompare(b.name)
    })
  },

  clearError: () => set({ error: null }),

  // Phase 9: Reset to initial state on sign-out
  reset: () => set({
    commands: [],
    isLoading: false,
    error: null,
  }),
}))
