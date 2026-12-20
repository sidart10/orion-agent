/**
 * Plugin Validator (Phase 0B)
 *
 * Validates a plugin directory structure. Checks:
 * 1. Directory exists
 * 2. Optional manifest at .claude-plugin/plugin.json
 * 3. Manifest validates against PluginManifestSchema (Zod safeParseAsync)
 * 4. At least one component exists (commands/, skills/, agents/, hooks/, .mcp.json, or manifest)
 * 5. Skills directories contain SKILL.md files
 * 6. Command hooks in hooks/hooks.json produce a security warning
 * 7. If no manifest, derive name from directory basename
 *
 * Uses DI pattern for testability (ESM Mocking Lesson):
 * All fs, path, and dynamic import dependencies are injectable via _deps parameter.
 */

import { readFileSync, existsSync, readdirSync } from 'fs';
import { join, basename } from 'path';

const defaultDeps = {
  readFileSync,
  existsSync,
  readdirSync,
  join,
  basename,
  importConstants: () => import('./constants.mjs'),
  importSchemas: () => import('./schemas.mjs'),
};

/**
 * Validate a plugin directory structure.
 *
 * @param {string} pluginDir - Absolute path to the plugin directory
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {Promise<{ valid: boolean, errors: string[], manifest: object|null }>}
 */
export async function validatePlugin(pluginDir, _deps = defaultDeps) {
  const {
    readFileSync: _readFileSync,
    existsSync: _existsSync,
    readdirSync: _readdirSync,
    join: _join,
    basename: _basename,
    importConstants,
    importSchemas,
  } = _deps;

  const errors = [];
  let manifest = null;

  // 1. Check directory exists
  if (!_existsSync(pluginDir)) {
    return { valid: false, errors: ['Plugin directory does not exist'], manifest: null };
  }

  // 2. Check for manifest (optional per Claude Code spec)
  const { PLUGIN_MANIFEST_DIR, PLUGIN_MANIFEST_FILE } = await importConstants();
  const manifestPath = _join(pluginDir, PLUGIN_MANIFEST_DIR, PLUGIN_MANIFEST_FILE);

  if (_existsSync(manifestPath)) {
    try {
      const raw = JSON.parse(_readFileSync(manifestPath, 'utf-8'));

      // Validate with Zod
      const { PluginManifestSchema } = await importSchemas();
      const result = await PluginManifestSchema.safeParseAsync(raw);

      if (!result.success) {
        errors.push(
          `Invalid plugin.json: ${result.error.issues
            .map((i) => `${i.path?.length ? i.path.join('.') + ': ' : ''}${i.message}`)
            .join(', ')}`
        );
      } else {
        manifest = result.data;
      }
    } catch (e) {
      errors.push(`Failed to read plugin.json: ${e.message}`);
    }
  }

  // 3. Check for at least one component
  const hasCommands = _existsSync(_join(pluginDir, 'commands'));
  const hasSkills = _existsSync(_join(pluginDir, 'skills'));
  const hasAgents = _existsSync(_join(pluginDir, 'agents'));
  const hasHooks = _existsSync(_join(pluginDir, 'hooks'));
  const hasMcp = _existsSync(_join(pluginDir, '.mcp.json'));

  if (!hasCommands && !hasSkills && !hasAgents && !hasHooks && !hasMcp && !manifest) {
    errors.push('Plugin has no manifest and no discoverable components');
  }

  // 4. Validate skill directories contain SKILL.md
  if (hasSkills) {
    const skillDirs = _readdirSync(_join(pluginDir, 'skills'), { withFileTypes: true }).filter(
      (d) => d.isDirectory()
    );
    for (const dir of skillDirs) {
      if (!_existsSync(_join(pluginDir, 'skills', dir.name, 'SKILL.md'))) {
        errors.push(`Skill "${dir.name}" missing SKILL.md`);
      }
    }
  }

  // 5. Check for reserved MCP server name collisions
  if (hasMcp) {
    try {
      const mcpRaw = JSON.parse(
        _readFileSync(_join(pluginDir, '.mcp.json'), 'utf-8')
      );
      const { RESERVED_MCP_SERVERS } = await importConstants();
      // Handle both { mcpServers: { name: config } } and flat { name: config }
      const serverNames = Object.keys(mcpRaw?.mcpServers || mcpRaw || {});
      for (const serverName of serverNames) {
        if (RESERVED_MCP_SERVERS.has(serverName)) {
          errors.push(
            `MCP server name "${serverName}" is reserved by Orion`
          );
        }
      }
    } catch (e) {
      errors.push(`Failed to read .mcp.json: ${e.message}`);
    }
  }

  // 6. Check for command hooks (security warning)
  if (hasHooks) {
    try {
      const hooksContent = JSON.parse(_readFileSync(_join(pluginDir, 'hooks', 'hooks.json'), 'utf-8'));
      const hasCommandHooks = Object.values(hooksContent.hooks || {}).some(entries =>
        Array.isArray(entries) && entries.some(e =>
          Array.isArray(e.hooks) && e.hooks.some(h => h && h.type === 'command')
        )
      );
      if (hasCommandHooks) {
        errors.push('WARNING: Plugin contains command hooks that can execute shell commands');
      }
    } catch { /* hooks.json may not be valid JSON — skip check */ }
  }

  // 7. Check for reserved command names
  if (hasCommands) {
    try {
      const { RESERVED_COMMANDS } = await importConstants();
      const cmdEntries = _readdirSync(_join(pluginDir, 'commands'))
        .filter(f => f.endsWith('.md'));
      for (const cmdFile of cmdEntries) {
        const cmdName = cmdFile.replace(/\.md$/, '');
        if (RESERVED_COMMANDS.has(cmdName)) {
          errors.push(`WARNING: Plugin command "${cmdName}" shadows a built-in slash command`);
        }
      }
    } catch { /* commands dir unreadable — skip check */ }
  }

  // 8. If no manifest, derive name from directory basename
  if (!manifest) {
    manifest = { name: _basename(pluginDir) };
  }

  return {
    valid: errors.length === 0,
    errors,
    manifest,
  };
}
