/**
 * Env Hardening — Strip Dangerous Env Vars From Bash Command Environment
 *
 * Pi's Bash tool can inherit env from the sidecar parent. An LLM-supplied
 * command that modifies env (via the tool's env parameter, or via command
 * injection) could use `LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`, `NODE_OPTIONS`,
 * etc. to hijack subprocess behavior or exfiltrate data.
 *
 * This module returns a sanitized env copy with the known-dangerous keys
 * removed. It is a defense in depth — the OS sandbox is the primary boundary,
 * this strips additional escape vectors.
 *
 * Port of OpenClaw's validateHostEnv() pattern.
 *
 * @module engine/pi-sandbox/env-hardening
 */

import { ENV_STRIP_LIST, ENV_STRIP_PREFIXES } from '../../config/env-strip.mjs';

/**
 * Env var names that are unconditionally stripped before passing to Pi Bash.
 *
 * VAL-A2 (Milestone A): canonical strip list now lives in
 * `../../config/env-strip.mjs` and is shared with the Pi env-isolation
 * middleware (`../pi-hooks.mjs` createEnvIsolationMiddleware, via the
 * `../../query/handler.mjs` ORION_INTERNAL_ENV_VARS re-export). This re-export preserves the
 * `DANGEROUS_ENV_VARS` symbol that `index.mjs` re-exports and tests import by
 * name.
 *
 * The unified list now strips additional Orion-internal vars Pi was missing
 * (XAI_API_KEY, CEREBRAS_API_KEY, DEEPSEEK_API_KEY, MINIMAX_API_KEY,
 * EXA_API_KEY, FIRECRAWL_API_KEY, GROQ_API_KEY, MISTRAL_API_KEY,
 * OPENROUTER_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY,
 * ORION_DB_PATH/CRON_JOB/PROXY_URL/ACTIVE_PROJECT_DIR/SESSION_TYPE/
 * ACTIVE_PROJECT_NAME/ONBOARDING_NAME/ONBOARDING_STEPS,
 * FIREBASE_EMAIL/TOKEN, LANGFUSE_BASE_URL/MASK_CONTENT,
 * CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING).
 *
 * Pi's pre-VAL-A2 list also stripped CLAUDE_PROJECT_DIR and CLAUDE_CONFIG_DIR;
 * those are intentionally excluded from the unified list because subprocesses
 * (uv, skills, CLI runners) require CLAUDE_PROJECT_DIR. Excluding them is the
 * correct floor.
 */
export const DANGEROUS_ENV_VARS = ENV_STRIP_LIST;

/**
 * Return a sanitized copy of `env` with all dangerous variables removed.
 *
 * @param {NodeJS.ProcessEnv} env - Source env (typically process.env)
 * @returns {NodeJS.ProcessEnv} New object (does not mutate input)
 */
export function validateHostEnv(env) {
  const sanitized = { ...env };
  for (const key of DANGEROUS_ENV_VARS) {
    delete sanitized[key];
  }
  // Prefix-matched dynamic secret families (ORION_CONNECTOR_*) — cannot be
  // enumerated in the static list; one var exists per BYOK connector slug.
  for (const key of Object.keys(sanitized)) {
    if (ENV_STRIP_PREFIXES.some((p) => key.startsWith(p))) {
      delete sanitized[key];
    }
  }
  // PATH hardening: remove entries pointing at user-writable locations that
  // aren't standard (e.g. ~/Downloads, /tmp, ~/.npm-global). This prevents
  // an LLM from using shim binaries it can write into PATH.
  if (sanitized.PATH) {
    sanitized.PATH = hardenPath(sanitized.PATH);
  }
  return sanitized;
}

/**
 * Strip PATH entries that live under user-writable, non-standard dirs.
 * Platform-aware: uses path.delimiter for separator (`;` on Windows, `:` elsewhere).
 *
 * Keeps system dirs + a narrow allowlist of known-safe dev tooling shims.
 * Does NOT blanket-allow the user's home directory (`/Users/` is writable
 * anywhere and has been abused as a shim injection vector in prior audits).
 *
 * Drops: ~/Downloads, /tmp, ~/bin, ~/.local/bin, anything LLM can create a
 * binary in via an approved write grant.
 */
import path from 'path';
import { homedir } from 'os';

function hardenPath(pathStr) {
  const home = homedir();
  // Narrow allowlist of known dev tool shim roots under the user's home.
  const HOME_ALLOWED_SUFFIXES = [
    '/.cargo/bin',
    '/.rustup/toolchains',   // matched as prefix below
    '/.pyenv/shims',
    '/.nvm/versions/node',   // matched as prefix below
    '/.asdf/shims',
    '/.volta/bin',
  ];
  const ALLOW_PREFIXES = [
    '/usr/local/',
    '/opt/',
    '/usr/',
    '/bin',
    '/sbin',
    '/Library/',
    '/Applications/',
    '/System/',
    // Windows analogs (for future support)
    'C:\\Windows',
    'C:\\Program Files',
  ];
  const BLOCK_SUBSTRINGS = [
    '/Downloads/',
    '/tmp/',
    '/private/tmp/',
    '/Desktop/',
  ];
  return pathStr
    .split(path.delimiter)   // `;` on Windows, `:` elsewhere
    .filter((entry) => {
      if (!entry) return false;
      // Block obvious risky dirs (on either platform)
      for (const blocked of BLOCK_SUBSTRINGS) {
        if (entry.includes(blocked)) return false;
      }
      // Permit entries matching a standard system prefix
      if (ALLOW_PREFIXES.some((p) => entry.startsWith(p))) return true;
      // Permit narrow home-dir dev-tool shim roots
      if (entry.startsWith(home)) {
        const rel = entry.slice(home.length);
        return HOME_ALLOWED_SUFFIXES.some((sfx) => rel.startsWith(sfx));
      }
      return false;
    })
    .join(path.delimiter);
}
