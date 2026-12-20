/**
 * Frontend Plugin Manager API (Phase 2)
 *
 * Reads installed_plugins.json directly via Tauri's fs API; it never writes
 * it. Every write goes through a `plugin_*` Tauri command wrapped in
 * `src/lib/ipc/plugins.ts` and handled by the sidecar.
 * The sidecar reads this same file at query time.
 *
 * Used by: settings UI, plugin list components, stores.
 */

import { readTextFile, exists, readDir } from '@tauri-apps/plugin-fs'
import { join } from '@tauri-apps/api/path'
import { getOrionRoot } from '@/lib/path-service'
import type {
  InstalledPlugin,
  PluginInfo,
  PluginManifest,
  ConnectorEntry,
  ConnectorType,
  AgentPackDetail,
  SkillEntry,
} from './types'

const REGISTRY_FILE = 'installed_plugins.json'

async function getPluginsDir(): Promise<string> {
  const orionRoot = getOrionRoot()
  return await join(orionRoot, '.orion', 'plugins')
}

async function getRegistryPath(): Promise<string> {
  const dir = await getPluginsDir()
  return await join(dir, REGISTRY_FILE)
}

/**
 * Read the plugin registry from disk.
 * Returns a default empty registry if file is missing or corrupt.
 */
async function readRegistry(): Promise<{ version: number; plugins: InstalledPlugin[] }> {
  const path = await getRegistryPath()
  if (!(await exists(path))) {
    return { version: 1, plugins: [] }
  }
  try {
    const content = await readTextFile(path)
    return JSON.parse(content)
  } catch {
    return { version: 1, plugins: [] }
  }
}

// =============================================================================
// Private Helpers (Enrichment)
// =============================================================================

const VALID_CONNECTOR_TYPES: Set<string> = new Set(['mcp-http', 'mcp-stdio'])

/**
 * Read and parse plugin.json manifest from the plugin install directory.
 * Returns null if the manifest is missing or corrupt.
 */
async function readManifest(installPath: string): Promise<PluginManifest | null> {
  try {
    // Primary: .claude-plugin/plugin.json (standard per plugin-validator.mjs)
    const standardPath = await join(installPath, '.claude-plugin', 'plugin.json')
    if (await exists(standardPath)) {
      const content = await readTextFile(standardPath)
      return JSON.parse(content) as PluginManifest
    }
    // Fallback: plugin.json at root (legacy/simple plugins)
    const rootPath = await join(installPath, 'plugin.json')
    if (await exists(rootPath)) {
      const content = await readTextFile(rootPath)
      return JSON.parse(content) as PluginManifest
    }
    return null
  } catch {
    return null
  }
}

/**
 * Parse a CONNECTORS.md markdown table into ConnectorEntry[].
 *
 * Expected format:
 * | Category | Placeholder | Included | Type |
 * |----------|-------------|----------|------|
 * | Email    | ~~email     | GMAIL    | mcp-http |
 */
function parseConnectorsMd(content: string): ConnectorEntry[] {
  const lines = content.split('\n')
  const entries: ConnectorEntry[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    // Skip empty lines, non-table lines, header separator lines
    if (!trimmed.startsWith('|')) continue
    if (trimmed.includes('---')) continue

    const cells = trimmed
      .split('|')
      .map((c) => c.trim())
      .filter((c) => c.length > 0)

    if (cells.length < 4) continue

    const [category, placeholder, included, type] = cells

    // Skip header row (exact match on known header text)
    if (category.toLowerCase() === 'category') continue

    // Validate connector type
    if (!VALID_CONNECTOR_TYPES.has(type)) continue

    entries.push({
      category,
      placeholder,
      included,
      includedType: type as ConnectorType,
    })
  }

  return entries
}

/**
 * Read and parse CONNECTORS.md from the plugin install directory.
 * Returns empty array if the file is missing or corrupt.
 */
async function readConnectors(installPath: string): Promise<ConnectorEntry[]> {
  try {
    const connectorsPath = await join(installPath, 'CONNECTORS.md')
    if (!(await exists(connectorsPath))) return []
    const content = await readTextFile(connectorsPath)
    return parseConnectorsMd(content)
  } catch {
    return []
  }
}

/**
 * List .md files in a subdirectory (e.g., commands/, agents/).
 * Returns filenames with the .md extension stripped.
 * Returns empty array if directory doesn't exist.
 */
async function listDirEntries(installPath: string, subdir: string): Promise<string[]> {
  try {
    const dirPath = await join(installPath, subdir)
    if (!(await exists(dirPath))) return []
    const entries = await readDir(dirPath)
    return entries
      .filter((e) => !e.isDirectory && e.name.endsWith('.md'))
      .map((e) => e.name.replace(/\.md$/, ''))
  } catch {
    return []
  }
}

/**
 * List skill directories in the skills/ subdirectory.
 * Each skill is a directory; checks if SKILL.md exists within it.
 * Returns empty array if skills/ doesn't exist.
 */
async function listSkillEntries(installPath: string): Promise<SkillEntry[]> {
  try {
    const skillsDir = await join(installPath, 'skills')
    if (!(await exists(skillsDir))) return []
    const entries = await readDir(skillsDir)
    const skills: SkillEntry[] = []

    for (const entry of entries) {
      if (!entry.isDirectory) continue
      const skillMdPath = await join(skillsDir, entry.name, 'SKILL.md')
      const hasSkillMd = await exists(skillMdPath)
      skills.push({ name: entry.name, hasSkillMd })
    }

    return skills
  } catch {
    return []
  }
}

// =============================================================================
// Public API
// =============================================================================

/**
 * List all installed plugins as PluginInfo for UI display.
 * Reads manifest, connectors, and content directories for enrichment.
 */
export async function listPlugins(): Promise<PluginInfo[]> {
  const registry = await readRegistry()
  const results: PluginInfo[] = []

  for (const p of registry.plugins) {
    const manifest = await readManifest(p.installPath)
    const connectors = await readConnectors(p.installPath)
    const skills = await listSkillEntries(p.installPath)
    const agents = await listDirEntries(p.installPath, 'agents')

    results.push({
      name: p.name,
      version: p.version,
      description: manifest?.description ?? '',
      author: manifest?.author,
      keywords: manifest?.keywords,
      enabled: p.enabled,
      connectorCount: connectors.length,
      skillCount: skills.length,
      agentCount: agents.length,
    })
  }

  return results
}

/**
 * Toggle plugin enabled state.
 * Routes through sidecar IPC (single-writer) to prevent write contention.
 */
export { togglePlugin as setPluginEnabled } from '@/lib/ipc/plugins'

/**
 * Get details of a specific plugin.
 * Returns null if not found.
 */
export async function getPlugin(name: string): Promise<InstalledPlugin | null> {
  const registry = await readRegistry()
  return registry.plugins.find((p) => p.name === name) ?? null
}

/**
 * Get full agent pack detail for a specific plugin.
 * Includes all discoverable content (connectors, skills, agents).
 * Returns null if plugin is not found.
 */
/**
 * Read the content of a plugin file (skill or agent markdown).
 * Returns null if the file doesn't exist.
 */
export async function readPluginFileContent(
  installPath: string,
  kind: 'skill' | 'agent',
  name: string,
): Promise<{ content: string; filePath: string } | null> {
  try {
    let filePath: string
    switch (kind) {
      case 'skill':
        filePath = await join(installPath, 'skills', name, 'SKILL.md')
        break
      case 'agent':
        filePath = await join(installPath, 'agents', `${name}.md`)
        break
    }

    if (!(await exists(filePath))) return null
    const content = await readTextFile(filePath)
    return { content, filePath }
  } catch {
    return null
  }
}

export async function getPluginDetail(name: string): Promise<AgentPackDetail | null> {
  const plugin = await getPlugin(name)
  if (!plugin) return null

  const manifest = await readManifest(plugin.installPath)
  const connectors = await readConnectors(plugin.installPath)
  const skills = await listSkillEntries(plugin.installPath)
  const agentNames = await listDirEntries(plugin.installPath, 'agents')

  // Claude-Code plugin-compat: still walk the plugin's commands/ directory so the
  // discovery layer stays intact. The result is intentionally NOT surfaced as
  // marketplace product data (commands were purged from the UI + data model).
  void (await listDirEntries(plugin.installPath, 'commands'))

  return {
    ...plugin,
    description: manifest?.description ?? '',
    author: manifest?.author,
    keywords: manifest?.keywords,
    homepage: manifest?.homepage,
    connectors,
    skills,
    agents: agentNames.map((n) => ({ name: n })),
  }
}
