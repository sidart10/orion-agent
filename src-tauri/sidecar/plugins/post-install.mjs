/**
 * Post-Install Runner
 *
 * Detects and runs setup commands after plugin installation.
 * Security: Uses env allowlist (not denylist -- E1 fix), 120s timeout, cwd locked to plugin dir.
 *
 * Uses DI pattern for testability (ESM Mocking Lesson):
 * detectPostInstall accepts an optional _deps parameter for injecting existsSync.
 * runPostInstall accepts an options object with injectable execSync and buildEnv.
 */

import { existsSync } from 'fs';
import { join } from 'path';
import { execSync } from 'child_process';
import { homedir, tmpdir } from 'os';

/** Env vars allowed in post-install scripts (allowlist, not denylist -- E1 fix) */
const ALLOWED_ENV_VARS = ['PATH', 'HOME', 'TMPDIR', 'UV_CACHE_DIR', 'UV_PYTHON_INSTALL_DIR', 'LANG', 'LC_ALL'];

/**
 * Auto-detect post-install command from plugin contents.
 * Checks for common dependency manager files in priority order.
 *
 * @param {string} pluginDir - Absolute path to installed plugin
 * @param {{ existsSync?: Function }} [_deps] - Injected dependencies for testing
 * @returns {{ command: string, description: string } | null}
 */
export function detectPostInstall(pluginDir, _deps = {}) {
  const _existsSync = _deps.existsSync || existsSync;

  if (_existsSync(join(pluginDir, 'package.json'))) {
    // `--ignore-scripts`: a bundled package.json must NOT be able to run the
    // dependency tree's preinstall/install/postinstall scripts as a silent
    // side-effect of plugin install (T-transitive). Even with consent, the
    // auto-detected build runs scripts-off; a plugin that genuinely needs a
    // build step must declare an explicit `postInstall.command`.
    return { command: 'npm install --production --ignore-scripts', description: 'Installing npm dependencies' };
  }
  if (_existsSync(join(pluginDir, 'requirements.txt'))) {
    return { command: 'uv pip install -r requirements.txt', description: 'Installing Python dependencies' };
  }
  if (_existsSync(join(pluginDir, 'pyproject.toml'))) {
    return { command: 'uv pip install .', description: 'Installing Python package' };
  }
  return null;
}

/**
 * Build stripped environment for post-install execution.
 * Only allowlisted vars are passed through -- prevents API key leakage.
 *
 * @returns {Record<string, string>}
 */
export function buildPostInstallEnv() {
  const env = {};
  for (const key of ALLOWED_ENV_VARS) {
    if (process.env[key]) env[key] = process.env[key];
  }
  // Ensure HOME and TMPDIR always have values
  if (!env.HOME) env.HOME = homedir();
  if (!env.TMPDIR) env.TMPDIR = tmpdir();
  return env;
}

/**
 * Run post-install command with security guardrails.
 *
 * @param {string} pluginDir - Plugin root directory (becomes cwd)
 * @param {string} command - Command to execute
 * @param {{ log?: Function, timeout?: number, execSync?: Function, buildEnv?: Function }} options
 * @returns {{ success: boolean, output?: string, error?: string }}
 */
export function runPostInstall(pluginDir, command, options = {}) {
  const {
    log = console.log,
    timeout = 120_000,
    execSync: _execSync = execSync,
    buildEnv = buildPostInstallEnv,
  } = options;
  const env = buildEnv();

  log(`[post-install] Running: ${command} (cwd: ${pluginDir}, timeout: ${timeout}ms)`);

  try {
    const output = _execSync(command, {
      cwd: pluginDir,
      env,
      timeout,
      stdio: 'pipe',
      encoding: 'utf-8',
    });
    log(`[post-install] Success`);
    return { success: true, output: output?.slice(0, 2000) };
  } catch (err) {
    const message = err.stderr || err.message || String(err);
    log(`[post-install] Failed: ${message.slice(0, 500)}`);
    return { success: false, error: message.slice(0, 2000) };
  }
}
