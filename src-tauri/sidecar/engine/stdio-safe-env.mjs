/**
 * stdio-safe-env — build a filtered environment for stdio MCP subprocesses
 * (Phase 3a stdio hardening, G1/P2).
 *
 * A stdio MCP server is an arbitrary LOCAL subprocess (an `npx`/`uvx` package).
 * Spawning it with the default `{ ...process.env }` would hand that subprocess
 * EVERY secret the sidecar holds — `ANTHROPIC_AUTH_TOKEN`, the Worker proxy
 * token, `LANGFUSE_*`, `GEMINI_API_KEY`, the per-connector `ORION_CONNECTOR_*`
 * keys, Pi provider keys — where a malicious or compromised package could
 * exfiltrate them. This applies an ALLOW-LIST (default-deny): only the baseline
 * OS vars `npx`/`uvx` need to run pass through, plus the server's own `env`
 * block (which already carries its intended, `${VAR}`-expanded key).
 *
 * Mirrors Hermes `_build_safe_env` (`_SAFE_ENV_KEYS`) and the Bash
 * env-isolation philosophy in `docs/architecture/env-var-forwarding.md`
 * (a child only gets what it explicitly needs). Allow-list, NOT deny-list, so a
 * newly-introduced Orion secret is excluded by default rather than leaking until
 * someone remembers to add it to a strip list.
 */

/**
 * Exact-match baseline keys, compared case-insensitively (Windows preserves
 * mixed casing — e.g. `Path`, `SystemRoot`). Cross-platform: the unix baseline
 * plus the Windows vars `npx`/`uvx` require to start.
 */
const SAFE_ENV_KEYS = [
  // unix baseline
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TERM",
  "TMPDIR",
  "TZ",
  // Windows baseline (npx/uvx need these on win32)
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "PATHEXT",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "TEMP",
  "TMP",
  "NUMBER_OF_PROCESSORS",
];

/** Prefix-match safe key families (locale, XDG base dirs, Windows processor). */
const SAFE_ENV_PREFIXES = ["LC_", "XDG_", "PROCESSOR_"];

const SAFE_KEYS_UPPER = new Set(SAFE_ENV_KEYS.map((k) => k.toUpperCase()));
const SAFE_PREFIXES_UPPER = SAFE_ENV_PREFIXES.map((p) => p.toUpperCase());

/** True if `key` is a baseline OS var safe to pass to an untrusted subprocess. */
export function isSafeEnvKey(key) {
  const upper = String(key).toUpperCase();
  return (
    SAFE_KEYS_UPPER.has(upper) ||
    SAFE_PREFIXES_UPPER.some((prefix) => upper.startsWith(prefix))
  );
}

/**
 * Build the env for a stdio MCP subprocess: the allow-listed baseline from
 * `sourceEnv` (default `process.env`) plus the server's own `userEnv` (which
 * may legitimately add keys — its API key, a custom cache dir — and overrides
 * the baseline on conflict).
 *
 * @param {Record<string, unknown> | undefined | null} userEnv the server's
 *   `env` block (already `${VAR}`-expanded by the loader).
 * @param {NodeJS.ProcessEnv} [sourceEnv] the parent env to filter (injectable
 *   for tests).
 * @returns {Record<string, string>}
 */
export function buildSafeStdioEnv(userEnv, sourceEnv = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && isSafeEnvKey(key)) {
      env[key] = value;
    }
  }
  if (userEnv && typeof userEnv === "object") {
    for (const [key, value] of Object.entries(userEnv)) {
      if (value !== undefined && value !== null) {
        env[key] = String(value);
      }
    }
  }
  return env;
}
