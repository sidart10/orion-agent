/**
 * buildSandboxAndEnv — compose the four sdkOptions slices that govern the
 * runtime sandbox + filesystem allow-list + child env for a single Claude
 * SDK query.
 *
 * Extracted from query/handler.mjs lines 2538-2617 (WFS-handler-decompose
 * step 4, plan §2 helper 5 sub-helper).
 *
 * Returns four orthogonal pieces the orchestrator spreads into sdkOptions:
 *   - settings           SDK settings block (sandbox.excludedCommands +
 *                        autoMemory directory)
 *   - env                process env override for the cli.js subprocess
 *                        (CLAUDE_CONFIG_DIR, ORION_CLI_CONFIG, …; strips
 *                        Orion's own ANTHROPIC_BASE_URL chain)
 *   - additionalDirectories   Sandbox filesystem read allow-list — adds
 *                              orionDir, appDataDir, vault root, ~/Library,
 *                              ~/.local, ~/.cache, ~/.agent-browser
 *   - sandbox            Top-level sandbox config (excludedCommands +
 *                        network.allowLocalBinding + filesystem.allowWrite
 *                        for ~/Desktop, ~/Documents, etc.)
 *
 * AccessMode is authoritative. Legacy options.sandbox values are ignored so
 * they cannot disable Sandboxed containment or re-enable it in Unrestricted.
 *
 * Load-bearing details preserved:
 *   - excludedCommands list uses `orion:*` prefix matching (NOT bare
 *     `orion`) per `sdk-sandbox-and-permissions.md`. Same list appears in
 *     BOTH settings.sandbox.excludedCommands AND top-level sandbox.
 *     excludedCommands; this duplication is intentional — the SDK reads
 *     from both depending on the build channel.
 *   - autoMemory directory falls back to ORION_VAULT_ROOT before orionHome
 *     because cron jobs may run before vault activation completes.
 *   - additionalDirectories uses specific subdirs of ~ (NOT homedir()
 *     directly) to avoid leaking ~/.claude/skills into the sandbox.
 *
 * @typedef {Object} BuildSandboxAndEnvCtx
 * @property {string} effectiveCwd
 * @property {string} orionDir
 * @property {string} orionHome
 * @property {string | null} appDataDir
 * @property {string | null} userProjectDir
 * @property {string} sessionConfigDir
 * @property {string} cliConfigPath
 * @property {string} mediaCredsPath
 * @property {string[]} enabledCliExclusions    Slugs that map to `<slug>:*`
 * @property {'sandboxed'|'unrestricted'} accessMode
 */

import { join } from 'node:path';
import { homedir } from 'node:os';
import { recordAccessProfile } from '../observability/access-policy-diagnostics.mjs';
import { ACCESS_POLICY_REVISION } from '../permissions/access-policy-rollout.mjs';
import {
  CREDENTIAL_PATH_FLOOR,
  SECRET_PATH_FLOOR,
} from '../config/secret-path-floor.mjs';

// Exported for P1.5 (PLAN-mcp-dual-engine-alignment, G14): run-pi-engine.mjs
// derives the Pi bash-wrapper's commandPrefixBypass from this SAME list
// (stripping the `:*` suffix to first-token slugs) so the two engines'
// "pre-approved CLI" surfaces can never drift.
export const BUILT_IN_CLI_EXCLUSIONS = [
  'agent-browser',
  'orion:*',
  'ccw:*',
  'gemini:*',
  'codex:*',
  'claude:*',
  'qwen:*',
  'opencode:*',
];

/**
 * @param {BuildSandboxAndEnvCtx} ctx
 * @returns {{
 *   settings: {
 *     sandbox: { excludedCommands: string[] },
 *     autoMemoryEnabled: boolean,
 *     autoMemoryDirectory: string,
 *   },
 *   env: NodeJS.ProcessEnv,
 *   additionalDirectories: string[],
 *   sandbox: Record<string, unknown>,
 * }}
 */
export function buildSandboxAndEnv(ctx) {
  const {
    orionDir,
    orionHome,
    appDataDir,
    userProjectDir,
    sessionConfigDir,
    cliConfigPath,
    mediaCredsPath,
    accessMode,
    enabledCliExclusions = [],
  } = ctx;

  // Raw shell exclusions escape the sandbox as a whole. Native integrations
  // must use structured tools; no arbitrary Bash string is exempt.
  const excludedCommands = [];
  recordAccessProfile({
    engine: 'claude',
    accessMode,
    sandboxEnabled: accessMode === 'sandboxed',
    securityProfileRevision: ACCESS_POLICY_REVISION,
    cacheIdentity: `claude-access:${accessMode}:r${ACCESS_POLICY_REVISION}`,
  });

  const autoMemoryDirectory = userProjectDir
    ? join(userProjectDir, '.orion', 'memory')
    : join(process.env.ORION_VAULT_ROOT || orionHome, '.orion', 'memory');

  const settings = {
    sandbox: { excludedCommands },
    autoMemoryEnabled: true,
    autoMemoryDirectory,
  };

  const env = {
    ...process.env,
    CLAUDECODE: undefined,
    CLAUDE_CODE_ENTRYPOINT: undefined,
    CLAUDE_CODE_SSE_PORT: undefined,
    CLAUDE_CONFIG_DIR: sessionConfigDir,
    ENABLE_TOOL_SEARCH: 'true',
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    ORION_CLI_CONFIG: cliConfigPath,
    ORION_MEDIA_CREDS: mediaCredsPath,
    ORION_SESSION_SCOPED: userProjectDir ? '1' : '',
  };

  const additionalDirectories = [
    orionDir,
    ...(appDataDir ? [appDataDir] : []),
    join(homedir(), 'Library'),
    join(homedir(), '.local'),
    join(homedir(), '.cache'),
    orionHome,
    join(homedir(), '.agent-browser'),
  ];

  // AccessMode is authoritative. A legacy options.sandbox payload must never
  // disable Sandboxed containment or silently re-enable it in Unrestricted.
  // Invalid/missing values fail safe to the sandboxed shape; the policy
  // resolver separately denies tools when the canonical mode is absent.
  const sandboxedConfig = {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    // A prompt can approve tool risk, never an escape from containment.
    allowUnsandboxedCommands: false,
    excludedCommands,
    network: {
      allowLocalBinding: true,
    },
    filesystem: {
      allowWrite: [
        '//tmp',
        join(homedir(), 'Desktop'),
        join(homedir(), 'Documents'),
        join(homedir(), 'Downloads'),
        join(homedir(), 'Pictures'),
        join(homedir(), 'Music'),
        join(homedir(), 'Movies'),
        join(homedir(), '.Trash'),
      ],
      denyRead: [...CREDENTIAL_PATH_FLOOR],
      denyWrite: [...SECRET_PATH_FLOOR],
    },
    credentials: {
      files: CREDENTIAL_PATH_FLOOR.map((path) => ({ path, mode: 'deny' })),
    },
  };
  const unrestrictedConfig = {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    excludedCommands: [],
    network: { allowedDomains: ['*'], allowLocalBinding: true },
    filesystem: {
      allowRead: ['//'],
      allowWrite: ['//'],
      denyRead: [...CREDENTIAL_PATH_FLOOR],
      denyWrite: [...SECRET_PATH_FLOOR],
    },
    credentials: {
      files: CREDENTIAL_PATH_FLOOR.map((path) => ({ path, mode: 'deny' })),
    },
  };
  const sandbox = accessMode === 'unrestricted' ? unrestrictedConfig : sandboxedConfig;

  return { settings, env, additionalDirectories, sandbox };
}
