/**
 * Marketplace Repository Sync
 *
 * Manages local clones of marketplace GitHub repos.
 * - syncMarketplace(name): git clone or git pull, then build manifest index
 * - syncMarketplaceIfStale(name, maxAgeMs): skip git entirely when the manifest index is fresh
 * - listMarketplacePlugins(name): read from manifest index (fallback to dir scan)
 * - buildManifestIndex(marketplacePath): scan subdirs and write .manifest-index.json
 * - getMarketplacePlugin(name, pluginName): read manifest from marketplace repo
 *
 * Uses DI pattern for testability (ESM Mocking Lesson):
 * All fs, path, exec, and constant dependencies are injectable via _deps parameter.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync, rmSync, renameSync } from 'fs';
import { join } from 'path';
import { execSync } from 'child_process';
import { log } from '../protocol/emit.mjs';
import { MARKETPLACES_DIR, KNOWN_MARKETPLACES_FILE, PLUGIN_MANIFEST_DIR, PLUGIN_MANIFEST_FILE } from './constants.mjs';

const defaultSyncDeps = {
  existsSync,
  mkdirSync,
  execSync,
  readFileSync,
  rmSync,
  renameSync,
  log,
  getKnownMarketplaces,
  join,
  MARKETPLACES_DIR,
};

const defaultListDeps = {
  existsSync,
  readFileSync,
  readdirSync,
  join,
  MARKETPLACES_DIR,
  PLUGIN_MANIFEST_DIR,
  PLUGIN_MANIFEST_FILE,
};

const defaultIndexDeps = {
  readdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  join,
  PLUGIN_MANIFEST_DIR,
  PLUGIN_MANIFEST_FILE,
};

/**
 * Read known marketplaces registry (shipped with app).
 */
export function getKnownMarketplaces() {
  try {
    return JSON.parse(readFileSync(KNOWN_MARKETPLACES_FILE, 'utf-8'));
  } catch {
    return { version: 1, marketplaces: {} };
  }
}

/**
 * Sync a marketplace repo (clone if new, pull if exists).
 * After sync, builds a manifest index for fast browsing.
 * Returns { path, commitSha, isNew }.
 */
export function syncMarketplace(name, _deps = defaultSyncDeps) {
  const known = (_deps.getKnownMarketplaces || getKnownMarketplaces)();
  const marketplace = known.marketplaces[name];
  if (!marketplace) throw new Error(`Unknown marketplace: ${name}`);

  const _join = _deps.join || join;
  const marketplacesDir = _deps.MARKETPLACES_DIR || MARKETPLACES_DIR;
  const localPath = _join(marketplacesDir, name);
  _deps.mkdirSync(marketplacesDir, { recursive: true });

  const cloneInto = (targetPath) =>
    _deps.execSync(
      `git clone --depth 1 "https://github.com/${marketplace.repo}.git" "${targetPath}"`,
      { stdio: 'pipe', timeout: 120000 }
    );

  let isNew = false;
  if (!_deps.existsSync(_join(localPath, '.git'))) {
    (_deps.log || log)(`[marketplace] Cloning ${marketplace.repo} -> ${localPath}`);
    cloneInto(localPath);
    isNew = true;
  } else {
    (_deps.log || log)(`[marketplace] Pulling updates for ${name}`);
    // Remove manifest index before pull to avoid untracked file conflicts
    const indexFile = _join(localPath, '.manifest-index.json');
    try { if (_deps.existsSync(indexFile)) unlinkSync(indexFile); } catch { /* ignore */ }
    try {
      _deps.execSync('git pull --ff-only', { cwd: localPath, stdio: 'pipe', timeout: 30000 });
    } catch (pullErr) {
      // Self-heal: a force-pushed/reset remote breaks ff-only forever — re-clone
      // once. Clone into a temp sibling and swap on success so a mere network
      // failure never destroys the existing clone (serve-stale stays possible).
      (_deps.log || log)(
        `[marketplace] Pull failed for ${name} (${pullErr?.message || pullErr}) — re-cloning`
      );
      const tmpPath = `${localPath}.reclone`;
      (_deps.rmSync || rmSync)(tmpPath, { recursive: true, force: true });
      try {
        cloneInto(tmpPath);
      } catch (cloneErr) {
        (_deps.rmSync || rmSync)(tmpPath, { recursive: true, force: true });
        throw cloneErr;
      }
      (_deps.rmSync || rmSync)(localPath, { recursive: true, force: true });
      (_deps.renameSync || renameSync)(tmpPath, localPath);
      isNew = true;
    }
  }

  let commitSha;
  try {
    commitSha = _deps.execSync('git rev-parse HEAD', { cwd: localPath, encoding: 'utf-8' }).trim();
  } catch { /* ignore */ }

  // Build manifest index after sync for fast browsing
  try {
    buildManifestIndex(localPath);
  } catch (e) {
    (_deps.log || log)(`[marketplace] Index build failed (falling back to dir scan): ${e?.message || e}`);
  }

  return { path: localPath, commitSha, isNew };
}

/**
 * Sync a marketplace only when its manifest index is stale (or missing).
 * Reads `.manifest-index.json`'s `generatedAt` (written on every successful
 * sync) — when it is younger than maxAgeMs, git is skipped entirely so a
 * Browse listing never blocks the sidecar loop on a network round-trip.
 * Returns syncMarketplace's result, or { path, skipped: true } on a fresh skip.
 */
export function syncMarketplaceIfStale(name, maxAgeMs = 15 * 60_000, _deps = defaultSyncDeps) {
  const _join = _deps.join || join;
  const marketplacesDir = _deps.MARKETPLACES_DIR || MARKETPLACES_DIR;
  const localPath = _join(marketplacesDir, name);
  const indexFile = _join(localPath, '.manifest-index.json');

  try {
    if (_deps.existsSync(indexFile)) {
      const index = JSON.parse((_deps.readFileSync || readFileSync)(indexFile, 'utf-8'));
      const age = Date.now() - Date.parse(index.generatedAt);
      if (Number.isFinite(age) && age < maxAgeMs) {
        return { path: localPath, skipped: true };
      }
    }
  } catch {
    /* unreadable index — fall through to a full sync */
  }

  return syncMarketplace(name, _deps);
}

/**
 * Count directory entries matching a predicate. Cheap readdir used to enrich
 * manifest-index entries; missing dirs and read errors count as 0.
 */
function countDirEntries(dir, { existsSync: _existsSync, readdirSync: _readdirSync }, predicate) {
  try {
    if (!_existsSync(dir)) return 0;
    return _readdirSync(dir, { withFileTypes: true }).filter(predicate).length;
  } catch {
    return 0;
  }
}

/**
 * Build a .manifest-index.json at the marketplace root.
 * Scans all top-level subdirectories for plugin manifests and writes a
 * compact index for fast listing without per-directory reads.
 *
 * @param {string} marketplacePath - Absolute path to the marketplace clone
 * @param {object} [_deps] - Injected dependencies for testing
 */
export function buildManifestIndex(marketplacePath, _deps = defaultIndexDeps) {
  const {
    readdirSync: _readdirSync,
    readFileSync: _readFileSync,
    writeFileSync: _writeFileSync,
    existsSync: _existsSync,
    join: _join,
    PLUGIN_MANIFEST_DIR: manifestDir,
    PLUGIN_MANIFEST_FILE: manifestFile,
  } = _deps;

  const entries = _readdirSync(marketplacePath, { withFileTypes: true });
  const plugins = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === '.git' || entry.name === '.github') continue;

    const pluginDir = _join(marketplacePath, entry.name);
    let manifest = null;

    // Try .claude-plugin/plugin.json, then plugin.json at root
    const standardPath = _join(pluginDir, manifestDir, manifestFile);
    const rootPath = _join(pluginDir, 'plugin.json');

    try {
      if (_existsSync(standardPath)) {
        manifest = JSON.parse(_readFileSync(standardPath, 'utf-8'));
      } else if (_existsSync(rootPath)) {
        manifest = JSON.parse(_readFileSync(rootPath, 'utf-8'));
      }
    } catch {
      /* invalid manifest — skip */
    }

    if (manifest) {
      plugins.push({
        name: manifest.name || entry.name,
        dirName: entry.name,
        description: manifest.description || '',
        version: manifest.version || '0.0.0',
        author: manifest.author,
        keywords: Array.isArray(manifest.keywords) ? manifest.keywords : [],
        agentCount: countDirEntries(
          _join(pluginDir, 'agents'), _deps, (e) => e.isFile() && e.name.endsWith('.md')
        ),
        skillCount: countDirEntries(
          _join(pluginDir, 'skills'), _deps, (e) => e.isDirectory()
        ),
        commandCount: countDirEntries(
          _join(pluginDir, 'commands'), _deps, (e) => e.isFile() && e.name.endsWith('.md')
        ),
      });
    }
  }

  const index = {
    generatedAt: new Date().toISOString(),
    plugins,
  };

  _writeFileSync(
    _join(marketplacePath, '.manifest-index.json'),
    JSON.stringify(index, null, 2),
    'utf-8'
  );
}

/**
 * List all plugin directories in a marketplace repo.
 * Reads from .manifest-index.json if available (fast path),
 * falls back to scanning subdirectories (slow path for large repos).
 *
 * @param {string} marketplaceName - Name of the marketplace
 * @param {object} [_deps] - Injected dependencies for testing
 * @returns {Array<{ name: string, dirName: string, manifest?: object, marketplacePath?: string }>}
 */
export function listMarketplacePlugins(marketplaceName, _deps = defaultListDeps) {
  const {
    existsSync: _existsSync,
    readFileSync: _readFileSync,
    readdirSync: _readdirSync,
    join: _join,
    MARKETPLACES_DIR: marketplacesDir,
    PLUGIN_MANIFEST_DIR: manifestDir,
    PLUGIN_MANIFEST_FILE: manifestFile,
  } = _deps;

  const localPath = _join(marketplacesDir, marketplaceName);
  if (!_existsSync(localPath)) return [];

  // Fast path: read from manifest index
  const indexPath = _join(localPath, '.manifest-index.json');
  if (_existsSync(indexPath)) {
    try {
      const index = JSON.parse(_readFileSync(indexPath, 'utf-8'));
      return (index.plugins || []).map(p => ({
        name: p.name,
        dirName: p.dirName,
        author: p.author,
        keywords: Array.isArray(p.keywords) ? p.keywords : [],
        agentCount: p.agentCount ?? 0,
        skillCount: p.skillCount ?? 0,
        commandCount: p.commandCount ?? 0,
        manifest: {
          name: p.name,
          description: p.description,
          version: p.version,
          author: p.author,
          keywords: p.keywords,
        },
        marketplacePath: _join(localPath, p.dirName),
      }));
    } catch {
      /* corrupted index — fall through to slow path */
    }
  }

  // Slow path: scan directories
  return _readdirSync(localPath, { withFileTypes: true })
    .filter(d => d.isDirectory() && d.name !== '.git' && d.name !== '.github')
    .map(d => {
      const pluginDir = _join(localPath, d.name);
      let manifest = null;

      // Try .claude-plugin/plugin.json, then plugin.json
      const standardPath = _join(pluginDir, manifestDir, manifestFile);
      const rootPath = _join(pluginDir, 'plugin.json');

      try {
        if (_existsSync(standardPath)) {
          manifest = JSON.parse(_readFileSync(standardPath, 'utf-8'));
        } else if (_existsSync(rootPath)) {
          manifest = JSON.parse(_readFileSync(rootPath, 'utf-8'));
        }
      } catch { /* invalid manifest */ }

      return {
        name: manifest?.name || d.name,
        dirName: d.name,
        author: manifest?.author,
        keywords: Array.isArray(manifest?.keywords) ? manifest.keywords : [],
        agentCount: countDirEntries(
          _join(pluginDir, 'agents'), _deps, (e) => e.isFile() && e.name.endsWith('.md')
        ),
        skillCount: countDirEntries(
          _join(pluginDir, 'skills'), _deps, (e) => e.isDirectory()
        ),
        commandCount: countDirEntries(
          _join(pluginDir, 'commands'), _deps, (e) => e.isFile() && e.name.endsWith('.md')
        ),
        manifest,
        marketplacePath: pluginDir,
      };
    })
    .filter(p => p.manifest !== null); // Only include plugins with valid manifests
}
