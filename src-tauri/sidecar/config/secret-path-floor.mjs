/**
 * Secret-path deny floor — the single source of truth for file paths NO
 * engine may write, in any permission mode (including bypassPermissions).
 *
 * Consumed by BOTH engines so the lists cannot drift:
 *   - Pi:     engine/pi-sandbox/policy-loader.mjs → filesystem.denyWrite
 *             (hard-blocked in fs-wrappers.mjs — never prompted, session
 *             grants cannot bypass)
 *   - Claude: hooks/protection-hook.mjs (PreToolUse deny on Write/Edit/
 *             NotebookEdit — runs in ALL permission modes, so cron and
 *             autopilot runs under bypassPermissions are covered too)
 *
 * Pattern semantics = engine/pi-sandbox/path-policy.mjs::matchesPattern:
 * bare filenames match the basename at any depth; `*`/`**` globs match
 * against both the absolute path and the basename.
 */

import { matchesPattern } from '../engine/pi-sandbox/path-policy.mjs';

export const CREDENTIAL_PATH_FLOOR = [
  // Secrets & credentials — hard-blocked everywhere, no prompt
  '.env',
  '.env.*',
  '.envrc',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  // SSH — broad coverage (beyond just id_rsa)
  '**/.ssh/**',
  '**/id_rsa*',
  '**/id_ed25519*',
  '**/id_ecdsa*',
  '**/id_dsa*',
  '**/.netrc',
  // Cloud credentials
  '**/.aws/**',
  '**/.azure/**',
  '**/.config/gcloud/**',
  '**/.kube/config',
  '**/.docker/config.json',
  '**/.docker/daemon.json',
  '**/.git-credentials',
  '**/.config/gh/**', // GitHub CLI auth
  '**/.config/hub',
  // PGP
  '**/.gnupg/**',
  '**/*.gpg',
  '**/*.asc',
  // MCP OAuth tokens are credentials for reads and writes.
  '**/.orion/mcp-oauth/**',
];

export const SECRET_PATH_FLOOR = [
  ...CREDENTIAL_PATH_FLOOR,
  // Orion's own state — the model must never write to these
  '**/orion.db',
  '**/orion.db-wal',
  '**/orion.db-shm',
  '**/com.orionagent.app/**',
  '**/com.orion.butler/**',
  '**/prompts/projects/**', // Claude SDK session files
];

/**
 * Template files that LOOK like secrets but aren't (mirrors the
 * protection-hook carve-out). Checked by callers that want the carve-out;
 * the Pi denyWrite floor intentionally does NOT apply it (unchanged
 * behavior — Pi has always blocked `.env.*` wholesale).
 */
export const ENV_TEMPLATE_BASENAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
]);

/**
 * @param {string} filePath - path as provided by the tool input
 * @returns {boolean} true when the path hits the deny floor
 */
export function matchesSecretPathFloor(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  return matchesPattern(filePath, SECRET_PATH_FLOOR);
}

/**
 * Credential reads are denied in every access profile. Template env files are
 * intentionally readable; Orion database/session state remains write-only in
 * the hard floor and is not classified as a credential by this helper.
 */
export function matchesCredentialPathFloor(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const basename = filePath.replace(/\\/g, '/').split('/').pop()?.toLowerCase();
  if (ENV_TEMPLATE_BASENAMES.has(basename)) return false;
  return matchesPattern(filePath, CREDENTIAL_PATH_FLOOR);
}
