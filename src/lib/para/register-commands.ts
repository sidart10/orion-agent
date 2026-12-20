/**
 * Skill Command Registration
 * Originally PARA-only (Epic B1), now registers ALL user-facing skills.
 *
 * Derives from COMMAND_REGISTRY (single source of truth) and upserts
 * into the database on app initialization. Also purges stale commands.
 */

import { invoke } from '@tauri-apps/api/core';
import { COMMAND_REGISTRY, type SlashCommandDef } from '@/lib/slash-commands/registry';
import { logger } from '@/lib/logger';

// =============================================================================
// Derived from COMMAND_REGISTRY (T3: single source of truth)
// =============================================================================

/** Skill commands to upsert into the database (all non-builtin entries) */
const SKILL_COMMANDS = COMMAND_REGISTRY
  .filter((c): c is SlashCommandDef & { source: 'skill' } => c.source === 'skill')
  .filter((c) => c.userInvocable !== false)
  .map(c => ({
    name: c.name,
    description: c.description,
    source: c.source,
    category: c.dbCategory,
    priority: c.priority,
  }));

/** All known command names that should exist in the DB (excludes model-only skills) */
const KNOWN_COMMAND_NAMES = new Set(
  COMMAND_REGISTRY
    .filter((c) => c.userInvocable !== false)
    .map(c => c.name)
);

// =============================================================================
// Registration
// =============================================================================

/**
 * Register all skill commands in the database.
 *
 * Called during app initialization (DatabaseProvider) to ensure
 * all skills are available in the autocomplete dropdown.
 *
 * Uses upsert semantics - safe to call multiple times.
 * Also purges stale commands (BMAD, old /para-*, SDK-discovered skills).
 */
export async function registerSkillCommands(): Promise<void> {
  try {
    await invoke('upsert_commands', {
      commands: SKILL_COMMANDS,
    });
    logger.debug('[Skills] Registered slash commands:', SKILL_COMMANDS.map((c) => c.name).join(', '));

    await purgeStaleCommands();
  } catch (error) {
    logger.error('[Skills] Failed to register slash commands:', error);
  }
}

/**
 * Remove stale commands from the database.
 * Deletes any entry not in KNOWN_COMMAND_NAMES
 * (except user-created 'custom' commands which are preserved).
 */
async function purgeStaleCommands(): Promise<void> {
  try {
    const { getEnabledCommands, deleteCommand } = await import('@/lib/ipc/slash-commands');
    const allCommands = await getEnabledCommands();
    let purged = 0;

    for (const cmd of allCommands) {
      if (KNOWN_COMMAND_NAMES.has(cmd.name)) continue;
      if (cmd.source === 'custom') continue;

      await deleteCommand(cmd.id);
      purged++;
    }

    if (purged > 0) {
      logger.info(`[Skills] Purged ${purged} stale commands from database`);
    }
  } catch (error) {
    logger.warn('[Skills] Failed to purge stale commands:', error);
  }
}

/**
 * Get the list of all skill command names.
 */
export function getSkillCommandNames(): string[] {
  return SKILL_COMMANDS.map((c) => c.name);
}
