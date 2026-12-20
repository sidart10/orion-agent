/**
 * Plugin Loader (Phase 1A)
 *
 * Plugin discovery and SDK config builder.
 * Reads ~/Orion/.orion/plugins/installed_plugins.json, validates each enabled plugin,
 * and returns structured plugin data for handler.mjs consumption.
 *
 * Uses DI pattern for testability (ESM Mocking Lesson):
 * All fs, path, and dynamic import dependencies are injectable via _deps parameter.
 */

import { existsSync, readFileSync, mkdirSync, writeFileSync, readdirSync, cpSync } from 'fs';
import { join, basename } from 'path';
import { log } from '../protocol/emit.mjs';
import { verifyPluginForLoad as _verifyPluginForLoad, isBlockedCommit as _isBlockedCommit } from './plugin-registry.mjs';

const defaultDeps = {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  cpSync,
  join,
  basename,
  log,
  // P4-d: verify-on-load (don't load a tampered plugin's code). Injectable for tests.
  verifyPluginForLoad: _verifyPluginForLoad,
  // P4-e: known-bad commit deny-list check (don't load a blocked pinned commit).
  isBlockedCommit: _isBlockedCommit,
  importConstants: () => import('./constants.mjs'),
  importValidator: () => import('./plugin-validator.mjs'),
  importConnectorResolver: () => import('./connector-resolver.mjs'),
};

/**
 * Seed bundled first-party plugins on first run.
 *
 * Checks if installed_plugins.json exists. If not, scans {orionDir}/plugins/
 * for valid plugin directories and creates the registry file pointing to them.
 * Subsequent runs are a no-op (file already exists).
 *
 * @param {string} orionDir - Absolute path to the Orion project root
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 */
export async function seedBundledPlugins(orionDir, _deps = defaultDeps) {
  const {
    existsSync: _existsSync,
    readFileSync: _readFileSync,
    mkdirSync: _mkdirSync,
    writeFileSync: _writeFileSync,
    readdirSync: _readdirSync,
    cpSync: _cpSync,
    join: _join,
    basename: _basename,
    log: _log,
    importConstants,
    importValidator,
  } = _deps;

  const { INSTALLED_PLUGINS_FILE, ORION_PLUGINS_DIR, PLUGIN_CACHE_DIR } = await importConstants();

  // Already seeded — do nothing
  if (_existsSync(INSTALLED_PLUGINS_FILE)) {
    return;
  }

  const bundledDir = _join(orionDir, 'plugins');
  if (!_existsSync(bundledDir)) {
    _log('[plugins] No bundled plugins directory found');
    return;
  }

  // Scan for plugin directories
  const { validatePlugin } = await importValidator();
  const entries = _readdirSync(bundledDir, { withFileTypes: true })
    .filter((d) => d.isDirectory());

  const plugins = [];
  const now = new Date().toISOString();

  for (const dir of entries) {
    const pluginPath = _join(bundledDir, dir.name);
    const validation = await validatePlugin(pluginPath);

    if (!validation.valid) {
      _log(`[plugins] Skipping bundled plugin ${dir.name}: ${validation.errors.join(', ')}`);
      continue;
    }

    const name = validation.manifest?.name || dir.name;
    const version = validation.manifest?.version || '1.0.0';

    // Copy to versioned cache (don't point to bundled dir)
    const cacheDir = _join(PLUGIN_CACHE_DIR, 'orion-bundled', name, version);
    _mkdirSync(cacheDir, { recursive: true });
    _cpSync(pluginPath, cacheDir, { recursive: true });

    plugins.push({
      name,
      version,
      installPath: cacheDir,
      source: { type: 'local', path: pluginPath },
      scope: 'user',
      enabled: true,
      installedAt: now,
      updatedAt: now,
      // P4: first-party bundled plugin ⇒ verified (installPath under
      // PLUGIN_CACHE_DIR/orion-bundled/). Set explicitly here since the bundled
      // seed path bypasses the install fns that call deriveVerified.
      verified: true,
    });
  }

  if (plugins.length === 0) {
    _log('[plugins] No valid bundled plugins found');
    return;
  }

  // Create plugins directory and write registry
  _mkdirSync(ORION_PLUGINS_DIR, { recursive: true });
  const registry = { version: 1, plugins };
  _writeFileSync(INSTALLED_PLUGINS_FILE, JSON.stringify(registry, null, 2));

  _log(`[plugins] Seeded ${plugins.length} bundled plugins: ${plugins.map((p) => p.name).join(', ')}`);
}

/**
 * Compare two semver version strings (major.minor.patch).
 * Returns: -1 if a < b, 0 if a == b, 1 if a > b.
 *
 * @param {string} a - Version string (e.g., '1.2.3')
 * @param {string} b - Version string (e.g., '1.2.4')
 * @returns {number} -1, 0, or 1
 */
function compareSemver(a, b) {
  const partsA = (a || '0.0.0').split('.').map(Number);
  const partsB = (b || '0.0.0').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const va = partsA[i] || 0;
    const vb = partsB[i] || 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

/**
 * Sync bundled first-party plugins with the existing registry.
 *
 * Unlike seedBundledPlugins (which only runs on first install),
 * this function runs on every startup to ensure existing users
 * get new bundled plugins and updates to existing ones.
 *
 * For each bundled plugin:
 * - If NOT in registry → add it (new plugin discovered)
 * - If in registry AND bundled version > registry version → update
 *   (preserves user's enabled state)
 * - If in registry AND same/older version → skip (no-op)
 *
 * @param {string} orionDir - Absolute path to the Orion project root
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 */
export async function syncBundledPlugins(orionDir, _deps = defaultDeps) {
  const {
    existsSync: _existsSync,
    readFileSync: _readFileSync,
    mkdirSync: _mkdirSync,
    writeFileSync: _writeFileSync,
    readdirSync: _readdirSync,
    cpSync: _cpSync,
    join: _join,
    log: _log,
    importConstants,
    importValidator,
  } = _deps;

  const { INSTALLED_PLUGINS_FILE, PLUGIN_CACHE_DIR } = await importConstants();

  // If no registry exists, seedBundledPlugins handles first-run
  if (!_existsSync(INSTALLED_PLUGINS_FILE)) {
    return;
  }

  // Read current registry
  let registry;
  try {
    registry = JSON.parse(_readFileSync(INSTALLED_PLUGINS_FILE, 'utf-8'));
  } catch {
    return; // Corrupt registry — let other code handle it
  }

  const bundledDir = _join(orionDir, 'plugins');
  if (!_existsSync(bundledDir)) {
    return;
  }

  // Scan for bundled plugin directories
  const { validatePlugin } = await importValidator();
  const entries = _readdirSync(bundledDir, { withFileTypes: true })
    .filter((d) => d.isDirectory());

  const added = [];
  const updated = [];
  const now = new Date().toISOString();

  for (const dir of entries) {
    const pluginPath = _join(bundledDir, dir.name);
    const validation = await validatePlugin(pluginPath);

    if (!validation.valid) {
      _log(`[plugins] Skipping bundled plugin ${dir.name}: ${validation.errors.join(', ')}`);
      continue;
    }

    const name = validation.manifest?.name || dir.name;
    const bundledVersion = validation.manifest?.version || '1.0.0';

    // Check if already in registry
    const existing = registry.plugins.find((p) => p.name === name);

    if (!existing) {
      // New plugin — add to registry
      const cacheDir = _join(PLUGIN_CACHE_DIR, 'orion-bundled', name, bundledVersion);
      _mkdirSync(cacheDir, { recursive: true });
      _cpSync(pluginPath, cacheDir, { recursive: true });

      registry.plugins.push({
        name,
        version: bundledVersion,
        installPath: cacheDir,
        source: { type: 'local', path: pluginPath },
        scope: 'user',
        enabled: true,
        installedAt: now,
        updatedAt: now,
      });

      added.push(name);
    } else if (compareSemver(bundledVersion, existing.version) > 0) {
      // Newer version available — update (preserve user's enabled state)
      const cacheDir = _join(PLUGIN_CACHE_DIR, 'orion-bundled', name, bundledVersion);
      _mkdirSync(cacheDir, { recursive: true });
      _cpSync(pluginPath, cacheDir, { recursive: true });

      existing.version = bundledVersion;
      existing.installPath = cacheDir;
      existing.updatedAt = now;
      // Preserve: existing.enabled, existing.installedAt, existing.scope

      updated.push(name);
    }
    // else: same or older version — no-op
  }

  if (added.length > 0 || updated.length > 0) {
    _writeFileSync(INSTALLED_PLUGINS_FILE, JSON.stringify(registry, null, 2));
    const parts = [];
    if (added.length > 0) parts.push(`added: ${added.join(', ')}`);
    if (updated.length > 0) parts.push(`updated: ${updated.join(', ')}`);
    _log(`[plugins] Synced bundled plugins (${parts.join('; ')})`);
  }
}

/**
 * Migrate registry entries that point to bundled dirs into the versioned cache.
 * Runs on every startup (idempotent — skips entries already in cache).
 *
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 */
export async function migrateRegistryToCache(_deps = defaultDeps) {
  const { PLUGIN_CACHE_DIR } = await _deps.importConstants();
  const { readRegistry, writeRegistry } = await import('./plugin-registry.mjs');
  const registry = readRegistry(_deps);
  let changed = false;

  for (const entry of registry.plugins) {
    // Skip if already in cache
    if (entry.installPath.includes(PLUGIN_CACHE_DIR)) continue;
    // Skip if source is not local/bundled
    if (entry.source?.type !== 'local') continue;
    // Skip if source path doesn't exist (stale entry)
    if (!_deps.existsSync(entry.installPath)) continue;

    const version = entry.version || '1.0.0';
    const cacheDir = _deps.join(PLUGIN_CACHE_DIR, 'orion-bundled', entry.name, version);

    // Skip if cache dir already populated (idempotent)
    if (_deps.existsSync(cacheDir)) {
      entry.installPath = cacheDir;
      changed = true;
      continue;
    }

    _deps.mkdirSync(cacheDir, { recursive: true });
    _deps.cpSync(entry.installPath, cacheDir, { recursive: true });
    entry.installPath = cacheDir;
    changed = true;
    _deps.log(`[plugins] Migrated ${entry.name} to cache: ${cacheDir}`);
  }

  if (changed) writeRegistry(registry, _deps);
}

/**
 * Discover all enabled plugins from ~/Orion/.orion/plugins/installed_plugins.json
 *
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {Promise<Array<{ name: string, path: string, manifest: object, connectors: Array }>>}
 */
export async function discoverPlugins(_deps = defaultDeps) {
  const {
    existsSync: _existsSync,
    readFileSync: _readFileSync,
    join: _join,
    log: _log,
    importConstants,
    importValidator,
    importConnectorResolver,
  } = _deps;

  const plugins = [];

  const { INSTALLED_PLUGINS_FILE, PLUGIN_CONNECTORS_FILE } = await importConstants();

  if (!_existsSync(INSTALLED_PLUGINS_FILE)) {
    _log('[plugins] No installed_plugins.json found');
    return plugins;
  }

  let registry;
  try {
    registry = JSON.parse(_readFileSync(INSTALLED_PLUGINS_FILE, 'utf-8'));
  } catch (e) {
    _log(`[plugins] Failed to read installed_plugins.json: ${e.message}`);
    return plugins;
  }

  // Migrate legacy entries (pointing to bundled dirs) into versioned cache
  await migrateRegistryToCache(_deps);

  // Re-read after migration (migrateRegistryToCache may have updated the file)
  try {
    registry = JSON.parse(_readFileSync(INSTALLED_PLUGINS_FILE, 'utf-8'));
  } catch { /* use existing registry */ }

  const enabled = (registry.plugins || []).filter(p => p.enabled !== false);
  const { validatePlugin } = await importValidator();
  const { parseConnectorsMd } = await importConnectorResolver();

  for (const entry of enabled) {
    const pluginDir = entry.installPath;

    // P4-e: refuse to load a plugin pinned to a known-bad commit (before any work).
    const isBlocked = _deps.isBlockedCommit || _isBlockedCommit;
    if (entry.gitCommitSha && isBlocked(entry.gitCommitSha)) {
      _log(`[plugins] BLOCKED COMMIT — skipping ${entry.name} (pinned ${entry.gitCommitSha} is on the deny-list)`);
      continue;
    }

    const validation = await validatePlugin(pluginDir);

    if (!validation.valid) {
      _log(`[plugins] Skipping ${entry.name}: ${validation.errors.join(', ')}`);
      continue;
    }

    // P4-d: verify-on-load — do NOT load a tampered plugin's code. A manifested
    // file that was modified or went missing fails closed (the plugin is excluded
    // from this load, NOT silently disabled in the registry). `added` files are
    // not tamper (T2); no-manifest/bundled plugins trust on load (T1).
    const verifyFn = _deps.verifyPluginForLoad || _verifyPluginForLoad;
    try {
      const verify = verifyFn(entry);
      if (verify?.tampered) {
        _log(
          `[plugins] TAMPER DETECTED — skipping ${entry.name} ` +
            `(modified=${(verify.modified || []).join(',')} missing=${(verify.missing || []).join(',')})`,
        );
        continue;
      }
    } catch (e) {
      _log(`[plugins] Warning: verify-on-load failed for ${entry.name}: ${e?.message}`);
    }

    // Load connectors if CONNECTORS.md exists
    let connectors = [];
    const connectorsPath = _join(pluginDir, PLUGIN_CONNECTORS_FILE);
    if (_existsSync(connectorsPath)) {
      try {
        const content = _readFileSync(connectorsPath, 'utf-8');
        connectors = parseConnectorsMd(content);
      } catch (e) {
        _log(`[plugins] Warning: failed to parse CONNECTORS.md for ${entry.name}: ${e?.message}`);
      }
    }

    plugins.push({
      name: entry.name,
      path: pluginDir,
      manifest: validation.manifest || { name: entry.name },
      connectors,
    });
  }

  _log(`[plugins] Discovered ${plugins.length} enabled plugins: ${plugins.map(p => p.name).join(', ')}`);
  return plugins;
}

