/**
 * Skill Management IPC
 *
 * Frontend wrappers for skill enable/disable and user skill CRUD Tauri commands.
 * Skills Architecture v2 — Phase 2: Enable/Disable, Phase 3: User Skill CRUD
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { upsertCommands } from '@/lib/ipc/slash-commands'
import type { UpsertCommandInput } from '@/lib/ipc/slash-commands'
import { logger } from '@/lib/logger'

/**
 * Toggle a skill on or off.
 *
 * Updates the skill manifest in app data. Changes take effect on the next
 * conversation (the session config dir cache prevents mid-conversation changes).
 *
 * @param skillName - Skill directory name (e.g. 'recall', 'deep-research')
 * @param enabled - true to enable, false to disable
 */
export async function toggleSkill(
  skillName: string,
  enabled: boolean,
): Promise<void> {
  await invoke('toggle_skill', { skillName, enabled })
}

/**
 * Get the skill manifest — returns list of disabled skill names.
 * Skills not in this list are enabled (opt-out model).
 */
export async function getSkillManifest(): Promise<string[]> {
  const result = await invoke<{ disabled: string[] }>('get_skill_manifest')
  return result.disabled
}

// ── Agent Management ────────────────────────────────────────────────────────

/**
 * Toggle an agent on or off. Same opt-out model as skills.
 */
export async function toggleAgent(agentSlug: string, enabled: boolean): Promise<void> {
  await invoke('toggle_agent', { agentSlug, enabled })
}

/**
 * Get the agent manifest — returns list of disabled agent slugs.
 */
export async function getAgentManifest(): Promise<string[]> {
  const result = await invoke<{ disabled: string[] }>('get_agent_manifest')
  return result.disabled
}

// ── Hook Management ─────────────────────────────────────────────────────────

export interface HookEntry {
  id: string
  name: string
  eventType: string
  hookType: 'command' | 'prompt' | 'unknown'
  matcher?: string
}

/**
 * Toggle a hook on or off. Same opt-out model.
 */
export async function toggleHook(hookId: string, enabled: boolean): Promise<void> {
  await invoke('toggle_hook', { hookId, enabled })
}

/**
 * Get the hook manifest — returns list of disabled hook IDs.
 */
export async function getHookManifest(): Promise<string[]> {
  const result = await invoke<{ disabled: string[] }>('get_hook_manifest')
  return result.disabled
}

/**
 * List all hooks from prompts/settings.json.
 */
export async function listHooks(): Promise<HookEntry[]> {
  const result = await invoke<{ hooks: HookEntry[] }>('list_hooks')
  return result.hooks
}

// ── Phase 3: User Skill CRUD ─────────────────────────────────────────────────

export interface UserSkill {
  name: string
  description: string
}

/**
 * Create a new user skill at ~/Orion/skills/{skillName}/.
 *
 * @param skillName - Skill directory name (lowercase, digits, hyphens only)
 * @param description - Short description for the skill
 * @param body - Optional skill body (markdown content after frontmatter)
 */
export async function createUserSkill(
  skillName: string,
  description: string,
  body?: string,
): Promise<void> {
  await invoke('create_user_skill', { skillName, description, body })
}

/**
 * Update an existing user skill's description and/or body.
 *
 * @param skillName - Skill directory name
 * @param description - New description (optional, keeps existing if omitted)
 * @param body - New body content (optional, keeps existing if omitted)
 */
export async function updateUserSkill(
  skillName: string,
  description?: string,
  body?: string,
): Promise<void> {
  await invoke('update_user_skill', { skillName, description, body })
}

/**
 * Delete a user skill and all its files.
 *
 * @param skillName - Skill directory name to delete
 */
export async function deleteUserSkill(skillName: string): Promise<void> {
  await invoke('delete_user_skill', { skillName })
}

/**
 * List all user skills from the vault (`{vault}/.orion/skills/`).
 *
 * @returns Array of user skills with name and description
 */
export async function listUserSkills(): Promise<UserSkill[]> {
  const result = await invoke<{ skills: UserSkill[] }>('list_user_skills')
  return result.skills
}

/**
 * Write a file VERBATIM inside a user skill's directory.
 *
 * `relPath` is relative to the skill folder (e.g. 'SKILL.md' or
 * 'scripts/run.py'). Byte-for-byte — preserves all frontmatter and content
 * (the parity-equivalent of the agent `configYaml` verbatim write). Vault-only;
 * built-ins must be customized into the vault first.
 *
 * @param skillName - Skill directory name
 * @param relPath - Path relative to the skill folder
 * @param content - Full file content to write verbatim
 */
export async function writeUserSkillFile(
  skillName: string,
  relPath: string,
  content: string,
): Promise<void> {
  await invoke('write_user_skill_file', { skillName, relPath, content })
}

/**
 * Customize a built-in skill IN PLACE — faithfully copy `prompts/skills/{slug}/`
 * (SKILL.md + nested files) into the vault as a same-slug override, making it
 * editable. Idempotent. Deleting the vault copy reverts to the built-in.
 *
 * @param skillName - Built-in skill slug to customize
 */
export async function customizeBuiltinSkill(skillName: string): Promise<void> {
  await invoke('customize_builtin_skill', { skillName })
}

// ── Phase 3: Event Subscription ──────────────────────────────────────────────

interface SkillChangedPayload {
  action: 'created' | 'updated' | 'deleted'
  skill: string
}

/**
 * Subscribe to skill-changed events from Rust backend.
 * When a user skill is created/updated/deleted, refreshes the command
 * store so autocomplete picks up the change immediately.
 *
 * @returns Cleanup function to unsubscribe
 */
export async function subscribeToSkillChangedEvents(): Promise<() => void> {
  const unlisten = await listen<SkillChangedPayload>(
    'skill-changed',
    async (event) => {
      const { action, skill } = event.payload
      logger.info(`[Skills] Skill ${action}: ${skill}, refreshing autocomplete...`)

      try {
        const userSkills = await listUserSkills()
        if (userSkills.length > 0) {
          const commands: UpsertCommandInput[] = userSkills.map((s) => ({
            name: `/${s.name}`,
            description: s.description || `User skill: ${s.name}`,
            source: 'skill' as const,
            category: 'custom' as const,
            priority: 50,
          }))
          await upsertCommands(commands)
          logger.debug(`[Skills] Upserted ${commands.length} user skill commands`)
        }
      } catch (error) {
        logger.warn('[Skills] Failed to refresh user skill commands:', error)
      }
    },
  )

  return unlisten
}
