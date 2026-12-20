/**
 * background-policy — fail-closed background authority minting
 * (Spec 6 B2, brief M14; OQ2 disposition: sidecar-minted now, the Rust
 * attestation token arrives in Spec 7 — no new Rust IPC here).
 *
 * `mintBackgroundRunPolicyContext` mints a REAL branded RunPolicyContext in
 * the trusted sidecar parent process for background entrypoints (cron,
 * autopilot, ccw, evaluators/utility). Contract 3 holds: minted, branded,
 * frozen, in-process — never serialized, never reconstructed from a hook
 * child, never derived from payload/user-controlled query fields (the
 * input surface REJECTS unknown keys so a payload field cannot reach the
 * mint). Field sources are the entrypoint's own Rust-persisted rows
 * (cron piCwd/projectDir, autopilot vaultRoot) + the fixed internal access
 * profile (buildPiInternalAccessProfile — sandboxed, no user).
 *
 * `buildBackgroundCanUseTool` returns the typed no-user permission closure
 * over the SAME shared deny-first resolver interactive queries use
 * (permissions/canUseTool.mjs → decide-tool-access): sandbox-safe
 * operations flow to allow; anything that would require an interactive
 * prompt returns the EXISTING typed unavailable-user denial
 * (`user_unavailable` — decide-tool-access.mjs) — never auto-allow, never
 * hang (mega-plan Task 9 Step 3). This pair replaces `canUseTool: null` at
 * every migrated background call site.
 *
 * @module permissions/background-policy
 */

import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import {
  createRunPolicyContext,
  assertTrustedRunPolicyContext,
  computeRuleGeneration,
  RUN_POLICY_CONTEXT_SCHEMA_VERSION,
  RULE_SNAPSHOT_REVISION,
} from './run-policy-context.mjs';
import { buildPiInternalAccessProfile } from '../engine/pi-access-profile.mjs';
import { createCanUseTool } from './canUseTool.mjs';
import { log as defaultLog } from '../protocol/emit.mjs';

/**
 * Spec 7 (C2/M14 — OQ2): the sidecar-local FALLBACK generation. The real
 * attestation is the Rust-threaded `ORION_PROCESS_GENERATION` env var
 * (set by `configure_sidecar_env` on every Rust-spawned host — the same
 * provenance class as the interactive lease); `policyIdentity` then
 * distinguishes pre/post-restart background policies. Invalid/absent env
 * falls back here with a logged downgrade. No new IPC, no HMAC token —
 * the trust boundary is the process env of a Rust-spawned child.
 */
export const BACKGROUND_PROCESS_GENERATION = 1;

/**
 * Resolve the Rust-attested process generation from the child env.
 * Positive safe integers only; anything else downgrades to the local
 * fallback (logged, never a throw — a malformed env must not block
 * background dispatch).
 *
 * @param {(message: string) => void} [log]
 * @returns {number}
 */
export function resolveAttestedProcessGeneration(log = defaultLog) {
  const raw = process.env.ORION_PROCESS_GENERATION;
  if (raw === undefined || raw === '') return BACKGROUND_PROCESS_GENERATION;
  const parsed = Number(raw);
  if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  try {
    log(
      `[background-policy] ORION_PROCESS_GENERATION invalid (${JSON.stringify(raw)}) — downgrading to sidecar-local generation ${BACKGROUND_PROCESS_GENERATION}`,
    );
  } catch {
    /* logging is best-effort */
  }
  return BACKGROUND_PROCESS_GENERATION;
}

function safeRealpath(path) {
  try {
    return realpathSync(path);
  } catch {
    return path; // createRunPolicyContext's canonicalDirectory fails loud.
  }
}

const ALLOWED_ENTRYPOINTS = Object.freeze(
  new Set(['cron', 'autopilot', 'ccw', 'utility', 'evaluator', 'bot']),
);
const ALLOWED_FIELDS = new Set([
  'containmentRoot',
  'projectPath',
  'sessionType',
  'entrypoint',
  // Rust-persisted rule snapshots ONLY (cron job.approved_tools via
  // buildPreapprovedToolRules + loadBackgroundRuleSnapshot) — never
  // payload-derived rule objects.
  'activeRules',
  // #587 Phase C2: Rust-persisted path grants (loadBackgroundPathGrantSnapshot)
  // so background jobs honour the user's saved file/folder approvals (US 30).
  'pathGrants',
]);

/**
 * Mint a trusted background RunPolicyContext.
 *
 * @param {{
 *   containmentRoot: string,   // the entrypoint's REAL cwd (cron piCwd/projectDir; autopilot vaultRoot; utility vaultRoot)
 *   projectPath?: string,      // wider project dir when the job runs inside one
 *   sessionType?: string,      // diagnostic only ('cron' | 'utility')
 *   entrypoint: string,        // 'cron' | 'autopilot' | 'ccw' | 'utility' | 'evaluator' | 'bot'
 * }} input
 * @returns {object} branded, frozen RunPolicyContext (userAvailable: false)
 */
export function mintBackgroundRunPolicyContext(input = {}) {
  const extraFields = Object.keys(input).filter((key) => !ALLOWED_FIELDS.has(key));
  if (extraFields.length > 0) {
    throw new TypeError(
      `mintBackgroundRunPolicyContext: unexpected fields (payload-derived input is rejected): ${extraFields.join(', ')}`,
    );
  }
  const { containmentRoot, projectPath, entrypoint } = input;
  if (!ALLOWED_ENTRYPOINTS.has(entrypoint)) {
    throw new TypeError(
      `mintBackgroundRunPolicyContext: "${entrypoint}" is not a background entrypoint`,
    );
  }
  if (typeof containmentRoot !== 'string' || !isAbsolute(containmentRoot)) {
    throw new TypeError(
      'mintBackgroundRunPolicyContext: containmentRoot must be an absolute directory path',
    );
  }
  if (projectPath !== undefined && (typeof projectPath !== 'string' || !isAbsolute(projectPath))) {
    throw new TypeError(
      'mintBackgroundRunPolicyContext: projectPath must be an absolute directory path when provided',
    );
  }

  const accessProfile = buildPiInternalAccessProfile();
  // Canonicalize BEFORE the rule digest so project-scoped rules normalize
  // against the exact path createRunPolicyContext will validate with.
  const canonicalContainment = safeRealpath(containmentRoot);
  const project = safeRealpath(projectPath ?? containmentRoot);
  // Rules come ONLY from Rust-persisted rows (job.approved_tools snapshot +
  // the background rule store); default = empty. createRunPolicyContext
  // re-normalizes + re-validates them (fail closed on junk).
  const activeRules = Array.isArray(input.activeRules) ? input.activeRules : [];
  const pathGrants = Array.isArray(input.pathGrants) ? input.pathGrants : [];
  let ruleGeneration;
  if (activeRules.length === 0 && pathGrants.length === 0) {
    ruleGeneration = createHash('sha256')
      .update(JSON.stringify(activeRules))
      .update('\n')
      .update(JSON.stringify(pathGrants))
      .digest('hex');
  } else {
    // NOTE: computeRuleGeneration canonicalizes against the PROJECT path
    // (mirrors createRunPolicyContext's own validation input).
    ruleGeneration = computeRuleGeneration(activeRules, project, pathGrants);
  }

  // createRunPolicyContext canonicalizes + validates every path invariant
  // (containment within project within workspace) and freezes + brands the
  // result — this module adds NO trust of its own.
  return createRunPolicyContext({
    schemaVersion: RUN_POLICY_CONTEXT_SCHEMA_VERSION,
    processGeneration: resolveAttestedProcessGeneration(),
    accessMode: accessProfile.accessMode,
    workspaceRoot: project,
    containmentRoot: canonicalContainment,
    projectPath: project,
    ruleRevision: RULE_SNAPSHOT_REVISION,
    ruleGeneration,
    securityRevision: accessProfile.securityProfileRevision,
    activeRules,
    pathGrants,
    userAvailable: false,
  }, { allowProjectWriteRoot: projectPath !== undefined });
}

/**
 * Build the typed background permission closure for a minted (or otherwise
 * trusted no-user) policy.
 *
 * @param {object} policy - trusted RunPolicyContext with userAvailable false
 * @param {{
 *   requestId?: string,
 *   conversationId?: string|null,
 *   internalServers?: Set<string>,
 *   externallyDefinedServers?: Set<string>,
 * }} [opts]
 * @returns {(toolName: string, input: unknown) => Promise<{behavior: string}>}
 */
export function buildBackgroundCanUseTool(policy, opts = {}) {
  const trusted = assertTrustedRunPolicyContext(policy);
  if (trusted.userAvailable !== false) {
    throw new TypeError(
      'buildBackgroundCanUseTool requires a NO-USER policy (userAvailable: false)',
    );
  }
  const decide = createCanUseTool({
    requestId: opts.requestId || 'background',
    conversationId: opts.conversationId ?? null,
    projectPath: trusted.projectPath,
    containmentRoot: trusted.executionCwd,
    timeoutTier: 'standard',
    internalServers: opts.internalServers ?? new Set(),
    externallyDefinedServers: opts.externallyDefinedServers,
    accessMode: trusted.accessMode,
    activeRules: trusted.activeRules,
    // #587 Phase C2: the grants this context carries also bound MCP containment.
    pathGrants: trusted.pathGrants ?? [],
    // The shared deny-first resolver converts every would-be prompt into
    // the typed `user_unavailable` denial — the prompt path is unreachable.
    userAvailable: false,
  });
  // Spec 7 (D1/M11): permission denials are wrapped into the typed
  // diagnostics class at THIS emit boundary — the deny FLOW itself is
  // unchanged (the decision object passes through untouched).
  return async function backgroundCanUseTool(toolName, input) {
    const decision = await decide(toolName, input);
    if (decision?.behavior === 'deny') {
      try {
        const { permissionDeniedFromDecision } = await import(
          '../engine/pi-errors.mjs'
        );
        const typed = permissionDeniedFromDecision(toolName, decision);
        if (typed) defaultLog(`[pi-errors] ${typed.code}: ${toolName} — ${typed.message}`);
      } catch {
        /* diagnostics are best-effort */
      }
    }
    return decision;
  };
}
