/**
 * orion-runtime-package — hermetic loader construction for the private
 * @orion/pi-runtime package (Spec 4 / mega-plan Task 6 Step 4, brief M2).
 *
 * Loads ONLY the explicit package. Pi's package manager runs auto-discovery
 * UNCONDITIONALLY inside resolve() — every leg is neutralized here rather
 * than trusted:
 *
 *   - `cwd/.pi/{extensions,skills,prompts,themes}` + ancestor
 *     `.agents/skills` legs: killed by `projectTrusted: false` on the ONE
 *     in-memory SettingsManager (never the plan's `projectTrusted: true`,
 *     which would execute `cwd/.pi/extensions/*.js` from a vault project in
 *     the sidecar).
 *   - `~/.pi/agent/*` legs: killed by a hermetic agentDir (empty
 *     app-data-scoped dir, mirroring pi-session.mjs::ensureNullAgentDir —
 *     duplicated locally, NOT imported, so Spec 5 can wire pi-session ->
 *     this module without an import cycle).
 *   - the UNCONDITIONAL `~/.agents/skills` leg (added regardless of
 *     projectTrusted): killed by a path-origin skillsOverride allowlist —
 *     only skills under the package root or an explicit
 *     `additionalSkillPaths` root survive, composed AHEAD of the existing
 *     skills budget filter.
 *
 * Flags: `noExtensions: false` + `noSkills: false` are REQUIRED for the
 * package extension/skills and safe under the constructions above;
 * `noPromptTemplates` stays TRUE in production (the production package has
 * no pi.prompts — only the synthetic prompt-template FIXTURE spec passes
 * false); `noThemes: true`; `noContextFiles: true` (the agentsFilesOverride
 * output survives it — Pi applies the override AFTER the flag empties
 * discovery; locked by the hermetic spec).
 *
 * The ONE SettingsManager carries the packages entry AND the tuned
 * compaction/retry defaults (pi-session.mjs IMPL-004 values) and is
 * returned so Spec 5 passes the SAME instance to createAgentSession —
 * fixing today's silent file-based SettingsManager.create fallback inside
 * DefaultResourceLoader when no settingsManager option is given.
 *
 * `loadOrionRuntimePackage()` is the ONLY sanctioned caller of
 * withOrionRuntimeContext around loader.reload(): the globalThis context
 * slot is cross-module-graph but racy under concurrent session
 * construction (cron + interactive), so package loads are serialized by a
 * module-level promise mutex.
 *
 * See docs/architecture/cron-engine-routing.md Known Constraint #1 for
 * how this construction replaces the legacy all-true-flags isolation.
 *
 * @module engine/orion-runtime-package
 */

import { mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve, sep } from 'path';
import { fileURLToPath } from 'url';
import {
  DefaultResourceLoader,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
import { createSkillsBudgetFilter } from './pi-skills-budget.mjs';
import { withOrionRuntimeContext } from '../orion-pi-runtime/runtime-context.mjs';

/** Committed location of the private package (sibling of engine/). */
export const ORION_PI_RUNTIME_PACKAGE_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'orion-pi-runtime',
);

/** Main-session tuning preserved from pi-session.mjs (IMPL-004). */
export const ORION_RUNTIME_COMPACTION_DEFAULTS = Object.freeze({
  enabled: true,
  reserveTokens: 12000,
  keepRecentTokens: 30000,
});

export const ORION_RUNTIME_RETRY_DEFAULTS = Object.freeze({
  enabled: true,
  maxRetries: 5,
  baseDelayMs: 1000,
  maxDelayMs: 30000,
});

/**
 * The ONE in-memory SettingsManager: package entry + merged compaction/retry
 * tuning, project NEVER trusted. Passed BOTH to the loader (below) and — at
 * Spec 5 wiring time — to createAgentSession.
 */
export function createOrionRuntimeSettingsManager(options = {}) {
  const {
    packageRoot = ORION_PI_RUNTIME_PACKAGE_ROOT,
    compaction,
    retry,
  } = options;
  return SettingsManager.inMemory(
    {
      packages: [packageRoot],
      compaction: { ...ORION_RUNTIME_COMPACTION_DEFAULTS, ...compaction },
      retry: { ...ORION_RUNTIME_RETRY_DEFAULTS, ...retry },
    },
    { projectTrusted: false },
  );
}

/**
 * Path-origin skill allowlist: keep only skills whose resolved file path is
 * under one of `allowedRoots` (path-prefix check — robust regardless of
 * metadata labels). Kills the unconditional `~/.agents/skills` discovery
 * leg while preserving explicit vault/plugin `additionalSkillPaths` roots
 * (the 2026-06-16 parity fix). Composes with `next` (the budget filter).
 */
export function createPackageOriginSkillsFilter({ allowedRoots = [], next } = {}) {
  const roots = allowedRoots.filter(Boolean).map((root) => resolve(root));
  const underAllowedRoot = (skillPath) => {
    if (typeof skillPath !== 'string' || skillPath.length === 0) return false;
    const resolved = resolve(skillPath);
    return roots.some((root) => resolved === root || resolved.startsWith(root + sep));
  };
  return function packageOriginSkillsFilter(skillsResult) {
    const skills = (skillsResult?.skills ?? []).filter((skill) =>
      underAllowedRoot(skill?.filePath ?? skill?.path),
    );
    const filtered = { ...skillsResult, skills };
    return next ? next(filtered) : filtered;
  };
}

/**
 * Hermetic agent dir — blocks the `~/.pi/agent/*` auto-discovery legs.
 * Mirrors pi-session.mjs::ensureNullAgentDir (local duplicate: importing
 * pi-session here would create a Spec 5 import cycle).
 */
export function resolveHermeticAgentDir(explicitDir) {
  const dir =
    explicitDir ??
    (process.env.ORION_APP_DATA_DIR
      ? join(process.env.ORION_APP_DATA_DIR, 'pi-null-agent')
      : join(tmpdir(), 'orion-pi-null'));
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // Best effort — an unwritable dir still blocks discovery (nothing in it).
  }
  return dir;
}

/**
 * Build the hermetic package loader (M2 binding construction).
 *
 * @param {object} options
 * @param {string} options.cwd - execution cwd (must equal the
 *   RunPolicyContext executionCwd at Spec 5 wiring time)
 * @param {string} [options.packageRoot]
 * @param {string} [options.agentDir] - test override for the hermetic dir
 * @param {string[]} [options.additionalSkillPaths] - vault + plugin skill
 *   roots (kept in the signature — dropping it would silently remove vault
 *   and plugin skills when Spec 5 wires this in)
 * @param {string} [options.vaultRoot] - budget-filter sort priority
 * @param {Function} [options.skillsBudgetFilter] - override for the default
 *   createSkillsBudgetFilter(cwd, vaultRoot) composition
 * @param {Function} [options.systemPromptOverride] - Orion's assembled
 *   prompt (the host-assembled prompt: buildOrionSystemPrompt in
 *   engine/pi-system-prompt.mjs, built from prompts/ under ctx.orionDir, or
 *   the caller's ctx.systemPromptOverride)
 * @param {Function} [options.agentsFilesOverride]
 * @param {Array<Function>} [options.extensionFactories] - inline factories
 *   (still supported alongside the package extension)
 * @param {object} [options.settingsManager] - pass to share one instance
 * @param {boolean} [options.noPromptTemplates=true] - production default;
 *   ONLY the synthetic prompt-template fixture spec passes false
 * @param {object} [options.compaction] / [options.retry] - tuning overrides
 * @returns {{ loader: DefaultResourceLoader, settingsManager: SettingsManager, packageRoot: string }}
 */
export function buildOrionRuntimeLoader(options = {}) {
  const {
    cwd,
    packageRoot = ORION_PI_RUNTIME_PACKAGE_ROOT,
    agentDir,
    additionalSkillPaths = [],
    vaultRoot,
    skillsBudgetFilter,
    systemPromptOverride,
    agentsFilesOverride,
    extensionFactories,
    settingsManager,
    noPromptTemplates = true,
    compaction,
    retry,
  } = options;
  if (!cwd) {
    throw new TypeError('buildOrionRuntimeLoader requires an explicit cwd');
  }

  const manager =
    settingsManager ??
    createOrionRuntimeSettingsManager({ packageRoot, compaction, retry });
  const budgetFilter =
    skillsBudgetFilter ??
    createSkillsBudgetFilter(undefined, { cwd, vaultRoot: vaultRoot || undefined });
  const skillsOverride = createPackageOriginSkillsFilter({
    allowedRoots: [packageRoot, ...additionalSkillPaths],
    next: budgetFilter,
  });

  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: resolveHermeticAgentDir(agentDir),
    settingsManager: manager,
    noExtensions: false,
    noSkills: false,
    noPromptTemplates,
    noThemes: true,
    noContextFiles: true,
    additionalSkillPaths,
    ...(extensionFactories ? { extensionFactories } : {}),
    skillsOverride,
    ...(systemPromptOverride ? { systemPromptOverride } : {}),
    ...(agentsFilesOverride ? { agentsFilesOverride } : {}),
  });

  return { loader, settingsManager: manager, packageRoot };
}

// Module-level promise mutex: serializes every package load so the
// cross-graph context slot can never observe another session's context.
let loadChain = Promise.resolve();

/**
 * Reload the package loader with the frozen runtime context bound —
 * the ONLY sanctioned withOrionRuntimeContext(reload) call site.
 *
 * @param {{ reload: () => Promise<any> }} loader
 * @param {object} context - { hooksConfig, hookOptions, services,
 *   registrationReceipt }
 */
export function loadOrionRuntimePackage(loader, context) {
  const run = loadChain.then(() =>
    withOrionRuntimeContext(context, () => loader.reload()),
  );
  // The chain must survive a failed load (never wedge subsequent sessions).
  loadChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
