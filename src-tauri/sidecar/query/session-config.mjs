/**
 * Session Config Directory Management
 * Extracted from handler.mjs (TD-008: handler decomposition)
 *
 * Manages per-session config directories with symlinks to shared resources.
 * Used by the Pi engine for:
 * - Agent discovery (agent-model.mjs reads agents from session dir)
 * - Subagent detection (handler.mjs scans agents dir for UI display names)
 * - Skill manifest filtering (disabled skills are excluded)
 * - User/plugin skill and agent merging (priority-based symlinks)
 * - Settings hook merging (built-in + user hooks)
 * - Agent memory persistence (symlinked to vault)
 *
 * IMPL-4: Claude SDK no longer consumes this directory. The infrastructure
 * is retained because Pi's agent model resolution and handler.mjs agent
 * scanning still read from the session config dir.
 */

import { dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { homedir } from 'os';
import {
  existsSync as fsExistsSync,
  readFileSync as fsReadFileSync,
  writeFileSync,
  openSync,
  closeSync,
  fchmodSync,
  fstatSync,
  mkdirSync,
  symlinkSync,
  lstatSync,
  unlinkSync,
  renameSync,
  copyFileSync,
  readdirSync,
  statSync,
  rmSync,
  utimesSync,
  realpathSync,
} from 'fs';

import { getOrionHome, replaceVaultPaths, userSkillsDirFor } from '../lib/paths.mjs';
import { log } from '../protocol/emit.mjs';

const RUNTIME_CONFIG_ROOT_NAME = 'session-config';
const RUNTIME_CONFIG_CACHE_MAX_ENTRIES = 256;
const UNSAFE_RUNTIME_CONFIG_PATH = 'ORION_UNSAFE_RUNTIME_CONFIG_PATH';
const RUNTIME_SETTINGS_TEMP_PREFIX = '.settings.json.orion-';
let runtimeSettingsTempSequence = 0;

function unsafeRuntimeConfigPath(reason) {
  const error = new Error(`[runtime-config] Unsafe runtime config path: ${reason}`);
  error.code = UNSAFE_RUNTIME_CONFIG_PATH;
  return error;
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function isCanonicalPathWithin(candidate, root, { allowEqual = false } = {}) {
  const rel = relative(root, candidate);
  if (rel === '') return allowEqual;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function assertPlainDirectory(path, label) {
  const identity = lstatOrNull(path);
  if (!identity || identity.isSymbolicLink() || !identity.isDirectory()) {
    throw unsafeRuntimeConfigPath(`${label} must be a real directory`);
  }
  return identity;
}

function canonicalPlainDirectory(path, label) {
  assertPlainDirectory(path, label);
  try {
    return realpathSync(path);
  } catch {
    throw unsafeRuntimeConfigPath(`${label} cannot be canonicalized`);
  }
}

function ensurePlainChildDirectory(path, label, canonicalParent) {
  let created = false;
  if (!lstatOrNull(path)) {
    try {
      // The parent was already validated. Avoid recursive mkdir here because it
      // can silently traverse a newly planted symlink or Windows junction.
      mkdirSync(path);
      created = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }

  const canonical = canonicalPlainDirectory(path, label);
  if (!isCanonicalPathWithin(canonical, canonicalParent)) {
    throw unsafeRuntimeConfigPath(`${label} escapes its owned parent`);
  }
  return { canonical, created };
}

function prepareRuntimeConfigDir(appDataDir, conversationId) {
  if (typeof appDataDir !== 'string' || !isAbsolute(appDataDir)) {
    throw unsafeRuntimeConfigPath('app data directory must be an absolute path');
  }

  const resolvedAppDataDir = resolve(appDataDir);
  const appDataParent = dirname(resolvedAppDataDir);
  const canonicalParent = canonicalPlainDirectory(appDataParent, 'app data parent');
  const appData = ensurePlainChildDirectory(
    resolvedAppDataDir,
    'app data directory',
    canonicalParent,
  );

  const runtimeRoot = join(resolvedAppDataDir, RUNTIME_CONFIG_ROOT_NAME);
  const root = ensurePlainChildDirectory(runtimeRoot, 'runtime config root', appData.canonical);
  const sessionDir = join(runtimeRoot, conversationId);
  const session = ensurePlainChildDirectory(
    sessionDir,
    'runtime conversation root',
    root.canonical,
  );

  return {
    runtimeRoot,
    canonicalRuntimeRoot: root.canonical,
    sessionDir,
    canonicalSessionDir: session.canonical,
    sessionCreated: session.created,
  };
}

function assertOwnedRecursiveRemoval(path, boundary) {
  assertOwnedMutationPath(path, boundary);
  const lexicalPath = resolve(path);
  const lexicalRoot = resolve(boundary.path);
  const currentCanonicalRoot = canonicalPlainDirectory(
    lexicalRoot,
    'recursive removal root',
  );
  if (currentCanonicalRoot !== boundary.canonicalPath) {
    throw unsafeRuntimeConfigPath('recursive removal root identity changed');
  }

  const identity = assertPlainDirectory(lexicalPath, 'recursive removal target');
  let canonicalPath;
  try {
    canonicalPath = realpathSync(lexicalPath);
  } catch {
    throw unsafeRuntimeConfigPath('recursive removal target cannot be canonicalized');
  }
  if (!isCanonicalPathWithin(canonicalPath, currentCanonicalRoot)) {
    throw unsafeRuntimeConfigPath('recursive removal target resolves outside its runtime root');
  }

  // Re-check the target identity immediately before rmSync to narrow the
  // lstat/realpath race. Junctions report as symbolic links and fail above.
  const current = assertPlainDirectory(lexicalPath, 'recursive removal target');
  if (current.dev !== identity.dev || current.ino !== identity.ino) {
    throw unsafeRuntimeConfigPath('recursive removal target identity changed');
  }
}

function assertOwnedMutationPath(path, boundary) {
  const lexicalPath = resolve(path);
  const lexicalRoot = resolve(boundary.path);
  if (!isCanonicalPathWithin(lexicalPath, lexicalRoot)) {
    throw unsafeRuntimeConfigPath('mutation target escapes its runtime root');
  }

  const currentCanonicalRoot = canonicalPlainDirectory(
    lexicalRoot,
    'mutation root',
  );
  if (currentCanonicalRoot !== boundary.canonicalPath) {
    throw unsafeRuntimeConfigPath('mutation root identity changed');
  }

  const canonicalParent = canonicalPlainDirectory(
    dirname(lexicalPath),
    'mutation target parent',
  );
  if (!isCanonicalPathWithin(canonicalParent, currentCanonicalRoot, { allowEqual: true })) {
    throw unsafeRuntimeConfigPath('mutation target parent resolves outside its runtime root');
  }
}

function ensureOwnedMutableChildDirectory(path, label, boundary) {
  assertOwnedMutationPath(path, boundary);
  const identity = lstatOrNull(path);
  if (identity?.isSymbolicLink()) {
    // This removes only the direct entry inside the already-owned parent. On
    // Windows, directory junctions also report as symbolic links here.
    unlinkSync(path);
  } else if (identity && !identity.isDirectory()) {
    throw unsafeRuntimeConfigPath(`${label} must be a real directory`);
  }

  if (!lstatOrNull(path)) {
    try {
      mkdirSync(path);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
  }

  const canonical = canonicalPlainDirectory(path, label);
  if (!isCanonicalPathWithin(canonical, boundary.canonicalPath)) {
    throw unsafeRuntimeConfigPath(`${label} escapes its runtime root`);
  }
  return { path: resolve(path), canonicalPath: canonical };
}

function rethrowUnsafeRuntimeConfigPath(error) {
  if (error?.code === UNSAFE_RUNTIME_CONFIG_PATH) throw error;
}

function hasSameFileIdentity(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function assertAttemptOwnedSettingsTemp(tempPath, tempIdentity, boundary) {
  assertOwnedMutationPath(tempPath, boundary);
  const current = lstatOrNull(tempPath);
  if (
    !current
    || current.isSymbolicLink()
    || !current.isFile()
    || !hasSameFileIdentity(current, tempIdentity)
  ) {
    throw unsafeRuntimeConfigPath('merged settings temp identity changed');
  }
}

function cleanupAttemptOwnedSettingsTemp(tempPath, tempIdentity, boundary) {
  if (!tempPath || !tempIdentity) return;
  try {
    assertOwnedMutationPath(tempPath, boundary);
    const current = lstatOrNull(tempPath);
    if (
      current
      && !current.isSymbolicLink()
      && current.isFile()
      && hasSameFileIdentity(current, tempIdentity)
    ) {
      unlinkSync(tempPath);
    }
  } catch {
    // Never remove a path that can no longer be proven to belong to this attempt.
  }
}

function createRuntimeSettingsTemp(targetPath, contents, boundary) {
  const parentDir = dirname(targetPath);
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const tempPath = join(
      parentDir,
      `${RUNTIME_SETTINGS_TEMP_PREFIX}${process.pid}-${Date.now()}-${runtimeSettingsTempSequence++}.tmp`,
    );
    assertOwnedMutationPath(tempPath, boundary);

    let descriptor;
    try {
      descriptor = openSync(tempPath, 'wx', 0o600);
    } catch (error) {
      if (error?.code === 'EEXIST') continue;
      throw error;
    }

    let tempIdentity;
    let writeError;
    try {
      tempIdentity = fstatSync(descriptor);
      if (!tempIdentity.isFile()) {
        throw unsafeRuntimeConfigPath('merged settings temp must be a regular file');
      }
      if (process.platform !== 'win32') fchmodSync(descriptor, 0o600);
      writeFileSync(descriptor, contents, 'utf-8');
    } catch (error) {
      writeError = error;
    }

    try {
      closeSync(descriptor);
    } catch (error) {
      writeError ||= error;
    }

    if (writeError) {
      cleanupAttemptOwnedSettingsTemp(tempPath, tempIdentity, boundary);
      throw writeError;
    }

    assertAttemptOwnedSettingsTemp(tempPath, tempIdentity, boundary);
    return { tempPath, tempIdentity };
  }

  throw new Error('[runtime-config] Unable to reserve a merged settings temp file');
}

function supportsReplaceFallback(error) {
  return error?.code === 'EEXIST' || error?.code === 'EPERM' || error?.code === 'EACCES';
}

function replaceRuntimeSettingsAtomically(targetPath, contents, boundary) {
  assertOwnedMutationPath(targetPath, boundary);
  const { tempPath, tempIdentity } = createRuntimeSettingsTemp(
    targetPath,
    contents,
    boundary,
  );

  try {
    assertAttemptOwnedSettingsTemp(tempPath, tempIdentity, boundary);
    try {
      renameSync(tempPath, targetPath);
      return;
    } catch (error) {
      if (!supportsReplaceFallback(error)) throw error;

      // Some platforms cannot rename over an existing file. Remove only the
      // direct destination entry, never its contents, then retry the rename.
      assertOwnedMutationPath(targetPath, boundary);
      assertAttemptOwnedSettingsTemp(tempPath, tempIdentity, boundary);
      const targetIdentity = lstatOrNull(targetPath);
      if (!targetIdentity) {
        renameSync(tempPath, targetPath);
        return;
      }
      if (!targetIdentity.isSymbolicLink() && !targetIdentity.isFile()) throw error;

      const currentTarget = lstatOrNull(targetPath);
      if (
        !currentTarget
        || currentTarget.isSymbolicLink() !== targetIdentity.isSymbolicLink()
        || !hasSameFileIdentity(currentTarget, targetIdentity)
      ) {
        throw unsafeRuntimeConfigPath('merged settings target identity changed');
      }

      unlinkSync(targetPath);
      assertAttemptOwnedSettingsTemp(tempPath, tempIdentity, boundary);
      renameSync(tempPath, targetPath);
    }
  } finally {
    cleanupAttemptOwnedSettingsTemp(tempPath, tempIdentity, boundary);
  }
}

/**
 * Remove a symlink or directory at the given path.
 * After vault path rewriting, skill symlinks become real directories.
 * unlinkSync fails with EPERM on directories — use rmSync instead.
 */
function safeRemoveLink(linkPath, removalBoundary) {
  try {
    if (removalBoundary) assertOwnedMutationPath(linkPath, removalBoundary);
    const stat = lstatSync(linkPath);
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      if (removalBoundary) assertOwnedRecursiveRemoval(linkPath, removalBoundary);
      rmSync(linkPath, { recursive: true });
    } else {
      unlinkSync(linkPath);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

// ── Per-Session Config Dir ──────────────────────────────────────────────────
// In-memory cache of created session dirs — avoids redundant sync I/O on every query.
// Safe to lose on process restart (dirs persist on disk, will be re-verified on next query).
const _createdSessionDirs = new Set();
const _createdRuntimeConfigDirs = new Set();

function rememberRuntimeConfigDir(sessionDir) {
  _createdRuntimeConfigDirs.delete(sessionDir);
  _createdRuntimeConfigDirs.add(sessionDir);
  if (_createdRuntimeConfigDirs.size <= RUNTIME_CONFIG_CACHE_MAX_ENTRIES) return;
  const oldest = _createdRuntimeConfigDirs.values().next().value;
  if (oldest) _createdRuntimeConfigDirs.delete(oldest);
}

/** @internal Test-only: reset the session dir cache to prevent state leaking between tests. */
export function _resetSessionDirCache() {
  _createdSessionDirs.clear();
  _createdRuntimeConfigDirs.clear();
}

/**
 * Create the runtime-neutral interactive config directory used by Pi queries.
 * Legacy sdk-sessions remain owned by ensureSessionConfigDir and are neither
 * read nor rewritten here.
 */
export function ensureRuntimeConfigDir(appDataDir, conversationId, orionDir, userSkillsDir) {
  // Keep invalid-ID fallback behavior aligned with the retained legacy helper.
  // No app-data path is touched for an invalid conversation ID.
  if (!conversationId || conversationId.length > 200 || !/^[a-zA-Z0-9_-]+$/.test(conversationId)) {
    return ensureConfigDir(
      appDataDir,
      conversationId,
      orionDir,
      userSkillsDir,
      RUNTIME_CONFIG_ROOT_NAME,
      _createdRuntimeConfigDirs,
    );
  }

  const prepared = prepareRuntimeConfigDir(appDataDir, conversationId);
  if (prepared.sessionCreated) {
    // A directory removed by GC or another owner must never remain a cache hit.
    _createdRuntimeConfigDirs.delete(prepared.sessionDir);
  }

  const result = ensureConfigDir(
    appDataDir,
    conversationId,
    orionDir,
    userSkillsDir,
    RUNTIME_CONFIG_ROOT_NAME,
    _createdRuntimeConfigDirs,
    {
      cacheKey: prepared.sessionDir,
      preparedRuntimeDir: true,
      removalBoundary: {
        path: prepared.sessionDir,
        canonicalPath: prepared.canonicalSessionDir,
      },
    },
  );
  rememberRuntimeConfigDir(prepared.sessionDir);
  try {
    const now = new Date();
    utimesSync(prepared.sessionDir, now, now);
  } catch {
    // Touching only supports GC freshness; setup remains valid if it fails.
  }
  return result;
}

/**
 * Create a per-session config directory with symlinks to shared resources.
 * Pi engine uses this for agent discovery (agent-model.mjs) and handler.mjs
 * scans the agents dir for subagent detection keywords.
 *
 * Layout:
 *   {appDataDir}/sdk-sessions/{conversationId}/
 *     skills/        -> symlink -> {orionDir}/prompts/skills/
 *     agents/        -> symlink -> {orionDir}/prompts/agents/
 *     commands/      -> symlink -> {orionDir}/prompts/commands/
 *     settings.json  -> symlink -> {orionDir}/prompts/settings.json
 *     (all other dirs created by SDK on demand)
 *
 * @param {string} appDataDir - ~/Library/Application Support/com.orionagent.app/
 * @param {string} conversationId - Unique conversation ID
 * @param {string} orionDir - Orion project root
 * @param {string} [userSkillsDir] - Optional path to user skills dir (default: {vault}/.orion/skills/)
 * @returns {string} Path to the per-session config directory
 */
export function ensureSessionConfigDir(appDataDir, conversationId, orionDir, userSkillsDir) {
  return ensureConfigDir(
    appDataDir,
    conversationId,
    orionDir,
    userSkillsDir,
    'sdk-sessions',
    _createdSessionDirs,
  );
}

function ensureConfigDir(
  appDataDir,
  conversationId,
  orionDir,
  userSkillsDir,
  rootName,
  createdDirs,
  runtimeSecurity,
) {
  // Validate conversationId to prevent path traversal and ENAMETOOLONG
  if (!conversationId || conversationId.length > 200 || !/^[a-zA-Z0-9_-]+$/.test(conversationId)) {
    log(`[SESSION-DIR] WARN: Invalid conversationId format (${String(conversationId).slice(0, 40)}), falling back to prompts/`);
    return join(orionDir, 'prompts');
  }

  const sessionDir = join(appDataDir, rootName, conversationId);
  const cacheKey = runtimeSecurity?.cacheKey || conversationId;

  if (runtimeSecurity && rootName !== RUNTIME_CONFIG_ROOT_NAME) {
    throw unsafeRuntimeConfigPath('runtime root name is not owned by this module');
  }

  // Fast path: skip filesystem ops if we've already set up this session dir in this process
  if (createdDirs.has(cacheKey)) {
    return sessionDir;
  }

  const promptsDir = join(orionDir, 'prompts');
  const isWindows = process.platform === 'win32';

  // Create session directory
  if (!runtimeSecurity?.preparedRuntimeDir) {
    mkdirSync(sessionDir, { recursive: true });
  }

  // Phase 2: Read skill manifest to determine disabled skills
  // Manifest lives in appDataDir (writable) — written by toggle_skill Tauri command.
  const manifestPath = join(appDataDir, 'skill-manifest.json');
  let disabledSkills = new Set();
  try {
    if (fsExistsSync(manifestPath)) {
      const manifest = JSON.parse(fsReadFileSync(manifestPath, 'utf-8'));
      for (const [name, entry] of Object.entries(manifest.skills || {})) {
        if (entry.enabled === false) disabledSkills.add(name);
      }
    }
  } catch (err) {
    // TIGER-5: Malformed manifest should not break session setup
    log(`[skills] WARN: Failed to read skill manifest: ${err.message}`);
  }

  // Phase 3: Detect user skills from {vault}/.orion/skills/ (or injected path for
  // testing). Canonical subpath via the shared helper so Claude + Pi never drift.
  const effectiveUserSkillsDir = userSkillsDir || userSkillsDirFor(getOrionHome());
  let hasUserSkills = false;
  try {
    if (fsExistsSync(effectiveUserSkillsDir)) {
      hasUserSkills = readdirSync(effectiveUserSkillsDir, { withFileTypes: true })
        .some(d => !d.isSymbolicLink() && d.isDirectory() && fsExistsSync(join(effectiveUserSkillsDir, d.name, 'SKILL.md')));
    }
  } catch (err) {
    log(`[user-skills] WARN: Failed to scan user skills dir: ${err.message}`);
  }

  // Vault mode detection: when vault is active, we need per-skill symlinks so we can
  // rewrite SKILL.md files containing ~/Orion/ paths to use the vault root instead.
  const orionHome = getOrionHome();
  const isVaultMode = orionHome !== join(homedir(), 'Orion');

  // Read installed plugin paths from registry (G0 fix: uses correct paths from registry,
  // not broken top-level filesystem scan that missed cache/ subdirs for marketplace/bundled).
  // Skills/agents must be symlinked into CLAUDE_CONFIG_DIR/skills/ for proper SDK streaming.
  // The `plugins` option is still passed to the SDK for MCP servers and hooks.
  let pluginPaths = [];
  try {
    const registryPath = join(orionHome, '.orion', 'plugins', 'installed_plugins.json');
    if (fsExistsSync(registryPath)) {
      const registry = JSON.parse(fsReadFileSync(registryPath, 'utf-8'));
      pluginPaths = (registry.plugins || [])
        .filter(p => p.enabled !== false && p.installPath && fsExistsSync(p.installPath))
        .map(p => ({ name: p.name, path: p.installPath }));
    }
  } catch { /* registry unreadable — no plugin skills */ }
  const hasPluginSkills = pluginPaths.length > 0;

  // Symlink skills/ (SDK discovers skills from CLAUDE_CONFIG_DIR/skills/)
  if (disabledSkills.size === 0 && !hasUserSkills && !hasPluginSkills && !isVaultMode) {
    // Fast path: single symlink to entire skills directory (no filtering, no user/plugin skills, no vault rewriting)
    ensureLink(join(promptsDir, 'skills'), join(sessionDir, 'skills'), {
      isDir: true,
      isWindows,
      boundary: runtimeSecurity?.removalBoundary,
    });
  } else {
    // Slow path: per-skill symlinks (filtering disabled skills and/or merging user skills)
    const skillsSessionDir = join(sessionDir, 'skills');
    const skillsWriteBoundary = runtimeSecurity
      ? ensureOwnedMutableChildDirectory(
        skillsSessionDir,
        'runtime skills directory',
        runtimeSecurity.removalBoundary,
      )
      : null;
    if (!runtimeSecurity) mkdirSync(skillsSessionDir, { recursive: true });

    // 1. Link built-in skills (skip disabled)
    const allSkillDirs = readdirSync(join(promptsDir, 'skills'), { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name);
    for (const skillDir of allSkillDirs) {
      if (disabledSkills.has(skillDir)) continue;
      try {
        ensureLink(
          join(promptsDir, 'skills', skillDir),
          join(skillsSessionDir, skillDir),
          { isDir: true, isWindows, boundary: skillsWriteBoundary },
        );
      } catch (err) {
        rethrowUnsafeRuntimeConfigPath(err);
        // TIGER-5: per-skill try/catch — one bad link doesn't break all
        log(`[skills] WARN: Failed to link "${skillDir}": ${err.message}`);
      }
    }

    // 2. Link plugin skills (between built-in and user priority)
    // Uses registry paths — not broken top-level scan that missed cache/ subdirs (G0 fix).
    // Skills must be in CLAUDE_CONFIG_DIR/skills/ for proper SDK streaming.
    for (const plugin of pluginPaths) {
      const pluginSkillsDir = join(plugin.path, 'skills');
      if (!fsExistsSync(pluginSkillsDir)) continue;
      try {
        const pluginSkillDirs = readdirSync(pluginSkillsDir, { withFileTypes: true })
          .filter(d => {
            // SECURITY: Reject symlinks in plugin dirs — .orion/plugins/ is user-writable
            if (d.isSymbolicLink()) {
              log(`[plugin-skills] WARN: Skipping symlink "${d.name}" in plugin skills dir`);
              return false;
            }
            return d.isDirectory() && fsExistsSync(join(pluginSkillsDir, d.name, 'SKILL.md'));
          })
          .map(d => d.name);
        for (const skillDir of pluginSkillDirs) {
          if (disabledSkills.has(skillDir)) continue;
          const linkPath = join(skillsSessionDir, skillDir);
          try {
            safeRemoveLink(linkPath, skillsWriteBoundary);
            ensureLink(join(pluginSkillsDir, skillDir), linkPath, {
              isDir: true,
              isWindows,
              boundary: skillsWriteBoundary,
            });
          } catch (err) {
            rethrowUnsafeRuntimeConfigPath(err);
            log(`[plugin-skills] WARN: Failed to link "${plugin.name}/${skillDir}": ${err.message}`);
          }
        }
      } catch (err) {
        rethrowUnsafeRuntimeConfigPath(err);
        log(`[plugin-skills] WARN: Failed to scan "${plugin.name}" skills: ${err.message}`);
      }
    }

    // 3. Link user skills — user overrides built-in and plugin
    if (hasUserSkills) {
      try {
        const userSkillDirs = readdirSync(effectiveUserSkillsDir, { withFileTypes: true })
          .filter(d => {
            // SECURITY: Reject symlinks to prevent arbitrary directory inclusion (TIGER-F)
            if (d.isSymbolicLink()) {
              log(`[user-skills] WARN: Skipping symlink "${d.name}" in user skills dir`);
              return false;
            }
            return d.isDirectory() && fsExistsSync(join(effectiveUserSkillsDir, d.name, 'SKILL.md'));
          })
          .map(d => d.name);
        for (const skillDir of userSkillDirs) {
          const linkPath = join(skillsSessionDir, skillDir);
          try {
            // User overrides built-in: remove existing link if present
            safeRemoveLink(linkPath, skillsWriteBoundary);
            ensureLink(join(effectiveUserSkillsDir, skillDir), linkPath, {
              isDir: true,
              isWindows,
              boundary: skillsWriteBoundary,
            });
          } catch (err) {
            rethrowUnsafeRuntimeConfigPath(err);
            log(`[user-skills] WARN: Failed to link "${skillDir}": ${err.message}`);
          }
        }
      } catch (err) {
        rethrowUnsafeRuntimeConfigPath(err);
        log(`[user-skills] WARN: Failed to process user skills: ${err.message}`);
      }
    }

    // Vault path rewriting for skills: the SDK reads SKILL.md directly from
    // the config dir, so we can't intercept. Instead, for vault-mode sessions,
    // replace per-skill symlinks with real dirs containing rewritten SKILL.md.
    if (isVaultMode) {
      for (const entry of readdirSync(skillsSessionDir, { withFileTypes: true })) {
        if (!entry.isSymbolicLink()) continue; // Already a real dir (user skill override) — skip
        const skillDirLink = join(skillsSessionDir, entry.name);
        const skillMdPath = join(skillDirLink, 'SKILL.md');
        try {
          if (skillsWriteBoundary) {
            assertOwnedMutationPath(skillDirLink, skillsWriteBoundary);
          }
          const content = fsReadFileSync(skillMdPath, 'utf-8');
          if (!content.includes('~/Orion/')) continue; // No paths to rewrite

          // Replace symlink with real dir containing rewritten SKILL.md
          if (skillsWriteBoundary) {
            ensureOwnedMutableChildDirectory(
              skillDirLink,
              'runtime rewritten skill directory',
              skillsWriteBoundary,
            );
          } else {
            unlinkSync(skillDirLink);
            mkdirSync(skillDirLink, { recursive: true });
          }
          writeFileSync(
            join(skillDirLink, 'SKILL.md'),
            replaceVaultPaths(content),
            'utf-8'
          );
          log(`[vault] Rewrote skill ${entry.name}/SKILL.md`);
        } catch (error) {
          rethrowUnsafeRuntimeConfigPath(error);
          // Skill dir might not have SKILL.md or might not be readable — skip
        }
      }
    }
  }

  // === COMMANDS SYMLINK ===
  // SDK discovers slash commands from CLAUDE_CONFIG_DIR/commands/.
  const commandsSource = join(promptsDir, 'commands');
  if (fsExistsSync(commandsSource)) {
    ensureLink(commandsSource, join(sessionDir, 'commands'), { isDir: true, isWindows });
  }

  // === AGENT DISCOVERY (4-source with priority, G0 fix: registry paths) ===
  // Always per-file linking (skill-internal agents require individual links).
  // Priority: User > Plugin > Skill-internal > Built-in (last writer wins).
  const agentsSessionDir = join(sessionDir, 'agents');
  const agentsWriteBoundary = runtimeSecurity
    ? ensureOwnedMutableChildDirectory(
      agentsSessionDir,
      'runtime agents directory',
      runtimeSecurity.removalBoundary,
    )
    : null;
  if (!runtimeSecurity) mkdirSync(agentsSessionDir, { recursive: true });

  // Source 1: Built-in agents (lowest priority)
  const builtInAgentsDir = join(promptsDir, 'agents');
  if (fsExistsSync(builtInAgentsDir)) {
    linkAgentFiles(builtInAgentsDir, agentsSessionDir, isWindows, {
      writeBoundary: agentsWriteBoundary,
    });
  }

  // Source 2: Skill-internal agents (from ALL skills — built-in + user + plugin)
  // Scan the session skills dir (already has all sources merged via symlinks)
  const mergedSkillsDir = join(sessionDir, 'skills');
  if (fsExistsSync(mergedSkillsDir)) {
    try {
      for (const skillEntry of readdirSync(mergedSkillsDir, { withFileTypes: true })) {
        if (!skillEntry.isDirectory() && !skillEntry.isSymbolicLink()) continue;
        const skillAgentsDir = join(mergedSkillsDir, skillEntry.name, 'agents');
        if (fsExistsSync(skillAgentsDir)) {
          linkAgentFiles(skillAgentsDir, agentsSessionDir, isWindows, {
            writeBoundary: agentsWriteBoundary,
          });
        }
      }
    } catch (err) {
      rethrowUnsafeRuntimeConfigPath(err);
      log(`[skill-agents] WARN: Failed to scan skill-internal agents: ${err.message}`);
    }
  }

  // Source 3: Plugin agents (overrides skill-internal and built-in)
  // Uses registry paths — not broken top-level scan (G0 fix).
  // Agents must be in CLAUDE_CONFIG_DIR/agents/ for proper SDK streaming.
  for (const plugin of pluginPaths) {
    const pluginAgentsDir = join(plugin.path, 'agents');
    if (fsExistsSync(pluginAgentsDir)) {
      linkAgentFiles(pluginAgentsDir, agentsSessionDir, isWindows, {
        isUserSource: true,
        writeBoundary: agentsWriteBoundary,
      });
    }
  }

  // Source 4: User agents (highest priority — overrides everything).
  //
  // WFS-agent-folder-unification IMPL-009 (D3): vault user agents now live at
  // the CANONICAL <vault>/agents/ path (folder-per-slug), not the legacy
  // <vault>/.orion/agents/ flat-`.md` path. The Claude SDK consumes folder
  // agents via `options.agents` (programmatic map built by IMPL-004's
  // buildClaudeAgentsMap) and the Pi path reads them via the IMPL-001/002
  // loader. linkAgentFiles below remains in place so any legacy flat-`.md`
  // user agents that still happen to exist in the canonical dir keep working,
  // but folder-style agents are intentionally ignored here (handled upstream).
  //
  // Back-compat fallback: if the canonical dir is empty/missing AND the legacy
  // dir still has files, log a warning. Do NOT symlink the legacy files —
  // runtime-migration.mjs will move them on next boot. Symlinking them here
  // would create a half-migration where Claude/Pi see them via the modern
  // loaders post-migration AND via the legacy session-dir path.
  const userAgentsDir = join(orionHome, 'agents');
  if (fsExistsSync(userAgentsDir)) {
    linkAgentFiles(userAgentsDir, agentsSessionDir, isWindows, {
      isUserSource: true,
      writeBoundary: agentsWriteBoundary,
    });
  } else {
    const legacyUserAgentsDir = join(orionHome, '.orion', 'agents');
    if (fsExistsSync(legacyUserAgentsDir)) {
      try {
        const legacyMd = readdirSync(legacyUserAgentsDir, { withFileTypes: true })
          .filter(e => e.isFile() && e.name.endsWith('.md') && !e.name.startsWith('.'));
        if (legacyMd.length > 0) {
          log(`[agents] WARN: legacy user agents detected at ${legacyUserAgentsDir} (${legacyMd.length} files) — runtime-migration will move them to ${userAgentsDir} on next boot`);
        }
      } catch { /* legacy dir unreadable — non-fatal */ }
    }
  }

  // Vault path rewriting (applied to all symlinked agents)
  if (isVaultMode) {
    rewriteVaultPaths(agentsSessionDir, 'agent', agentsWriteBoundary);
  }

  // === SETTINGS.JSON MERGE (built-in + user hooks) ===
  const builtInSettings = join(promptsDir, 'settings.json');
  const userSettings = join(orionHome, '.orion', 'settings.json');
  const mergedSettingsPath = join(sessionDir, 'settings.json');

  const hasUserSettings = fsExistsSync(userSettings);

  if (!hasUserSettings) {
    // Fast path: just link built-in (current behavior)
    if (isWindows) {
      if (!fsExistsSync(mergedSettingsPath) && fsExistsSync(builtInSettings)) {
        copyFileSync(builtInSettings, mergedSettingsPath);
      }
    } else {
      if (fsExistsSync(builtInSettings)) {
        ensureLink(builtInSettings, mergedSettingsPath, { isDir: false, isWindows });
      }
    }
  } else {
    // Slow path: merge built-in + user hooks
    try {
      const builtIn = fsExistsSync(builtInSettings)
        ? JSON.parse(fsReadFileSync(builtInSettings, 'utf-8'))
        : {};
      const user = JSON.parse(fsReadFileSync(userSettings, 'utf-8'));
      const merged = mergeSettings(builtIn, user);

      if (runtimeSecurity) {
        replaceRuntimeSettingsAtomically(
          mergedSettingsPath,
          JSON.stringify(merged, null, 2),
          runtimeSecurity.removalBoundary,
        );
      } else {
        // Preserve the legacy sdk-sessions behavior byte-for-byte.
        try { const s = lstatSync(mergedSettingsPath); if (s.isSymbolicLink()) unlinkSync(mergedSettingsPath); } catch {}
        writeFileSync(mergedSettingsPath, JSON.stringify(merged, null, 2), 'utf-8');
      }
      log(`[settings] Merged built-in + user hooks`);
    } catch (err) {
      if (runtimeSecurity) rethrowUnsafeRuntimeConfigPath(err);
      log(`[settings] WARN: Failed to merge settings, falling back to built-in: ${err.message}`);
      // Fallback: link built-in only
      if (fsExistsSync(builtInSettings)) {
        ensureLink(builtInSettings, mergedSettingsPath, {
          isDir: false,
          isWindows,
          boundary: runtimeSecurity?.removalBoundary,
        });
      }
    }
  }

  // === AGENT MEMORY SYMLINK (vault-persistent) ===
  // SDK resolves agent memory from CLAUDE_CONFIG_DIR/agent-memory/{agent}/.
  // Our CLAUDE_CONFIG_DIR is per-session, so we symlink to vault for persistence.
  try {
    const vaultAgentMemoryDir = join(orionHome, '.orion', 'agent-memory');
    const sessionAgentMemoryDir = join(sessionDir, 'agent-memory');

    if (fsExistsSync(vaultAgentMemoryDir) && !fsExistsSync(sessionAgentMemoryDir)) {
      ensureLink(vaultAgentMemoryDir, sessionAgentMemoryDir, { isDir: true, isWindows });
    }
  } catch (err) {
    log(`[agent-memory] WARN: Failed to link agent-memory: ${err.message}`);
  }

  // Symlink plugins/ to shared location so SDK marketplace clone is shared across sessions.
  // Without this, SDK clones claude-plugins-official (6.5 MB) into each session dir.
  const sharedPluginsDir = join(appDataDir, 'shared-plugins');
  mkdirSync(sharedPluginsDir, { recursive: true });
  ensureLink(sharedPluginsDir, join(sessionDir, 'plugins'), { isDir: true, isWindows });

  // Touch the session dir's mtime so the 30-day cleanup sees a recent timestamp.
  // Directory mtime only updates when direct children are added/removed — SDK writes
  // to subdirs (debug/, todos/) don't update it. ensureLink() returns immediately for
  // healthy symlinks (no mtime change). Without this touch, active sessions would be GC'd.
  //
  // SKIP for cron sessions: cron_* sessions are disposable (no conversation history).
  // They get a separate, shorter GC pass (7 days) in cleanupOldSessionDirs().
  // Touching them here would keep them warm forever, defeating GC.
  const isCronSession = conversationId.startsWith('cron_');
  if (!isCronSession) {
    try { const now = new Date(); utimesSync(sessionDir, now, now); } catch { /* non-fatal */ }
  }

  createdDirs.add(cacheKey);
  return sessionDir;
}

/**
 * Create a symlink, handling broken symlinks and EEXIST races.
 * Uses lstatSync to detect dangling symlinks (existsSync follows symlinks
 * and returns false for broken ones, but symlinkSync then throws EEXIST).
 *
 * @param {string} target - Symlink target (must exist)
 * @param {string} linkPath - Path where the symlink should be created
 * @param {{ isDir: boolean, isWindows: boolean, boundary?: { path: string, canonicalPath: string } }} opts
 */
export function ensureLink(target, linkPath, { isDir, isWindows, boundary }) {
  if (boundary) assertOwnedMutationPath(linkPath, boundary);
  try {
    const stat = lstatSync(linkPath);
    if (stat.isSymbolicLink()) {
      // Symlink exists — check if target is still valid
      if (fsExistsSync(linkPath)) {
        return; // Symlink is healthy
      }
      // Dangling symlink — remove and recreate (target may have moved, e.g., app update)
      unlinkSync(linkPath);
    } else {
      // Non-symlink exists at this path (e.g., a real directory/file) — leave it alone
      return;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    // ENOENT — link doesn't exist yet, create it below
  }

  // File symlinks on Windows require Developer Mode — copy instead.
  // Agent .md files are small (60-73 lines), so copy overhead is negligible.
  if (isWindows && !isDir) {
    copyFileSync(target, linkPath);
    return;
  }

  try {
    const type = isDir ? (isWindows ? 'junction' : undefined) : undefined;
    symlinkSync(target, linkPath, type);
  } catch (err) {
    // EEXIST race: another query with the same conversationId created it between our check and create
    if (err.code !== 'EEXIST') throw err;
  }
}

/**
 * Link agent .md files from sourceDir into targetDir.
 * Existing files are overridden (higher-priority source wins).
 * User sources reject symlinks for security (TIGER-F).
 */
function linkAgentFiles(sourceDir, targetDir, isWindows, opts = {}) {
  try {
    const entries = readdirSync(sourceDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() || !entry.name.toLowerCase().endsWith('.md')) continue;
      if (opts.isUserSource && entry.isSymbolicLink()) {
        log(`[agents] WARN: Skipping symlink "${entry.name}" in user agents dir`);
        continue;
      }
      const linkPath = join(targetDir, entry.name);
      try {
        if (opts.writeBoundary) assertOwnedMutationPath(linkPath, opts.writeBoundary);
        // Higher priority: remove existing link
        if (fsExistsSync(linkPath)) unlinkSync(linkPath);
        ensureLink(join(sourceDir, entry.name), linkPath, {
          isDir: false,
          isWindows,
          boundary: opts.writeBoundary,
        });
      } catch (err) {
        rethrowUnsafeRuntimeConfigPath(err);
        log(`[agents] WARN: Failed to link "${entry.name}": ${err.message}`);
      }
    }
  } catch (err) {
    rethrowUnsafeRuntimeConfigPath(err);
    log(`[agents] WARN: Failed to scan ${sourceDir}: ${err.message}`);
  }
}

/**
 * Rewrite ~/Orion/ paths in all symlinked files within a session dir.
 * For agents: replaces symlink with real file.
 * For skills: replaces symlink with real dir containing SKILL.md.
 */
function rewriteVaultPaths(sessionSubDir, entityType, writeBoundary) {
  try {
    for (const entry of readdirSync(sessionSubDir, { withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const filePath = join(sessionSubDir, entry.name);
      try {
        if (writeBoundary) assertOwnedMutationPath(filePath, writeBoundary);
        if (entityType === 'agent') {
          const content = fsReadFileSync(filePath, 'utf-8');
          if (!content.includes('~/Orion/')) continue;
          unlinkSync(filePath);
          writeFileSync(filePath, replaceVaultPaths(content), 'utf-8');
        } else {
          const skillMdPath = join(filePath, 'SKILL.md');
          const content = fsReadFileSync(skillMdPath, 'utf-8');
          if (!content.includes('~/Orion/')) continue;
          unlinkSync(filePath);
          mkdirSync(filePath, { recursive: true });
          writeFileSync(join(filePath, 'SKILL.md'), replaceVaultPaths(content), 'utf-8');
        }
        log(`[vault] Rewrote ${entityType} ${entry.name}`);
      } catch (error) {
        rethrowUnsafeRuntimeConfigPath(error);
        // Skip unreadable non-security entries.
      }
    }
  } catch (error) {
    rethrowUnsafeRuntimeConfigPath(error);
    // Non-security scan failures are non-fatal.
  }
}

/**
 * Merge two settings.json structures (built-in + user).
 * Hook arrays are concatenated (built-in first, then user).
 * SECURITY: Only `type: "prompt"` hooks are allowed from user settings.
 * `type: "command"` hooks can execute arbitrary shell commands and are
 * restricted to built-in settings only.
 */
export function mergeSettings(builtIn, user) {
  const merged = { ...builtIn };

  // Merge hooks: concatenate arrays per event key
  if (user.hooks) {
    merged.hooks = merged.hooks || {};
    for (const [event, userHookEntries] of Object.entries(user.hooks)) {
      if (!Array.isArray(userHookEntries)) continue;

      // SECURITY: Filter out command hooks from user settings.
      // Command hooks execute shell commands with access to the full process env
      // (API keys, tokens). Only "prompt" hooks (LLM evaluation) are safe from
      // untrusted sources.
      const safeEntries = userHookEntries.filter(entry => {
        if (!entry || typeof entry !== 'object') return false;
        const hooks = entry.hooks;
        if (!Array.isArray(hooks)) return false;
        const hasUnsafeHook = hooks.some(h =>
          h && typeof h === 'object' && h.type === 'command',
        );
        if (hasUnsafeHook) {
          log(`[settings] WARN: Blocked "type: command" hook in user settings for event "${event}". Only "type: prompt" hooks are allowed from user settings.`);
          return false;
        }
        return true;
      });

      if (safeEntries.length > 0) {
        const existing = merged.hooks[event] || [];
        merged.hooks[event] = [...existing, ...safeEntries];
      }
    }
  }

  // SECURITY: No open-ended key override from user settings.
  // Only explicitly allowlisted non-hook keys can be overridden.
  // This prevents user settings from injecting unknown SDK keys.
  // Currently no non-hook keys are allowlisted — expand as needed.
  // const ALLOWED_USER_KEYS = new Set([]);

  return merged;
}

/**
 * Clean up stale runtime-neutral interactive config directories.
 *
 * This lifecycle is intentionally separate from cleanupOldSessionDirs(): the
 * latter owns legacy sdk-sessions bytes and must not scan, rewrite, or delete
 * the neutral session-config root.
 *
 * @param {string} appDataDir
 * @param {number} maxAgeDays - Max age for runtime config dirs (default: 30)
 */
export function cleanupOldRuntimeConfigDirs(appDataDir, maxAgeDays = 30) {
  if (!appDataDir) return;

  let runtimeRoot;
  try {
    if (typeof appDataDir !== 'string' || !isAbsolute(appDataDir)) {
      throw unsafeRuntimeConfigPath('app data directory must be an absolute path');
    }

    const resolvedAppDataDir = resolve(appDataDir);
    const appDataParent = dirname(resolvedAppDataDir);
    const parentIdentity = lstatOrNull(appDataParent);
    const appDataIdentity = lstatOrNull(resolvedAppDataDir);
    runtimeRoot = join(resolvedAppDataDir, RUNTIME_CONFIG_ROOT_NAME);

    if (!appDataIdentity) {
      for (const cachedPath of _createdRuntimeConfigDirs) {
        if (isCanonicalPathWithin(resolve(cachedPath), runtimeRoot)) {
          _createdRuntimeConfigDirs.delete(cachedPath);
        }
      }
      return;
    }
    if (!parentIdentity || parentIdentity.isSymbolicLink() || !parentIdentity.isDirectory()) {
      throw unsafeRuntimeConfigPath('app data parent must be a real directory');
    }

    const canonicalParent = canonicalPlainDirectory(appDataParent, 'app data parent');
    const canonicalAppData = canonicalPlainDirectory(
      resolvedAppDataDir,
      'app data directory',
    );
    if (!isCanonicalPathWithin(canonicalAppData, canonicalParent)) {
      throw unsafeRuntimeConfigPath('app data directory escapes its owned parent');
    }

    const rootIdentity = lstatOrNull(runtimeRoot);
    if (!rootIdentity) {
      for (const cachedPath of _createdRuntimeConfigDirs) {
        if (isCanonicalPathWithin(resolve(cachedPath), runtimeRoot)) {
          _createdRuntimeConfigDirs.delete(cachedPath);
        }
      }
      return;
    }
    if (rootIdentity.isSymbolicLink() || !rootIdentity.isDirectory()) {
      throw unsafeRuntimeConfigPath('runtime config root must be a real directory');
    }

    const canonicalRuntimeRoot = canonicalPlainDirectory(
      runtimeRoot,
      'runtime config root',
    );
    if (!isCanonicalPathWithin(canonicalRuntimeRoot, canonicalAppData)) {
      throw unsafeRuntimeConfigPath('runtime config root escapes app data');
    }

    const cutoff = Date.now() - (maxAgeDays * 24 * 60 * 60 * 1000);
    let removed = 0;
    for (const entry of readdirSync(runtimeRoot)) {
      const dirPath = join(runtimeRoot, entry);
      try {
        const identity = lstatSync(dirPath);
        // Never follow a link or Windows junction while performing GC.
        if (identity.isSymbolicLink() || !identity.isDirectory()) continue;
        if (identity.mtimeMs >= cutoff) continue;

        assertOwnedRecursiveRemoval(dirPath, {
          path: runtimeRoot,
          canonicalPath: canonicalRuntimeRoot,
        });
        rmSync(dirPath, { recursive: true, force: true });
        _createdRuntimeConfigDirs.delete(resolve(dirPath));
        removed++;
      } catch {
        // Skip an individual unsafe/racy/unreadable entry; startup must survive.
      }
    }
    if (removed > 0) {
      log(`[runtime-config-cleanup] Removed ${removed} config dirs older than ${maxAgeDays}d`);
    }
  } catch (error) {
    log(`[runtime-config-cleanup] Non-fatal: ${error?.message || error}`);
  }
}

/**
 * Clean up old session directories with tiered age limits.
 *
 * Cron sessions (cron_*) are disposable — no conversation history worth keeping
 * — and still age out at cronMaxAgeDays.
 *
 * Interactive sessions (conv_*) are NO LONGER age-deleted. Spec 9 Task 16:
 * this tier's safety rested on `ensureSessionConfigDir()` touching each dir's
 * mtime on use, but Spec 9 removed that call's last production caller
 * (build-query-context.mjs, commit 9460d3416) when interactive queries moved
 * to Pi. With nothing refreshing the mtime, EVERY legacy dir crosses the
 * 30-day cutoff and this function — which runs as a module-load side effect on
 * every sidecar start — would silently delete it.
 *
 * That is exactly the evidence Spec 9 promises to keep: migration 0061 left
 * `sdk_session_id` intact for "downgrade/forensic safety", and
 * sessions/legacy-session-bridge.mjs records the Claude JSONL under
 * sdk-sessions/ as "probe/forensic input only ... NEVER deleted". Bulk
 * reclamation is cleanupDeadWeight()'s job, not an age cutoff that can no
 * longer tell "unused" from "used".
 *
 * @param {string} appDataDir
 * @param {number} maxAgeDays - RETAINED for signature compatibility; interactive
 *   dirs are no longer age-deleted (see above).
 * @param {number} cronMaxAgeDays - Max age for cron sessions (default: 7)
 */
export function cleanupOldSessionDirs(appDataDir, maxAgeDays = 30, cronMaxAgeDays = 7) {
  if (!appDataDir) return;
  const sessionsRoot = join(appDataDir, 'sdk-sessions');
  try {
    if (!fsExistsSync(sessionsRoot)) return;
    const cronCutoff = Date.now() - (cronMaxAgeDays * 24 * 60 * 60 * 1000);
    const entries = readdirSync(sessionsRoot);
    let removedCron = 0;
    for (const entry of entries) {
      const dirPath = join(sessionsRoot, entry);
      try {
        const stat = statSync(dirPath);
        if (!stat.isDirectory()) continue;
        const isCron = entry.startsWith('cron_');
        // Interactive dirs are retained unconditionally — see the docblock.
        // Their mtime is no longer a usage signal, so an age cutoff would
        // delete live forensic evidence, not stale scratch.
        if (!isCron) continue;
        if (stat.mtimeMs < cronCutoff) {
          rmSync(dirPath, { recursive: true, force: true });
          removedCron++;
        }
      } catch { /* skip individual failures */ }
    }
    if (removedCron > 0) log(`[session-cleanup] Removed ${removedCron} cron session dirs older than ${cronMaxAgeDays}d`);
  } catch (err) {
    log(`[session-cleanup] Non-fatal: ${err?.message || err}`);
  }
}

/**
 * One-time cleanup of historical dead weight from app data directory.
 * Safe to run on every startup — each cleanup is gated by a marker file.
 *
 * @param {string} appDataDir - App data directory
 */
export function cleanupDeadWeight(appDataDir) {
  if (!appDataDir) return;
  const markerPath = join(appDataDir, '.cleanup-v1-done');

  // Only run once per installation
  try {
    if (fsExistsSync(markerPath)) return;
  } catch { return; }

  log('[cleanup] Running one-time dead weight cleanup (v1)...');
  let freedMB = 0;

  // 1. Remove uv-cache/environments-v2/script-* (dead Python venvs from deleted code-executor)
  const uvEnvDir = join(appDataDir, 'uv-cache', 'environments-v2');
  try {
    if (fsExistsSync(uvEnvDir)) {
      const entries = readdirSync(uvEnvDir).filter(e => e.startsWith('script-'));
      for (const entry of entries) {
        try { rmSync(join(uvEnvDir, entry), { recursive: true, force: true }); } catch {}
      }
      if (entries.length > 0) {
        freedMB += entries.length * 57; // ~57 MB per venv (estimated)
        log(`[cleanup] Removed ${entries.length} dead Python venvs`);
      }
    }
  } catch (err) { log(`[cleanup] uv-cache: ${err?.message}`); }

  // 2. Remove orphaned per-profile fastembed dirs (BUG 1 historical waste)
  //    Correct location: {appDataDir}/fastembed/
  //    Orphaned: {appDataDir}/profiles/*/fastembed/
  const profilesDir = join(appDataDir, 'profiles');
  try {
    if (fsExistsSync(profilesDir)) {
      for (const uid of readdirSync(profilesDir)) {
        const orphanedFE = join(profilesDir, uid, 'fastembed');
        try {
          if (fsExistsSync(orphanedFE)) {
            rmSync(orphanedFE, { recursive: true, force: true });
            freedMB += 465;
            log(`[cleanup] Removed orphaned fastembed for profile ${uid.slice(0, 8)}...`);
          }
        } catch {}
      }
    }
  } catch (err) { log(`[cleanup] profiles: ${err?.message}`); }

  // 3. Remove legacy root-level orion.db (dead since vault migration)
  const legacyDb = join(appDataDir, 'orion.db');
  const legacyMarker = join(appDataDir, '.legacy_db_cleaned');
  try {
    if (fsExistsSync(legacyDb) && fsExistsSync(legacyMarker)) {
      rmSync(legacyDb, { force: true });
      freedMB += 31;
      log('[cleanup] Removed legacy root-level orion.db');
    }
  } catch (err) { log(`[cleanup] legacy db: ${err?.message}`); }

  // 4. Remove duplicate marketplace clones from session dirs (BUG 2 historical waste)
  const sessionsRoot = join(appDataDir, 'sdk-sessions');
  try {
    if (fsExistsSync(sessionsRoot)) {
      let removedClones = 0;
      for (const entry of readdirSync(sessionsRoot)) {
        const pluginsDir = join(sessionsRoot, entry, 'plugins');
        try {
          const stat = lstatSync(pluginsDir);
          // Only remove if it's a real directory (not a symlink — symlinks are the fix)
          if (stat.isDirectory() && !stat.isSymbolicLink()) {
            rmSync(pluginsDir, { recursive: true, force: true });
            removedClones++;
          }
        } catch {} // ENOENT = no plugins dir, fine
      }
      if (removedClones > 0) {
        freedMB += Math.round(removedClones * 6.5);
        log(`[cleanup] Removed ${removedClones} duplicate marketplace clones from session dirs`);
      }
    }
  } catch (err) { log(`[cleanup] session plugins: ${err?.message}`); }

  // Write marker so this doesn't run again
  try {
    writeFileSync(markerPath, JSON.stringify({
      cleanedAt: new Date().toISOString(),
      estimatedFreedMB: freedMB,
    }));
  } catch {}

  log(`[cleanup] Dead weight cleanup complete (~${freedMB} MB freed)`);
}

// Fire-and-forget cleanup of old session dirs on module load.
// cleanupOldSessionDirs stays synchronous (fast: only stat checks + rare deletes).
// cleanupDeadWeight is deferred via setImmediate (heavy: scans 468+ dirs, deletes up to 961 MB).
const _appDataDir = process.env.ORION_APP_DATA_DIR;
if (_appDataDir) {
  try { cleanupOldSessionDirs(_appDataDir); } catch { /* non-fatal */ }
  try { cleanupOldRuntimeConfigDirs(_appDataDir); } catch { /* non-fatal */ }
  setImmediate(() => {
    try { cleanupDeadWeight(_appDataDir); } catch { /* non-fatal */ }
  });
}
