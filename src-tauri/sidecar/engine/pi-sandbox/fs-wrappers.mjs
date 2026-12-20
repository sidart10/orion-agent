/**
 * FS Wrappers — In-Process Path Intercepts for Pi File Tools
 *
 * Wraps Pi's Read/Write/Edit/Grep/Find/Ls tools. Each call does
 * (#587 Phase C — canonical-path-policy.mjs is the single containment seam):
 *   1. Canonicalize against the containment root (symlink hops, nonexistent
 *      leaf via longest existing ancestor, sibling-prefix safe)
 *   2. Hard floor / denyWrite → throw — never prompt, never override
 *   3. Containment root or a built-in root (vault, OS temp, Desktop,
 *      Documents, Downloads) → allow
 *   4. Otherwise → PROMPT for an invocation-scoped approval (Allow once);
 *      background sessions auto-deny via the no-user bridge
 *   5. On allow: delegate to the original Pi tool's execute()
 *
 * OS sandbox can't protect these tools — they run directly in the sidecar
 * Node.js process. This file-level intercept is the only boundary.
 *
 * @module engine/pi-sandbox/fs-wrappers
 */

import {
  createReadTool,
  createWriteTool,
  createEditTool,
  createGrepTool,
  createFindTool,
  createLsTool,
} from '@earendil-works/pi-coding-agent';
// #587 Phase C (D7): the ONE containment seam. Hard floor → deny-write →
// containment root → built-in roots → PROMPT (Allow once). See
// canonical-path-policy.mjs for the order and the adversarial cases.
import { assessPathAccess, OFFERED_PATH_SCOPES, toWireObligations } from './canonical-path-policy.mjs';
import { log as defaultLog } from '../../protocol/emit.mjs';

/**
 * Build the full sandboxed file-tool set for Pi.
 *
 * @param {object} params
 * @param {string} params.cwd - Working directory
 * @param {object} params.policy - Policy from buildPolicy()
 * @param {object} params.promptBridge - From createSandboxPromptBridge()
 * @param {'sandboxed'|'unrestricted'} [params.accessMode]
 * @param {Function} [params.log]
 * @returns {Array<import('@earendil-works/pi-agent-core').AgentTool>}
 */
export function createSandboxedFsTools({
  cwd,
  policy,
  promptBridge,
  accessMode = 'sandboxed',
  // #587 Phase C2: active operation-bound path grants from the trusted
  // RunPolicyContext (never payload-derived).
  pathGrants = [],
  log = defaultLog,
}) {
  const context = { policy, promptBridge, accessMode, pathGrants, log };
  return [
    wrapReadTool(createReadTool(cwd), context),
    wrapWriteTool(createWriteTool(cwd), context),
    wrapEditTool(createEditTool(cwd), context),
    wrapGrepTool(createGrepTool(cwd), context),
    wrapFindTool(createFindTool(cwd), context),
    wrapLsTool(createLsTool(cwd), context),
  ];
}

// ============================================================================
// Core wrapper — replaces tool.execute with a check-then-delegate function
// ============================================================================

/**
 * Replace a tool's execute() with a sandboxed version.
 *
 * @param {import('@earendil-works/pi-agent-core').AgentTool} tool
 * @param {(params: any, toolCallId?: string) => Promise<void>} precheck - Throws or denies before delegating
 * @returns {import('@earendil-works/pi-agent-core').AgentTool} Same tool, wrapped
 */
function wrapTool(tool, precheck) {
  const originalExecute = tool.execute.bind(tool);
  tool.execute = async function sandboxedExecute(toolCallId, params, signal, onUpdate) {
    // precheck may throw SandboxViolationError or toolResult-shaped deny.
    // B5 (#587): the tool-call id rides along so a policy-miss prompt can
    // name the transcript card it blocks.
    const replacement = await precheck(params, toolCallId);
    // Merge validated fields (e.g. the canonicalized path) over the original
    // payload — never replace it. Dropping non-path fields sent Pi's write
    // tool `content: undefined` and broke every native mutation.
    const finalParams = replacement ? { ...params, ...replacement } : params;
    return originalExecute(toolCallId, finalParams, signal, onUpdate);
  };
  return tool;
}

/**
 * Common precheck for READ access on a path. Returns params with the
 * realpath-resolved absolute path injected (so downstream ops work on the
 * same path the policy validated).
 *
 * @returns {Promise<object>} New params with `path` resolved
 * @throws {SandboxViolationError | Error}
 */
/**
 * The wire obligation for one assessed path. Native prompts are the only
 * prompts that may persist as a PATH grant, so they offer the durable scopes
 * and the concrete file/folder targets (#587 Phase C2).
 */
function obligationOf(assessment) {
  return toWireObligations(
    [
      {
        capability: assessment.capability,
        presentedPath: assessment.presented,
        resolvedPath: assessment.resolved,
        kind: assessment.kind,
      },
    ],
    { scopes: OFFERED_PATH_SCOPES },
  )[0];
}

async function readPrecheck(rawPath, {
  policy,
  promptBridge,
  accessMode,
  pathGrants = [],
  log,
  label,
  pathField = 'path',
  toolCallId = null,
}) {
  if (!rawPath) return undefined;
  // Relative paths resolve against the containment root (never process.cwd);
  // symlink hops resolve; a nonexistent leaf resolves through its ancestor.
  const assessment = assessPathAccess({
    rawPath,
    capability: 'read',
    policy,
    containmentRoot: policy.fileRoot,
    pathGrants,
  });
  const { resolved } = assessment;

  // 1. Hard floor — before the profile, never promptable.
  if (assessment.decision === 'deny') {
    log(`[pi-sandbox/fs] ${label}: HARD-BLOCKED protected credential path`);
    throw new Error(`[${label}] protected credential path`);
  }
  if (accessMode === 'unrestricted') {
    return { [pathField]: resolved };
  }
  // 2. Containment root or a built-in / user allow root (symlink-walked).
  if (assessment.decision === 'allow') {
    if (assessment.reason === 'builtin_root') {
      log(`[pi-sandbox/fs] ${label}: path ${resolved} under allow root ${assessment.allowedRoot} — no prompt`);
    }
    return { [pathField]: resolved };
  }
  // 3. Policy miss (in-root but unlisted, or outside every root): PROMPT for
  //    an invocation-scoped approval instead of failing with "switch to
  //    Unrestricted" (#587 Phase C, B8/D2). Background sessions carry the
  //    no-user bridge and deny here without ever creating a prompt.
  const decision = await promptBridge.promptRead(resolved, assessment.reason, {
    toolCallId,
    obligation: obligationOf(assessment),
  });
  if (!decision.allowed) {
    throw new Error(`[${label}] read denied by policy: ${resolved}`);
  }
  return { [pathField]: resolved };
}

/**
 * Common precheck for WRITE access.
 *
 * @throws {Error} Hard-blocks throw with clear reason. Policy-miss prompts user.
 */
async function writePrecheck(rawPath, {
  policy,
  promptBridge,
  accessMode,
  pathGrants = [],
  log,
  label,
  pathField = 'path',
  toolCallId = null,
}) {
  if (!rawPath) return undefined;
  const assessment = assessPathAccess({
    rawPath,
    capability: 'write',
    policy,
    containmentRoot: policy.fileRoot,
    pathGrants,
  });
  const { resolved } = assessment;

  // 1. denyWrite / secret floor — a hard block in EVERY profile. The user is
  //    never offered the choice to bypass it.
  if (assessment.decision === 'deny') {
    log(`[pi-sandbox/fs] ${label}: HARD-BLOCKED ${resolved} (${assessment.reason})`);
    throw new Error(`[${label}] ${assessment.reason}: ${resolved}`);
  }
  if (accessMode === 'unrestricted') {
    return { [pathField]: resolved };
  }
  // 2. Containment root, or a built-in root — vault, OS temp, Desktop,
  //    Documents, Downloads (D2) — symlink-walked from that root.
  if (assessment.decision === 'allow') {
    if (assessment.reason === 'builtin_root') {
      log(`[pi-sandbox/fs] ${label}: path ${resolved} under allow root ${assessment.allowedRoot} — no prompt`);
    }
    return { [pathField]: resolved };
  }
  // 3. Outside every root (or an unlisted in-root path): PROMPT with
  //    Allow once (#587 Phase C, B8/D2) instead of the old
  //    "Switch to Unrestricted" error. No user → deny, never hang.
  const decision = await promptBridge.promptWrite(resolved, assessment.reason, {
    toolCallId,
    obligation: obligationOf(assessment),
  });
  if (!decision.allowed) {
    throw new Error(`[${label}] write denied by policy: ${resolved}`);
  }
  return { [pathField]: resolved };
}

// ============================================================================
// Per-tool wrappers — each extracts the path from that tool's param schema
// ============================================================================

function wrapReadTool(tool, ctx) {
  return wrapTool(tool, async (params, toolCallId) => {
    return readPrecheck(params.path, { ...ctx, label: 'read', toolCallId });
  });
}

function wrapWriteTool(tool, ctx) {
  return wrapTool(tool, async (params, toolCallId) => {
    return writePrecheck(params.path, { ...ctx, label: 'write', toolCallId });
  });
}

function wrapEditTool(tool, ctx) {
  // Edit reads AND writes the same path. Write permission is strictly
  // stronger than read — if writePrecheck passes, the path is valid to both
  // read and write. Only running writePrecheck avoids the double-prompt UX
  // problem where a user gets two consecutive dialogs for the same file.
  return wrapTool(tool, async (params, toolCallId) => {
    return writePrecheck(params.path, { ...ctx, label: 'edit', toolCallId });
  });
}

function wrapGrepTool(tool, ctx) {
  // Grep's schema uses `path` for search root. Policy check is directory-scope —
  // we validate the root is readable, then trust grep's internal file iteration.
  return wrapTool(tool, async (params, toolCallId) => {
    const root = params.path || ctx.policy.fileRoot;
    const result = await readPrecheck(root, { ...ctx, label: 'grep', pathField: 'path', toolCallId });
    // grep-specific: preserve all other params (pattern, output_mode, etc.)
    if (result) return { ...params, path: result.path };
    return undefined;
  });
}

function wrapFindTool(tool, ctx) {
  return wrapTool(tool, async (params, toolCallId) => {
    const root = params.path || ctx.policy.fileRoot;
    const result = await readPrecheck(root, { ...ctx, label: 'find', pathField: 'path', toolCallId });
    if (result) return { ...params, path: result.path };
    return undefined;
  });
}

function wrapLsTool(tool, ctx) {
  return wrapTool(tool, async (params, toolCallId) => {
    const target = params.path || ctx.policy.fileRoot;
    const result = await readPrecheck(target, { ...ctx, label: 'ls', pathField: 'path', toolCallId });
    if (result) return { ...params, path: result.path };
    return undefined;
  });
}
