/**
 * Policy Loader — Orion Capability Settings → Sandbox Policy
 *
 * Builds a sandbox policy by merging user settings from the user_preferences
 * table with built-in sensible defaults. Built-in deny-lists are the floor —
 * user settings can ADD entries but cannot REMOVE a built-in hard-block.
 *
 * Defaults cover Orion's canonical surfaces:
 *   - Reads: vault root, $XDG_* dirs, OS temp, existing Desktop/Documents/Downloads
 *   - Writes: vault root, OS temp, existing Desktop/Documents/Downloads (#587 Phase C, D2)
 *   - Denies: .env*, *.pem, *.key, SSH keys, Orion's own DB
 *   - Network: Orion proxy + Pi provider endpoints + npm/pypi/github
 *
 * @module engine/pi-sandbox/policy-loader
 */

import { homedir } from 'os';
import path from 'path';
import { getOrionHome } from '../../lib/paths.mjs';
import { log as defaultLog } from '../../protocol/emit.mjs';
import {
  CREDENTIAL_PATH_FLOOR,
  SECRET_PATH_FLOOR,
} from '../../config/secret-path-floor.mjs';
// #587 Phase C (D2 / B9): built-in roots = vault + OS temp + the user's
// EXISTING Desktop/Documents/Downloads, resolved cross-platform, never created.
import { resolveBuiltInRoots, resolveProjectRoot } from './known-folders.mjs';

/**
 * Built-in defaults. These apply to EVERY Pi session regardless of user
 * settings. User settings merge ADDITIVELY for allow-lists; deny-lists are
 * union (built-ins always enforced).
 *
 * Keep this list small and defensible — adding an entry here affects every
 * Pi session.
 */
const BUILTIN_DEFAULTS = () => {
  const home = homedir();
  const vault = getOrionHome();
  const roots = resolveBuiltInRoots({ vault, home });

  return {
    network: {
      allowLocalBinding: true,
      allowAllUnixSockets: false,
      allowedDomains: [
        // Orion proxy (primary traffic — Claude + Pi providers route here)
        'localhost',
        '127.0.0.1',
        'orion-worker.orion-butler.workers.dev',
        'api.anthropic.com',
        // Pi provider endpoints (fallback if proxy bypassed)
        'generativelanguage.googleapis.com',
        'api.openai.com',
        'api.openrouter.ai',
        'openrouter.ai',
        'api.groq.com',
        'api.cerebras.ai',
        'api.deepseek.com',
        'api.x.ai',
        // Package registries (common Pi Bash needs)
        '*.npmjs.org',
        'registry.npmjs.org',
        '*.pypi.org',
        'pypi.org',
        'files.pythonhosted.org',
        // Source hosting
        'github.com',
        '*.github.com',
        'raw.githubusercontent.com',
        'api.github.com',
      ],
      deniedDomains: [],
    },
    filesystem: {
      // vault, XDG config/cache/local, OS temp (+ /tmp aliases), and the
      // existing Desktop/Documents/Downloads — see known-folders.mjs.
      allowRead: [...roots.read],
      denyRead: [],                 // informational only — doesn't hard-block
      hardDenyRead: [...CREDENTIAL_PATH_FLOOR],
      // D2: "the personal folders a second-brain workspace needs". Anything outside
      // these roots PROMPTS (Allow once) instead of failing — fs-wrappers.mjs.
      allowWrite: [...roots.write],
      // The deny floor lives in config/secret-path-floor.mjs — the single
      // source of truth shared with the Claude engine's protection hook so
      // the two engines' hard-blocks cannot drift. Tokens under
      // .orion/mcp-oauth/ are read by sidecar-internal code (not the
      // sandboxed Bash tool), so denyRead is unnecessary.
      denyWrite: [...SECRET_PATH_FLOOR],
      hardDenyWrite: [...SECRET_PATH_FLOOR],
    },
  };
};

/**
 * Deep-merge two policy objects. Allow-lists concatenate + dedupe.
 * Deny-lists concatenate + dedupe (built-ins are always preserved).
 * Scalars (booleans): user overrides default.
 */
function mergePolicies(defaults, user) {
  if (!user) return defaults;

  const dedup = (arr) => Array.from(new Set(arr));

  return {
    network: {
      allowLocalBinding: user.network?.allowLocalBinding ?? defaults.network.allowLocalBinding,
      allowAllUnixSockets: user.network?.allowAllUnixSockets ?? defaults.network.allowAllUnixSockets,
      allowedDomains: dedup([
        ...(defaults.network.allowedDomains || []),
        ...(user.network?.allowedDomains || []),
      ]),
      deniedDomains: dedup([
        ...(defaults.network.deniedDomains || []),
        ...(user.network?.deniedDomains || []),
      ]),
    },
    filesystem: {
      allowRead: dedup([
        ...(defaults.filesystem.allowRead || []),
        ...(user.filesystem?.allowRead || []),
      ]),
      denyRead: dedup([
        ...(defaults.filesystem.denyRead || []),
        ...(user.filesystem?.denyRead || []),
      ]),
      // Mandatory floors are never read from user configuration.
      hardDenyRead: [...defaults.filesystem.hardDenyRead],
      allowWrite: dedup([
        ...(defaults.filesystem.allowWrite || []),
        ...(user.filesystem?.allowWrite || []),
      ]),
      // CRITICAL: denyWrite built-ins are floor — user cannot remove them
      denyWrite: dedup([
        ...(defaults.filesystem.denyWrite || []),
        ...(user.filesystem?.denyWrite || []),
      ]),
      hardDenyWrite: [...defaults.filesystem.hardDenyWrite],
    },
  };
}

/**
 * Load the effective Pi sandbox policy for the current session.
 *
 * @param {object} [params]
 * @param {object} [params.userOverride] - User preferences (from DB or IPC)
 * @param {boolean} [params.enabled] - Master switch (defaults to true)
 * @param {string}  [params.fileRoot]  - Override fileRoot; falls back to vault.
 *                                        Pass `effectiveCwd` for session-scoped
 *                                        root (tighter than vault).
 * @param {string}  [params.projectRoot] - The session's project cwd. When it
 *                                        is a safe root (resolveProjectRoot)
 *                                        it is added to allowRead + allowWrite,
 *                                        so the file tools and the OS (Bash)
 *                                        profile both treat the project as a
 *                                        Sandboxed root. Floors still win.
 * @param {Function} [params.log]
 * @returns {object} Frozen policy object
 */
export function buildPolicy({
  userOverride,
  enabled = true,
  fileRoot,
  projectRoot,
  log = defaultLog,
} = {}) {
  const defaults = BUILTIN_DEFAULTS();
  const merged = mergePolicies(defaults, userOverride);
  const project = projectRoot ? resolveProjectRoot(projectRoot) : null;
  if (project) {
    merged.filesystem.allowRead = Array.from(new Set([...merged.filesystem.allowRead, project]));
    merged.filesystem.allowWrite = Array.from(new Set([...merged.filesystem.allowWrite, project]));
  } else if (projectRoot) {
    log(`[pi-sandbox/policy] project root not added (too broad or invalid): ${projectRoot}`);
  }

  const policy = Object.freeze({
    enabled,
    network: Object.freeze(merged.network),
    filesystem: Object.freeze(merged.filesystem),
    // fileRoot: the "sandbox root" for path-traversal detection. If caller
    // passes a value (typically effectiveCwd), we use that — tightens the
    // constraint. Otherwise fall back to vault root.
    fileRoot: fileRoot || getOrionHome(),
  });

  log(
    `[pi-sandbox/policy] enabled=${enabled} fileRoot=${policy.fileRoot} ` +
    `allowRead=${merged.filesystem.allowRead.length} ` +
    `allowWrite=${merged.filesystem.allowWrite.length} ` +
    `hardDenyRead=${merged.filesystem.hardDenyRead.length} ` +
    `denyWrite=${merged.filesystem.denyWrite.length} ` +
    `allowedDomains=${merged.network.allowedDomains.length}`,
  );

  return policy;
}

/**
 * Convert Orion policy → @carderne/sandbox-runtime's SandboxRuntimeConfig shape.
 * Only used for the OS-level sandbox (bash tool). File-tool intercepts read
 * directly from the policy object.
 *
 * Sandbox-runtime's config schema is strict and differs slightly from pi-sandbox
 * — allowLocalBinding is top-level, allowAllUnixSockets is separate, etc.
 *
 * @param {object} policy - Policy from buildPolicy()
 * @returns {import('@carderne/sandbox-runtime').SandboxRuntimeConfig}
 */
/**
 * Absolute HOME-anchored credential locations for the OS profile's denyRead.
 *
 * sandbox-runtime's read model is deny-only with allowRead PRECEDENCE, and
 * its denyRead entries are literal paths — the glob floor patterns
 * (`*.pem`, `**\/.ssh/**`) are inert there. Expanding the well-known
 * credential directories to absolute paths is the only read denial the
 * single seatbelt profile can enforce (nesting a second floor profile fails
 * with sandbox_apply EPERM on current macOS).
 *
 * Residual bash-only gaps, still covered in-process for Read/Write/Edit by
 * the glob floor: credentials under allowRead roots (~/.config/gcloud,
 * ~/.config/gh, vault .orion/mcp-oauth) and workspace-local files (.env,
 * *.pem inside the project).
 */
export function credentialFloorAbsolutePaths(home = homedir()) {
  return [
    path.join(home, '.ssh'),
    path.join(home, '.aws'),
    path.join(home, '.azure'),
    path.join(home, '.kube'),
    path.join(home, '.docker'),
    path.join(home, '.gnupg'),
    path.join(home, '.netrc'),
    path.join(home, '.git-credentials'),
  ];
}

export function toSandboxRuntimeConfig(policy) {
  return {
    network: {
      allowLocalBinding: policy.network.allowLocalBinding,
      allowAllUnixSockets: policy.network.allowAllUnixSockets,
      allowedDomains: [...policy.network.allowedDomains],
      deniedDomains: [...policy.network.deniedDomains],
    },
    filesystem: {
      // sandbox-runtime's schema uses these field names for the OS sandbox
      allowRead: [...policy.filesystem.allowRead],
      denyRead: [
        ...policy.filesystem.denyRead,
        ...policy.filesystem.hardDenyRead,
        ...credentialFloorAbsolutePaths(),
      ],
      allowWrite: [...policy.filesystem.allowWrite],
      denyWrite: [...policy.filesystem.denyWrite],
    },
  };
}

/**
 * Shape of the user preference override. Exported for type documentation
 * — the actual Tauri-side schema lives in src/db/schema/user-preferences.ts
 * and will be read via IPC in a future IMPL (currently stubbed).
 */
export const USER_POLICY_SHAPE = {
  enabled: 'boolean',
  network: {
    allowLocalBinding: 'boolean',
    allowAllUnixSockets: 'boolean',
    allowedDomains: 'string[]',
    deniedDomains: 'string[]',
  },
  filesystem: {
    allowRead: 'string[]',
    allowWrite: 'string[]',
    denyWrite: 'string[]',
  },
};
