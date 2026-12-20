/**
 * Plugin Registry Management (Phase 2)
 *
 * CRUD operations for the installed plugins registry at
 * ~/Orion/.orion/plugins/installed_plugins.json
 *
 * Also includes integrity verification (SHA256 manifest generation/checking).
 *
 * Uses DI pattern for testability (ESM Mocking Lesson):
 * All fs, path, crypto, exec, and constant dependencies are injectable via _deps parameter.
 *
 * Sync functions (readRegistry, writeRegistry, listPlugins, setPluginEnabled,
 * generateIntegrityManifest) use _deps.ORION_PLUGINS_DIR and _deps.INSTALLED_PLUGINS_FILE
 * directly (synchronous constants).
 *
 * Async functions (installPlugin, uninstallPlugin, updatePlugin, installFromGithub,
 * verifyIntegrity) use _deps.importConstants() and _deps.importValidator() for
 * dynamic imports.
 */

import { existsSync, readFileSync, writeFileSync, mkdirSync, cpSync, rmSync, readdirSync, statSync } from 'fs';
import { join, dirname, basename, relative } from 'path';
import { tmpdir } from 'os';
import { createHash } from 'crypto';
import { execSync, execFileSync } from 'child_process';
import { ORION_PLUGINS_DIR, INSTALLED_PLUGINS_FILE, PLUGIN_CACHE_DIR } from './constants.mjs';

// =============================================================================
// Trust boundary (P0) — install-time code execution requires explicit consent,
// and GitHub clone inputs are argv-passed + validated (never shell-interpolated).
// =============================================================================

/**
 * Default install-consent decision: DENY (fail closed).
 *
 * AI-WITH-YOU trust seam. A plugin's `postInstall.command` AND the auto-detected
 * npm/pip build are arbitrary code executed as a side-effect of install. Until a
 * caller wires a real consent handler (the marketplace UI surfaces the exact
 * command + cwd for explicit user opt-in), the gate FAILS CLOSED: the plugin's
 * files are installed but no install-time command runs. Override per-call via
 * `options.requestInstallConsent` (an async fn returning `{approved, reason}`).
 *
 * @param {{ pluginName: string, kind: string, command: string, cwd: string }} _req
 * @returns {Promise<{ approved: boolean, reason: string }>}
 */
export async function denyInstallConsent(_req) {
  return { approved: false, reason: 'no-consent-handler' };
}

/** GitHub `owner/repo` — two segments of safe chars, each starting alphanumeric. */
const GITHUB_REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
/** A git ref (branch/tag/sha) — shell-safe charset, never starting with `-`. */
const GIT_REF_RE = /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/;

/** True if `repo` is a well-formed, injection-safe `owner/repo` slug. */
export function isValidGithubRepo(repo) {
  return typeof repo === 'string' && repo.length <= 200 && GITHUB_REPO_RE.test(repo);
}

/** True if `ref` is an injection-safe git ref (no shell metacharacters, no leading dash). */
export function isValidGitRef(ref) {
  return typeof ref === 'string' && ref.length > 0 && ref.length <= 200 && GIT_REF_RE.test(ref);
}

/** A full 40-hex git commit SHA (what `git rev-parse HEAD` returns). */
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;

/** True if `sha` is a full 40-hex git commit SHA (the install pin, P4). */
export function isValidCommitSha(sha) {
  return typeof sha === 'string' && COMMIT_SHA_RE.test(sha);
}

// ── Plain-git network helpers ────────────────────────────────────────────────
// Clone/resolve go through plain `git` over https (NOT the GitHub CLI): end-user
// machines are not guaranteed to have `gh` installed, and public repos need no
// auth. Private repos fail (no credentials) — same failure class `gh` had
// without auth, surfaced as a clear "not found or private" error.

/** Actionable error when the git binary itself is missing (never a raw ENOENT). */
const GIT_MISSING_MESSAGE =
  'git is required to install plugins from GitHub — install git and try again';

/** https clone/fetch URL for a validated `owner/repo` slug (public, unauthenticated). */
function githubUrl(repo) {
  return `https://github.com/${repo}.git`;
}

/** Env for network git calls: never let git prompt for credentials (would hang the sidecar). */
function gitNoPromptEnv() {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0' };
}

/**
 * Parse `git ls-remote <url> <ref>` output (`<sha>\t<refname>` lines) to the
 * matched commit SHA. Prefers the branch (`refs/heads/<ref>`) over a same-named
 * tag; falls back to the first listed ref. Returns undefined when nothing matched.
 */
function parseLsRemoteSha(output, ref) {
  const lines = String(output || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const pick =
    lines.find((line) => line.endsWith(`refs/heads/${ref}`)) ||
    lines.find((line) => line.endsWith(`refs/tags/${ref}`)) ||
    lines[0];
  return pick ? pick.split(/\s+/)[0] : undefined;
}

/**
 * Map a failed `git clone` to an actionable install error:
 * - missing git binary (ENOENT) ⇒ GIT_MISSING_MESSAGE (never a raw ENOENT);
 * - not-found/auth stderr ⇒ "repository not found or private" (unauthenticated
 *   https carries no credentials);
 * - missing ref ⇒ names the bad ref;
 * - anything else ⇒ first stderr line for diagnosis.
 */
function toGitCloneError(err, repo, ref) {
  if (err?.code === 'ENOENT') return new Error(GIT_MISSING_MESSAGE);
  const stderr = String(err?.stderr || '');
  if (/repository not found|could not read Username|authentication failed|access denied/i.test(stderr)) {
    return new Error(
      `Could not clone ${repo}@${ref} — repository not found or private (only public GitHub repos are supported)`,
    );
  }
  if (/couldn't find remote ref|remote branch .* not found/i.test(stderr)) {
    return new Error(`Could not clone ${repo}@${ref} — ref "${ref}" does not exist in the repository`);
  }
  const detail =
    stderr.split('\n').map((line) => line.trim()).find(Boolean) || err?.message || 'unknown git error';
  return new Error(`Failed to clone ${repo}@${ref}: ${detail}`);
}

// P4-e: local known-bad commit deny-list. SEEDED EMPTY — the mechanism is the
// point (there is no runtime revocation channel yet; a future worker-backed feed
// would populate this). A blocked pinned commit is refused at install, at update-
// advance, and at load. Tests/future code inject a set via `_deps.blockedCommits`.
const _blockedCommits = new Set();

/** True if `sha` is on the known-bad deny-list (P4-e). Case-insensitive. */
export function isBlockedCommit(sha, _deps = defaultDeps) {
  if (typeof sha !== 'string') return false;
  const set = _deps.blockedCommits || _blockedCommits;
  return set.has(sha.toLowerCase());
}

/**
 * Derive a plugin's trust tier (P4) from its source + install path.
 *
 * `true` (verified provenance):
 *   - `source.type === 'marketplace'` — the curated marketplace is the authenticity boundary.
 *   - first-party BUNDLED plugins — `installPath` under `PLUGIN_CACHE_DIR/orion-bundled/`
 *     (the path `seedBundledPlugins` writes). Bundled entries carry `source.type:'local'`,
 *     so this check MUST run before the local fall-through or first-party plugins are
 *     mislabeled unverified (premortem T1).
 * `false` (unverified): arbitrary github repos + user local-path installs.
 *
 * Pure + synchronous. `_deps.PLUGIN_CACHE_DIR`/`_deps.relative` are injectable for tests.
 * This is PROVENANCE honesty, not a security control — never gate on it as a boundary.
 *
 * @param {{ source?: { type?: string }, installPath?: string }} plugin
 * @param {object} [_deps=defaultDeps]
 * @returns {boolean}
 */
export function deriveVerified(plugin, _deps = defaultDeps) {
  if (plugin?.source?.type === 'marketplace') return true;
  const cacheDir = _deps.PLUGIN_CACHE_DIR;
  const _relative = _deps.relative || relative;
  if (cacheDir && typeof plugin?.installPath === 'string') {
    const rel = _relative(cacheDir, plugin.installPath);
    // First path segment === 'orion-bundled' ⇒ first-party bundled (and the path
    // does not escape the cache dir via '..').
    const first = rel.split(/[\\/]/)[0];
    if (first === 'orion-bundled') return true;
  }
  return false;
}

const defaultDeps = {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  cpSync,
  rmSync,
  readdirSync,
  join,
  dirname,
  basename,
  createHash,
  execSync,
  execFileSync,
  tmpdir,
  relative,
  statSync,
  // Trust seam: default-deny install-time code execution (override per-call).
  requestInstallConsent: denyInstallConsent,
  // P4-e: known-bad commit deny-list (seeded empty; injectable for tests/future feed).
  blockedCommits: _blockedCommits,
  // Sync constants (for sync functions)
  ORION_PLUGINS_DIR,
  INSTALLED_PLUGINS_FILE,
  PLUGIN_CACHE_DIR,
  // Logging
  log: console.log,
  // Async imports (for async functions)
  importConstants: () => import('./constants.mjs'),
  importValidator: () => import('./plugin-validator.mjs'),
  importMarketplaceSync: () => import('./marketplace-sync.mjs'),
  importPostInstall: () => import('./post-install.mjs'),
};

/**
 * Resolve a GitHub repo's ACTUAL default branch via
 * `git ls-remote --symref <url> HEAD` (unauthenticated; argv — no shell).
 * A repo whose default branch is `master` (or anything else) must not fail
 * just because we guessed `main`. Falls back to 'main' when the remote is
 * unreachable or the output is unparsable — the subsequent clone surfaces the
 * real failure. A missing git binary throws the actionable install error.
 *
 * @param {string} repo - Validated `owner/repo` slug
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {string} Branch name (e.g. 'main', 'master')
 */
export function resolveDefaultBranch(repo, _deps = defaultDeps) {
  try {
    const out = _deps.execFileSync('git', ['ls-remote', '--symref', githubUrl(repo), 'HEAD'], {
      encoding: 'utf-8',
      env: gitNoPromptEnv(),
      timeout: 30000,
    });
    // First --symref line: "ref: refs/heads/<branch>\tHEAD"
    const match = /^ref:\s+refs\/heads\/(\S+)\s+HEAD/m.exec(String(out || ''));
    if (match && isValidGitRef(match[1])) return match[1];
  } catch (err) {
    if (err?.code === 'ENOENT') throw new Error(GIT_MISSING_MESSAGE);
    /* unreachable remote / bad output — fall through to the fallback */
  }
  return 'main';
}

// =============================================================================
// Registry Read/Write
// =============================================================================

/**
 * Read the plugin registry from installed_plugins.json.
 * Returns { version: 1, plugins: [] } if file missing or corrupt.
 *
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {{ version: number, plugins: object[] }}
 */
export function readRegistry(_deps = defaultDeps) {
  const {
    existsSync: _existsSync,
    readFileSync: _readFileSync,
    INSTALLED_PLUGINS_FILE: registryFile,
  } = _deps;

  if (!_existsSync(registryFile)) {
    return { version: 1, plugins: [] };
  }

  try {
    const content = _readFileSync(registryFile, 'utf-8');
    return JSON.parse(content);
  } catch {
    return { version: 1, plugins: [] };
  }
}

/**
 * Write the plugin registry to installed_plugins.json.
 * Creates parent directories if needed.
 *
 * @param {{ version: number, plugins: object[] }} registry
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 */
export function writeRegistry(registry, _deps = defaultDeps) {
  const {
    writeFileSync: _writeFileSync,
    mkdirSync: _mkdirSync,
    dirname: _dirname,
    INSTALLED_PLUGINS_FILE: registryFile,
  } = _deps;

  _mkdirSync(_dirname(registryFile), { recursive: true });
  _writeFileSync(registryFile, JSON.stringify(registry, null, 2), 'utf-8');
}

// =============================================================================
// Install / Uninstall
// =============================================================================

/**
 * Install a plugin from a local directory path.
 * 1. Validate source directory
 * 2. Read manifest (or derive name from directory)
 * 3. Copy to ~/Orion/.orion/plugins/{name}/
 * 4. Add entry to installed_plugins.json
 * 5. Return installed plugin entry
 *
 * @param {string} sourcePath - Absolute path to the plugin source directory
 * @param {{ scope?: string }} [options={}] - Installation options
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {Promise<object>} The installed plugin registry entry
 */
export async function installPlugin(sourcePath, options = {}, _deps = defaultDeps) {
  const { scope = 'user' } = options;
  const {
    importValidator,
    importConstants,
    basename: _basename,
    mkdirSync: _mkdirSync,
    cpSync: _cpSync,
  } = _deps;
  // Consent handler: per-call override > injected dep > fail-closed default.
  const requestInstallConsent =
    options.requestInstallConsent || _deps.requestInstallConsent || denyInstallConsent;

  // Validate
  const { validatePlugin } = await importValidator();
  const validation = await validatePlugin(sourcePath, _deps);
  if (!validation.valid) {
    throw new Error(`Invalid plugin: ${validation.errors.join(', ')}`);
  }

  // Derive plugin name
  const name = validation.manifest?.name || _basename(sourcePath);

  // Resolve install path
  const { ORION_PLUGINS_DIR: pluginsDir } = await importConstants();
  const installPath = _deps.join(pluginsDir, name);

  // Copy plugin files
  _mkdirSync(installPath, { recursive: true });
  _cpSync(sourcePath, installPath, { recursive: true });

  // Run post-install if manifest specifies or auto-detected.
  // TRUST BOUNDARY (P0): this is arbitrary code executed as a side-effect of
  // install. It runs ONLY after explicit user consent — covering BOTH the
  // manifest `postInstall.command` AND the auto-detected npm/pip branch (a
  // bundled package.json alone triggers execution with no manifest entry).
  const log = _deps.log || console.log;
  const { detectPostInstall, runPostInstall } = await _deps.importPostInstall();
  const postInstallSpec = validation.manifest?.postInstall;
  const autoDetected = !postInstallSpec ? detectPostInstall(installPath, _deps) : null;
  const postInstallCmd = postInstallSpec?.command || autoDetected?.command;
  /** @type {{command: string, cwd: string, kind: string, reason: string} | undefined} */
  let postInstallSkipped;
  if (postInstallCmd) {
    let effectiveCwd = installPath;
    if (postInstallSpec?.cwd) {
      const resolved = join(installPath, postInstallSpec.cwd);
      // Path traversal guard: reject cwd that escapes plugin directory
      if (!resolved.startsWith(installPath)) {
        log(`[install] Post-install cwd rejected (path traversal): ${postInstallSpec.cwd}`);
      } else {
        effectiveCwd = resolved;
      }
    }
    const kind = postInstallSpec?.command ? 'manifest-postinstall' : 'auto-detected';
    let decision;
    try {
      decision = await requestInstallConsent({
        pluginName: name,
        kind,
        command: postInstallCmd,
        cwd: effectiveCwd,
        source: 'local',
      });
    } catch (err) {
      decision = { approved: false, reason: `consent-handler-error: ${err?.message || err}` };
    }
    if (decision?.approved) {
      const result = runPostInstall(effectiveCwd, postInstallCmd, { log });
      if (!result.success) {
        log(`[install] Post-install failed (non-fatal): ${result.error?.slice(0, 200)}`);
      }
    } else {
      // Fail closed: files are installed, but arbitrary code never runs without consent.
      const reason = decision?.reason || 'consent-denied';
      log(
        `[install] Post-install command requires consent and was NOT approved — skipped. ` +
          `kind=${kind} reason=${reason} command=${JSON.stringify(postInstallCmd)}`,
      );
      postInstallSkipped = { command: postInstallCmd, cwd: effectiveCwd, kind, reason };
    }
  }

  // Create registry entry
  const now = new Date().toISOString();
  const entry = {
    name,
    version: validation.manifest?.version || '0.0.0',
    installPath,
    source: { type: 'local', path: sourcePath },
    scope,
    enabled: true,
    installedAt: now,
    updatedAt: now,
  };
  // P4: trust tier. A user local install (installPath under ORION_PLUGINS_DIR) is
  // unverified; installFromGithub re-derives after patching source→github (also
  // unverified). deriveVerified is the single source of truth.
  entry.verified = deriveVerified(entry, _deps);
  // P4-d: capture the integrity baseline at the registry layer so EVERY install
  // path (local, github-via-installPlugin, update-reinstall) has a manifest for
  // verify-on-load — not only the sidecar handler path. (Marketplace writes its own.)
  entry.integrityManifest = generateIntegrityManifest(installPath, _deps);
  // Honesty/observability: record a skipped (un-consented) install command so the
  // UI can later surface it for explicit approval instead of silently dropping it.
  if (postInstallSkipped) {
    entry.postInstallSkipped = postInstallSkipped;
  }
  // P2: surface declared CLI dependencies on the entry. The Rust install path
  // reads these off the returned entry and installs each `source:'catalog'` dep
  // via `install_tool` (reusing OSV + --ignore-scripts + pin). Persisted for UI
  // display + update reconciliation; revocation ownership lives in the CLI registry.
  const cliDependencies = validation.manifest?.cliDependencies;
  if (Array.isArray(cliDependencies) && cliDependencies.length > 0) {
    entry.cliDependencies = cliDependencies;
  }

  // Add to registry (replace if exists)
  const registry = readRegistry(_deps);
  registry.plugins = registry.plugins.filter((p) => p.name !== name);
  registry.plugins.push(entry);
  writeRegistry(registry, _deps);

  return entry;
}

/**
 * Uninstall a plugin by name.
 * 1. Find plugin in registry
 * 2. Remove from registry
 * 3. Delete directory
 *
 * @param {string} name - Plugin name
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 */
export async function uninstallPlugin(name, _deps = defaultDeps) {
  const { rmSync: _rmSync } = _deps;

  const registry = readRegistry(_deps);
  const plugin = registry.plugins.find((p) => p.name === name);
  if (!plugin) {
    throw new Error(`Plugin "${name}" not found`);
  }

  // Delete directory FIRST (crash-safe ordering: if crash happens after delete
  // but before registry write, plugin is still in registry and can be cleaned
  // up on next startup)
  if (plugin.installPath) {
    _rmSync(plugin.installPath, { recursive: true, force: true });
  }

  // Remove from registry
  registry.plugins = registry.plugins.filter((p) => p.name !== name);
  writeRegistry(registry, _deps);
}

// =============================================================================
// Enable / Disable / List
// =============================================================================

/**
 * Enable or disable a plugin without removing it.
 *
 * @param {string} name - Plugin name
 * @param {boolean} enabled - New enabled state
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 */
export function setPluginEnabled(name, enabled, _deps = defaultDeps) {
  const registry = readRegistry(_deps);
  const plugin = registry.plugins.find((p) => p.name === name);
  if (!plugin) {
    throw new Error(`Plugin "${name}" not found`);
  }

  plugin.enabled = enabled;
  plugin.updatedAt = new Date().toISOString();
  writeRegistry(registry, _deps);
}

/**
 * List all installed plugins.
 *
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {object[]} Array of installed plugin entries
 */
export function listPlugins(_deps = defaultDeps) {
  const registry = readRegistry(_deps);
  // P4 back-compat: a pre-P4 entry has no `verified` field. DERIVE it (never
  // trust a missing value) so the trust tier is always present + correct.
  return registry.plugins.map((p) =>
    typeof p?.verified === 'boolean' ? p : { ...p, verified: deriveVerified(p, _deps) },
  );
}

// =============================================================================
// Update
// =============================================================================

/**
 * Update a plugin by re-installing from its original source.
 *
 * P4-b — an UNVERIFIED github source never silently advances to the branch HEAD.
 * `updatePlugin` resolves the branch's current HEAD SHA and compares it to the
 * pinned `gitCommitSha`:
 *   - same SHA → re-verify (no-op), returns `{ ...plugin, updateAvailable:false }`.
 *   - different + NO `confirmAdvance` → returns `{ ...plugin, updateAvailable:true,
 *     fromSha, toSha }` and installs NOTHING (the user owns the advance).
 *   - different + `confirmAdvance` → materializes the EXACT resolved `toSha`
 *     (resolve-once → checkout-exact, no re-resolve — closes the advance TOCTOU).
 * A resolution failure fails SAFE (no advance). The curated marketplace source
 * may advance (it is the trusted boundary); local reinstalls from path.
 *
 * @param {string} name - Plugin name
 * @param {{ confirmAdvance?: boolean }} [options={}] - confirmAdvance opts into a github HEAD advance
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {Promise<object>} Updated plugin entry (or an `updateAvailable` descriptor for github)
 */
export async function updatePlugin(name, options = {}, _deps = defaultDeps) {
  const { confirmAdvance = false } = options;
  const registry = readRegistry(_deps);
  const plugin = registry.plugins.find((p) => p.name === name);
  if (!plugin) {
    throw new Error(`Plugin "${name}" not found`);
  }

  const { source } = plugin;
  const log = _deps.log || console.log;

  if (source.type === 'local') {
    return installPlugin(source.path, { scope: plugin.scope }, _deps);
  }

  if (source.type === 'github') {
    const ref = source.ref || 'main';
    if (!isValidGithubRepo(source.repo) || !isValidGitRef(ref)) {
      throw new Error(`Invalid github source for "${name}" — repo/ref failed validation`);
    }
    // Resolve the ref's current remote SHA via `git ls-remote` (plain git,
    // unauthenticated — no `gh` dependency; argv — no shell).
    let toSha;
    try {
      const out = _deps.execFileSync('git', ['ls-remote', githubUrl(source.repo), ref], {
        encoding: 'utf-8',
        env: gitNoPromptEnv(),
        timeout: 30000,
      });
      toSha = parseLsRemoteSha(out, ref);
    } catch (err) {
      const why = err?.code === 'ENOENT' ? 'git is not installed' : err?.message || err;
      log(`[update] Could not resolve HEAD for ${source.repo}@${ref} (${why}) — no advance (fail-safe).`);
      return { ...plugin, updateAvailable: false };
    }
    if (!isValidCommitSha(toSha)) {
      return { ...plugin, updateAvailable: false };
    }
    const fromSha = plugin.gitCommitSha;
    if (toSha === fromSha) {
      return { ...plugin, updateAvailable: false };
    }
    // P4-e: never advance to a known-bad commit (do not even offer it).
    if (isBlockedCommit(toSha, _deps)) {
      log(`[update] Resolved HEAD ${toSha} for ${source.repo} is on the known-bad deny-list — no advance.`);
      return { ...plugin, updateAvailable: false, blocked: true };
    }
    if (!confirmAdvance) {
      // Do NOT install. Surface the pending advance; the user owns the decision.
      return { ...plugin, updateAvailable: true, fromSha, toSha };
    }
    // Confirmed: materialize the EXACT resolved SHA (never re-resolve the ref).
    return installFromGithub(source.repo, { ref, scope: plugin.scope, pinSha: toSha }, _deps);
  }

  if (source.type === 'marketplace') {
    // Curated marketplace = the trusted boundary; advancing is allowed. Re-sync,
    // reinstall, and record the (possibly advanced) marketplace SHA + manifest.
    const { syncMarketplace } = await _deps.importMarketplaceSync();
    syncMarketplace(source.marketplace);
    return installFromMarketplace(source.marketplace, source.dirName, _deps);
  }

  throw new Error(`Cannot update plugin from ${source.type} source (not yet supported)`);
}

// =============================================================================
// GitHub Install
// =============================================================================

/**
 * Install a plugin from a GitHub repository.
 * Uses plain `git` over https (mirrors `marketplace-sync.mjs`) — end-user
 * machines are not guaranteed to have the GitHub CLI installed.
 *
 * @param {string} repo - GitHub repository in owner/repo format
 * @param {{ ref?: string, scope?: string, pinSha?: string }} [options={}] - Install options.
 *   `ref`: branch/tag to install. Omitted ⇒ the repo's ACTUAL default branch is
 *   resolved via `git ls-remote --symref` (an explicit user-supplied ref always wins).
 *   `pinSha` (P4-b advance): materialize this EXACT commit (branch-then-checkout) instead of the
 *   branch HEAD — git cannot shallow-clone a bare commit via `--branch`, so we clone the branch
 *   then fetch+checkout the SHA and assert HEAD matches.
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {Promise<object>} Installed plugin entry
 */
export async function installFromGithub(repo, options = {}, _deps = defaultDeps) {
  const { ref: requestedRef, scope = 'user', pinSha } = options;
  const { execFileSync: _execFileSync, rmSync: _rmSync } = _deps;

  // TRUST BOUNDARY (P0): repo/ref arrive unvalidated from IPC. Validate to a
  // strict charset AND pass them as argv (never interpolated into a shell
  // string) so shell metacharacters can never inject a command (T-ghclone).
  if (!isValidGithubRepo(repo)) {
    throw new Error(`Invalid GitHub repo ${JSON.stringify(repo)} — expected "owner/repo"`);
  }
  if (requestedRef !== undefined && !isValidGitRef(requestedRef)) {
    throw new Error(`Invalid git ref ${JSON.stringify(requestedRef)} — contains disallowed characters`);
  }
  if (pinSha !== undefined && !isValidCommitSha(pinSha)) {
    throw new Error(`Invalid pin SHA ${JSON.stringify(pinSha)} — expected a 40-hex commit`);
  }

  // No explicit ref ⇒ resolve the repo's actual default branch (a `master`
  // default must not fail because we guessed `main`). Explicit ref wins.
  const ref = requestedRef !== undefined ? requestedRef : resolveDefaultBranch(repo, _deps);

  const tmpDir = _deps.join(_deps.tmpdir(), `orion-plugin-${Date.now()}`);

  try {
    // Shallow clone of the requested ref — argv form, NO shell (so even a
    // validation gap can never reach a shell interpreter).
    try {
      _execFileSync('git', ['clone', '--depth', '1', '--branch', ref, githubUrl(repo), tmpDir], {
        stdio: 'pipe',
        timeout: 120000,
        env: gitNoPromptEnv(),
      });
    } catch (err) {
      throw toGitCloneError(err, repo, ref);
    }

    // P4-b: when advancing to a specific pinned SHA, materialize it EXACTLY —
    // git can't `--branch <sha>` a bare commit, so fetch + checkout the SHA on
    // top of the branch clone. (T3.)
    if (pinSha !== undefined) {
      _execFileSync('git', ['-C', tmpDir, 'fetch', '--depth', '1', 'origin', pinSha], { stdio: 'pipe' });
      _execFileSync('git', ['-C', tmpDir, 'checkout', pinSha], { stdio: 'pipe' });
    }

    // P4 (T4): capture + validate the commit SHA pin BEFORE installPlugin writes
    // anything. A github plugin with no resolvable pin is non-verifiable — fail
    // CLOSED here so there is no half-installed, pin-less entry to roll back.
    let sha;
    try {
      sha = _execFileSync('git', ['-C', tmpDir, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim();
    } catch {
      /* fall through to the validity check */
    }
    if (!isValidCommitSha(sha)) {
      throw new Error(
        `Could not resolve a commit SHA for ${repo}@${ref} — refusing to install an unpinnable github plugin`,
      );
    }
    // Resolve-once → checkout-exact: the materialized HEAD must equal the pin.
    if (pinSha !== undefined && sha !== pinSha) {
      throw new Error(`Pin mismatch for ${repo}: checked out ${sha}, expected ${pinSha}`);
    }
    // P4-e: refuse a known-bad commit (fail closed).
    if (isBlockedCommit(sha, _deps)) {
      throw new Error(`Refusing to install ${repo}@${sha} — commit is on the known-bad deny-list`);
    }

    // Install from cloned directory (writes to registry internally)
    const entry = await installPlugin(tmpDir, { scope }, _deps);

    // Patch the entry with github provenance + the authoritative pin + trust tier.
    entry.source = { type: 'github', repo, ref };
    entry.gitCommitSha = sha;
    entry.verified = deriveVerified(entry, _deps); // github ⇒ false (unverified)

    // Patch the registry that installPlugin just wrote (re-read to avoid stale data).
    const registry = readRegistry(_deps);
    const plugin = registry.plugins.find((p) => p.name === entry.name);
    if (plugin) {
      plugin.source = { type: 'github', repo, ref };
      plugin.gitCommitSha = sha;
      plugin.verified = entry.verified;
      writeRegistry(registry, _deps);
    }

    return entry;
  } finally {
    // Clean up temp directory
    try {
      _rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

// =============================================================================
// Marketplace Install
// =============================================================================

/**
 * Install a plugin from a marketplace repo.
 * 1. Validate plugin in marketplace dir
 * 2. Copy to cache/{marketplace}/{plugin}/{version}/
 * 3. Write integrity manifest to .install-manifests/
 * 4. Add to registry with source.type = 'marketplace'
 *
 * @param {string} marketplaceName - Name of the marketplace (e.g., 'orion-official')
 * @param {string} pluginDirName - Directory name of the plugin within the marketplace
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {Promise<object>} The installed plugin registry entry
 */
export async function installFromMarketplace(marketplaceName, pluginDirName, _deps = defaultDeps) {
  const { importConstants, importValidator, mkdirSync: _mkdirSync, cpSync: _cpSync, writeFileSync: _writeFileSync } = _deps;
  const { MARKETPLACES_DIR, PLUGIN_CACHE_DIR, INSTALL_MANIFESTS_DIR } = await importConstants();

  // 1. Source path in marketplace repo (with path traversal guard)
  if (/[\/\\]|\.\./.test(pluginDirName)) {
    throw new Error(`Invalid plugin directory name: "${pluginDirName}"`);
  }
  const sourcePath = _deps.join(MARKETPLACES_DIR, marketplaceName, pluginDirName);
  if (!_deps.existsSync(sourcePath)) {
    throw new Error(`Plugin "${pluginDirName}" not found in marketplace "${marketplaceName}"`);
  }

  // 2. Validate
  const { validatePlugin } = await importValidator();
  const validation = await validatePlugin(sourcePath, _deps);
  if (!validation.valid) {
    throw new Error(`Invalid plugin: ${validation.errors.join(', ')}`);
  }

  const name = validation.manifest?.name || pluginDirName;
  const version = validation.manifest?.version || '0.0.0';

  // 3. Copy to versioned cache
  const installPath = _deps.join(PLUGIN_CACHE_DIR, marketplaceName, name, version);
  _mkdirSync(installPath, { recursive: true });
  _cpSync(sourcePath, installPath, { recursive: true });

  // 4. Generate and write integrity manifest
  const integrityManifest = generateIntegrityManifest(installPath, _deps);
  _mkdirSync(INSTALL_MANIFESTS_DIR, { recursive: true });
  const manifestFileName = `${name}@${marketplaceName}.json`;
  _writeFileSync(
    _deps.join(INSTALL_MANIFESTS_DIR, manifestFileName),
    JSON.stringify({ version, files: integrityManifest, generatedAt: new Date().toISOString() }, null, 2),
    'utf-8'
  );

  // 5. Get git commit SHA from marketplace repo
  let gitCommitSha;
  try {
    gitCommitSha = _deps.execSync(
      `git -C "${_deps.join(MARKETPLACES_DIR, marketplaceName)}" rev-parse HEAD`,
      { encoding: 'utf-8' }
    ).trim();
  } catch { /* ignore */ }

  // 6. Create registry entry
  const now = new Date().toISOString();
  const entry = {
    name,
    version,
    installPath,
    source: { type: 'marketplace', marketplace: marketplaceName, dirName: pluginDirName },
    scope: 'user',
    enabled: true,
    installedAt: now,
    updatedAt: now,
    gitCommitSha,
    integrityManifest,
    // P4: marketplace = the curated authenticity boundary ⇒ verified.
    verified: true,
  };
  // P2: surface declared CLI dependencies (see installPlugin). Rust installs the
  // `source:'catalog'` deps off the returned entry; revocation ownership lives
  // in the CLI registry.
  const cliDependencies = validation.manifest?.cliDependencies;
  if (Array.isArray(cliDependencies) && cliDependencies.length > 0) {
    entry.cliDependencies = cliDependencies;
  }

  // Add to registry (replace if exists)
  const registry = readRegistry(_deps);
  registry.plugins = registry.plugins.filter(p => p.name !== name);
  registry.plugins.push(entry);
  writeRegistry(registry, _deps);

  return entry;
}

// =============================================================================
// Integrity Verification
// =============================================================================

/**
 * Walk a directory recursively and collect all file relative paths.
 * Skips .git directories.
 *
 * @param {string} dir - Directory to walk
 * @param {string} prefix - Relative path prefix
 * @param {object} _deps - Injected dependencies
 * @returns {string[]} Array of relative file paths
 */
function walkDir(dir, prefix, _deps) {
  const { readdirSync: _readdirSync, join: _join } = _deps;
  const results = [];

  const entries = _readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name;

    if (entry.isDirectory()) {
      // Skip .git directory
      if (entry.name === '.git') continue;
      results.push(...walkDir(_join(dir, entry.name), relativePath, _deps));
    } else {
      results.push(relativePath);
    }
  }

  return results;
}

/**
 * Generate SHA256 integrity manifest for a plugin directory.
 * Returns { "relative/path": "sha256:hex..." }
 *
 * @param {string} pluginDir - Absolute path to the plugin directory
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {Record<string, string>} Integrity manifest mapping relative paths to sha256 hashes
 */
export function generateIntegrityManifest(pluginDir, _deps = defaultDeps) {
  const {
    readFileSync: _readFileSync,
    createHash: _createHash,
    join: _join,
  } = _deps;

  const manifest = {};
  const files = walkDir(pluginDir, '', _deps);

  for (const relativePath of files) {
    const absolutePath = _join(pluginDir, relativePath);
    const content = _readFileSync(absolutePath);
    const hash = _createHash('sha256').update(content).digest('hex');
    manifest[relativePath] = `sha256:${hash}`;
  }

  return manifest;
}

/**
 * Verify a plugin's integrity against stored manifest.
 * Returns { valid: boolean, modified: string[], missing: string[], added: string[] }
 *
 * @param {string} pluginName - Name of the plugin to verify
 * @param {object} [_deps=defaultDeps] - Injected dependencies for testing
 * @returns {Promise<{ valid: boolean, modified: string[], missing: string[], added: string[] }>}
 */
export async function verifyIntegrity(pluginName, _deps = defaultDeps) {
  const registry = readRegistry(_deps);
  const plugin = registry.plugins.find((p) => p.name === pluginName);
  if (!plugin) {
    throw new Error(`Plugin "${pluginName}" not found`);
  }

  const storedManifest = plugin.integrityManifest || {};
  const currentManifest = generateIntegrityManifest(plugin.installPath, _deps);

  const modified = [];
  const missing = [];
  const added = [];

  // Check stored files against current state
  for (const [path, hash] of Object.entries(storedManifest)) {
    if (!(path in currentManifest)) {
      missing.push(path);
    } else if (currentManifest[path] !== hash) {
      modified.push(path);
    }
  }

  // Check for new files not in stored manifest
  for (const path of Object.keys(currentManifest)) {
    if (!(path in storedManifest)) {
      added.push(path);
    }
  }

  const valid = modified.length === 0 && missing.length === 0 && added.length === 0;

  return { valid, modified, missing, added };
}

// =============================================================================
// Verify-on-load (P4-d) — don't load a tampered plugin's code.
// =============================================================================

/**
 * A LOAD-path tamper verdict (P4-d, T2): a plugin counts as tampered ONLY if a
 * file recorded in its manifest was modified or is now missing. `added` files are
 * NOT tamper — a plugin that writes logs/caches inside its own installPath adds
 * files legitimately, and disabling it for that would self-trip real plugins.
 *
 * @param {{ modified?: string[], missing?: string[] }} result
 * @returns {boolean}
 */
export function isTamperedResult(result) {
  return !!result && ((result.modified?.length ?? 0) > 0 || (result.missing?.length ?? 0) > 0);
}

// Per-process verify cache (P4-d, T5): `discoverPlugins` runs on the per-query hot
// path; re-hashing every plugin dir every query would blow the first-token budget.
// Keyed by installPath, invalidated automatically when the dir's mtime changes.
const _loadVerifyCache = new Map();

/** Clear the verify-on-load cache (tests + after a CRUD that re-materializes plugins). */
export function clearLoadVerifyCache() {
  _loadVerifyCache.clear();
}

/**
 * Verify an installed plugin for LOADING (P4-d). Cached per-process by
 * (installPath, mtime). Policy:
 *   - No stored manifest → trust (a legacy/bundled plugin without a baseline is
 *     NOT treated as tampered — T1). Tamper detection activates once a manifest
 *     exists (every P4 install writes one).
 *   - Manifest present → tampered iff a manifested file is modified/missing
 *     (`added` ignored — T2).
 * Pure read (never mutates the registry — avoids a silent enabled:false write).
 *
 * @param {{ name?: string, installPath?: string, integrityManifest?: Record<string,string> }} plugin
 * @param {object} [_deps=defaultDeps]
 * @returns {{ tampered: boolean, modified: string[], missing: string[] }}
 */
export function verifyPluginForLoad(plugin, _deps = defaultDeps) {
  const _existsSync = _deps.existsSync;
  const _statSync = _deps.statSync || statSync;
  const installPath = plugin?.installPath;
  if (!installPath || !_existsSync(installPath)) {
    return { tampered: false, modified: [], missing: [] };
  }

  let mtimeMs = 0;
  try {
    mtimeMs = _statSync(installPath).mtimeMs;
  } catch {
    /* fall through — uncached */
  }
  const cached = _loadVerifyCache.get(installPath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.result;
  }

  const stored = plugin.integrityManifest;
  let result;
  if (!stored || Object.keys(stored).length === 0) {
    // No baseline — trust on load (T1). Future P4 installs always carry a manifest.
    result = { tampered: false, modified: [], missing: [] };
  } else {
    const current = generateIntegrityManifest(installPath, _deps);
    const modified = [];
    const missing = [];
    for (const [path, hash] of Object.entries(stored)) {
      if (!(path in current)) missing.push(path);
      else if (current[path] !== hash) modified.push(path);
    }
    result = { tampered: modified.length > 0 || missing.length > 0, modified, missing };
  }

  _loadVerifyCache.set(installPath, { mtimeMs, result });
  return result;
}
