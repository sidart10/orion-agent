/**
 * IPC wrapper for capability content reading.
 *
 * Phase 5: Capability Preview in Canvas (Command Center V3)
 * Reads skill/agent markdown content from the app source tree via Rust.
 */

import { invoke } from '@tauri-apps/api/core'

/**
 * Read skill or agent content from the prompts directory.
 *
 * Default (no filePath): Skills read `prompts/skills/{slug}/SKILL.md`,
 *   agents read `prompts/agents/{slug}.md`.
 *
 * With filePath: Reads the exact file within the capability directory.
 *   e.g. filePath="docx-tools/scripts/ooxml/pack.py" reads
 *   `prompts/skills/docx-tools/scripts/ooxml/pack.py`.
 */
export async function readCapabilityContent(
  capType: 'skill' | 'agent',
  slug: string,
  filePath?: string,
): Promise<string> {
  return invoke<string>('read_capability_content', {
    capType,
    slug,
    filePath: filePath ?? null,
  })
}

/**
 * A single entry returned by `list_capability_tree`.
 *
 * Plugin agents include `source: 'plugin'` and `pluginName` to distinguish
 * them from built-in agents in `prompts/agents/`.
 */
export interface CapabilityTreeEntry {
  name: string
  isDirectory: boolean
  /** Set to 'plugin' or 'user' for non-built-in sources */
  source?: 'plugin' | 'user'
  /** Name of the plugin (only when source is 'plugin') */
  pluginName?: string
}

/**
 * List directory contents of a capability type (skills or agents).
 *
 * Returns a flat list of entries with name and isDirectory.
 * Directories are sorted before files, then alphabetically.
 *
 * @param capType - 'skill' for prompts/skills/, 'agent' for prompts/agents/
 * @param relativePath - Optional sub-path within the capability directory
 */
export async function listCapabilityTree(
  capType: 'skill' | 'agent',
  relativePath?: string,
): Promise<CapabilityTreeEntry[]> {
  return invoke<CapabilityTreeEntry[]>('list_capability_tree', {
    capType,
    relativePath: relativePath ?? null,
  })
}
