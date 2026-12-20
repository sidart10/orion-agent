/**
 * CanonicalPathPolicy (#587 Phase C, D7) — the ONE local-filesystem
 * containment seam.
 *
 * Every route that reasons about a local path (native Read/Write/Edit
 * wrappers, the named-MCP middleware, canUseTool, the `mcp` proxy gate)
 * uses these helpers so the same call gets the same containment answer:
 *
 *   - relative inputs resolve against the AUTHORITATIVE containment root,
 *     never the sidecar process cwd;
 *   - existing paths resolve every symlink hop; a nonexistent write leaf
 *     resolves through its longest existing ancestor and keeps the leaf;
 *   - containment is sibling-prefix safe (`/repo` vs `/repo-backup`) and a
 *     symlink planted inside a root that points outside it is "outside";
 *   - hard floors and deny-write rules win over every root.
 *
 * Decisions here are ADVISORY containment (pre-prompt canonicalization). The
 * bound-ticket / no-follow execution step (D7 second half) is not
 * implemented; it is #587 Phase C3.
 *
 * @module engine/pi-sandbox/canonical-path-policy
 */

import path from 'path';
import os from 'os';
import { existsSync, statSync } from 'fs';
import {
  checkAllowedRead,
  expandTilde,
  isAllowedWrite,
  realpathSyncSafe,
  SandboxViolationError,
  walkSegmentsForSymlinks,
} from './path-policy.mjs';
import { collectPathArguments } from '../../permissions/hard-floor.mjs';

export const PATH_CAPABILITIES = Object.freeze(['read', 'write', 'delete']);

/**
 * Persistence scopes a NATIVE path prompt may offer (D2). Phase C2: durable,
 * operation-bound path grants exist, so a native Read/Write/Edit prompt may
 * be persisted for the project or globally; Rust derives the exact
 * file/folder target from the pending record and never from renderer text.
 *
 * MCP tool prompts are TOOL prompts (only a tool rule can satisfy them) and
 * are never brokered through a path grant, so their obligations stay
 * `once`-only on the wire — see `toWireObligations`.
 */
export const OFFERED_PATH_SCOPES = Object.freeze(['once', 'project', 'global']);

/** Grant targets a durable path prompt may name (`PermissionScope.target`). */
export const PATH_GRANT_TARGETS = Object.freeze(['file', 'directory']);

/**
 * Sibling-prefix-safe containment on two ALREADY-canonical paths — no
 * filesystem access. Grant roots are stored canonical (Rust persists the
 * sidecar's own resolved path or its parent), so a grant root later replaced
 * by a symlink simply stops matching instead of being followed.
 */
function isWithinLexicalRoot(resolved, root) {
  if (!resolved || !root) return false;
  const rel = path.relative(root, resolved);
  if (rel === '' || rel === '.') return true;
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

/**
 * #587 Phase C2: the first active path grant covering `resolved` for EXACTLY
 * `capability` (a write grant is never a read grant). A file grant matches
 * the identical canonical path; a directory grant matches the directory
 * itself and its direct children, or any descendant when recursive. The
 * comparison is lexical on canonical paths (no-follow): a planted symlink can
 * only change `resolved`, never widen the grant.
 *
 * @param {string} resolved - canonical absolute path
 * @param {'read'|'write'|'delete'} capability
 * @param {Array<{resourcePath:string, capability:string, kind:string, recursive:boolean}>} pathGrants
 * @returns {object | null}
 */
export function findMatchingPathGrant(resolved, capability, pathGrants) {
  if (!Array.isArray(pathGrants) || pathGrants.length === 0) return null;
  for (const grant of pathGrants) {
    if (!grant || grant.capability !== capability || typeof grant.resourcePath !== 'string') continue;
    if (grant.kind === 'file') {
      if (grant.resourcePath === resolved) return grant;
      continue;
    }
    if (grant.kind !== 'directory') continue;
    if (!isWithinLexicalRoot(resolved, grant.resourcePath)) continue;
    if (grant.recursive) return grant;
    const rel = path.relative(grant.resourcePath, resolved);
    if (rel === '' || !rel.includes(path.sep)) return grant; // the dir itself or a direct child
  }
  return null;
}

/**
 * Operation classification for an MCP/custom tool name. The vocabulary is
 * explicit on BOTH ends and matched on whole name TOKENS (snake_case,
 * kebab-case and camelCase all split). Destructive/move stems also retain
 * substring matching so compound names cannot downgrade delete to write.
 * Read verbs remain token-only — `cat` must not match `frobnicate`. Precedence: destroy > move > mutate > read. A name
 * with no recognised verb is classified as `write` (a mutation) so a READ
 * grant can never contain it — the containment answer for an unrecognised
 * verb is exactly what it was before grants existed.
 */
const DELETE_VERBS = new Set(['delete', 'del', 'remove', 'unlink', 'rmdir', 'rm', 'trash', 'truncate', 'wipe', 'purge', 'erase', 'destroy', 'drop', 'clear']);
const MOVE_VERBS = new Set(['move', 'mv', 'rename']);
const WRITE_VERBS = new Set(['write', 'edit', 'create', 'update', 'save', 'put', 'upload', 'copy', 'cp', 'append', 'touch', 'mkdir', 'patch', 'replace', 'overwrite', 'insert', 'modify', 'apply', 'set', 'chmod', 'chown', 'link', 'symlink', 'add', 'make', 'generate', 'compress', 'extract', 'unzip', 'zip']);
const READ_VERBS = new Set(['read', 'get', 'list', 'ls', 'search', 'find', 'stat', 'info', 'exists', 'glob', 'grep', 'cat', 'view', 'show', 'head', 'tail', 'open', 'load', 'fetch', 'describe', 'count', 'check', 'dir', 'tree', 'preview', 'peek', 'watch', 'hash', 'size', 'lookup', 'query', 'scan', 'browse', 'resolve', 'diff', 'compare', 'metadata', 'meta']);

function nameTokens(toolName) {
  return String(toolName || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const DELETE_LIKE = { test: (name) => /(?:delete|remove|unlink|rmdir|trash)/i.test(name) || nameTokens(name).some((t) => DELETE_VERBS.has(t)) };
const MOVE_LIKE = { test: (name) => /(?:move|rename)/i.test(name) || nameTokens(name).some((t) => MOVE_VERBS.has(t)) };
const WRITE_LIKE = { test: (name) => nameTokens(name).some((t) => WRITE_VERBS.has(t)) };
const READ_LIKE = { test: (name) => nameTokens(name).some((t) => READ_VERBS.has(t)) };

/**
 * Resolve a raw (possibly relative, possibly tilde) path to its canonical
 * absolute form against `containmentRoot`.
 *
 * @param {string} rawPath
 * @param {{ containmentRoot?: string | null }} [options]
 * @returns {{ presented: string, resolved: string }}
 */
export function resolveCanonicalPath(rawPath, { containmentRoot = null } = {}) {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new SandboxViolationError(String(rawPath), containmentRoot || '', 'invalid path');
  }
  const expanded = expandTilde(rawPath);
  const absolute = path.isAbsolute(expanded)
    ? expanded
    : path.resolve(containmentRoot ? expandTilde(containmentRoot) : process.cwd(), expanded);
  return { presented: rawPath, resolved: realpathSyncSafe(absolute) };
}

/**
 * Sibling-prefix-safe containment on already-canonical paths.
 *
 * @param {string} resolved - canonical absolute path
 * @param {string} root - root (canonicalized here)
 * @returns {boolean}
 */
export function isWithinRoot(resolved, root) {
  if (!resolved || !root) return false;
  const absRoot = realpathSyncSafe(root);
  const rel = path.relative(absRoot, resolved);
  if (rel === '' || rel === '.') return true;
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}

/**
 * First directory-scope entry of an allow list that contains `resolved`,
 * or null. Wildcard patterns are not roots.
 *
 * @param {string} resolved
 * @param {string[] | undefined} allowList
 * @returns {string | null}
 */
export function findContainingRoot(resolved, allowList) {
  for (const entry of allowList || []) {
    if (typeof entry !== 'string' || entry.includes('*') || entry.includes('?')) continue;
    let absEntry;
    try {
      absEntry = realpathSyncSafe(entry);
    } catch {
      continue;
    }
    if (isWithinRoot(resolved, absEntry)) return absEntry;
  }
  return null;
}

function symlinkEscapes(resolved, root) {
  try {
    walkSegmentsForSymlinks(resolved, root);
    return null;
  } catch (err) {
    if (err instanceof SandboxViolationError) return err.reason;
    return 'symlink walk failed';
  }
}

/**
 * Assess one local-filesystem obligation.
 *
 * Order (non-negotiable, plan §1): hard floor → deny-write → containment root
 * (with symlink walk) → built-in / user allow roots (with symlink walk) →
 * prompt. `decision` is 'allow' | 'deny' | 'prompt'; `containment` is
 * 'inside' | 'outside' relative to `containmentRoot`.
 *
 * @param {object} params
 * @param {string} params.rawPath
 * @param {'read'|'write'|'delete'} params.capability
 * @param {{ fileRoot?: string, filesystem?: object }} params.policy
 * @param {string} [params.containmentRoot] - defaults to policy.fileRoot
 * @param {Array<object>} [params.pathGrants] - active operation-bound grants
 *   from the trusted RunPolicyContext (#587 Phase C2); consulted AFTER the
 *   built-in roots and BEFORE prompting, never above a floor or deny.
 * @returns {{
 *   presented: string, resolved: string, capability: string,
 *   decision: 'allow'|'deny'|'prompt', reason: string,
 *   hardFloor: boolean, containment: 'inside'|'outside', allowedRoot: string|null
 * }}
 */
export function assessPathAccess({ rawPath, capability, policy, containmentRoot, pathGrants = [] }) {
  if (!PATH_CAPABILITIES.includes(capability)) {
    throw new Error(`assessPathAccess: unknown capability ${capability}`);
  }
  const root = containmentRoot || policy?.fileRoot || null;
  const fs = policy?.filesystem || {};
  const { presented, resolved } = resolveCanonicalPath(rawPath, { containmentRoot: root });
  const base = { presented, resolved, capability, kind: resourceKind(resolved), hardFloor: false, allowedRoot: null };

  // 1. Hard floors / deny-write — before anything else, and never promptable.
  if (capability === 'read') {
    const check = checkAllowedRead(resolved, fs);
    if (check.hardBlocked) {
      return { ...base, decision: 'deny', reason: 'protected credential path', hardFloor: true, containment: 'outside' };
    }
  } else {
    const check = isAllowedWrite(resolved, fs);
    if (check.hardBlocked) {
      return { ...base, decision: 'deny', reason: check.reason || 'path matches denyWrite (hard-blocked)', hardFloor: true, containment: 'outside' };
    }
  }

  // 2. Containment root (symlink-walked). Inside → still subject to the
  //    allow lists. Only the trusted project binding becomes a project root;
  //    an unlisted in-root path falls through to saved grants before prompting.
  const allowList = capability === 'read' ? fs.allowRead : fs.allowWrite;
  const listed = capability === 'read'
    ? checkAllowedRead(resolved, fs).allowed
    : isAllowedWrite(resolved, fs).allowed;

  let containment = 'outside';
  if (root && isWithinRoot(resolved, root)) {
    const escape = symlinkEscapes(resolved, root);
    if (!escape) {
      if (listed) return { ...base, decision: 'allow', reason: 'containment_root', containment: 'inside', allowedRoot: realpathSyncSafe(root) };
      containment = 'inside';
    }
    // A symlink inside the root pointing outside — treat as outside.
  }

  // 3. Built-in / user allow roots (Desktop, Documents, Downloads, temp…) —
  //    symlink-walked from the matching root so a planted link cannot escape.
  if (containment === 'outside') {
    const containing = findContainingRoot(resolved, allowList);
    if (containing) {
      const escape = symlinkEscapes(resolved, containing);
      if (!escape) {
        return { ...base, decision: 'allow', reason: 'builtin_root', containment: 'outside', allowedRoot: containing };
      }
      return { ...base, decision: 'prompt', reason: escape, containment: 'outside' };
    }
  }

  // 3.5 (#587 Phase C2). A durable, operation-bound path grant the user made
  //     from an earlier prompt — exact capability, matched lexically on the
  //     canonical path (no-follow), then symlink-walked from the granted
  //     directory so a link planted after the grant cannot escape it.
  const grant = findMatchingPathGrant(resolved, capability, pathGrants);
  if (grant) {
    const grantRoot = grant.kind === 'directory' ? grant.resourcePath : path.dirname(grant.resourcePath);
    const escape = symlinkEscapes(resolved, grantRoot);
    if (!escape) {
      return { ...base, decision: 'allow', reason: 'path_grant', containment, allowedRoot: grantRoot };
    }
    return { ...base, decision: 'prompt', reason: escape, containment };
  }

  // 4. Nothing covers it → conscious approval (D2): once, or a durable grant
  //    for this file / its folder.
  if (containment === 'inside') {
    return { ...base, decision: 'prompt', reason: `path not in ${capability === 'read' ? 'allowRead' : 'allowWrite'}`, containment };
  }
  return { ...base, decision: 'prompt', reason: 'path outside the Sandboxed access roots', containment };
}

/**
 * `file` | `directory` for a canonical path, read at assess time (the path
 * is already symlink-free, so a plain stat is a no-follow answer). A
 * nonexistent leaf is a file about to be created.
 */
export function resourceKind(resolved) {
  try {
    if (existsSync(resolved) && statSync(resolved).isDirectory()) return 'directory';
  } catch {
    // unreadable → treat as a file leaf
  }
  return 'file';
}

let cachedHome = null;
function canonicalHome() {
  if (cachedHome === null) {
    try {
      cachedHome = realpathSyncSafe(os.homedir());
    } catch {
      cachedHome = '';
    }
  }
  return cachedHome;
}

/**
 * Folders a durable grant may never name as its root: the home directory
 * itself, its ancestors and any filesystem root. Built-in roots never include the home dir
 * (B9), and one click must not turn it into a recursive grant either.
 */
export function isForbiddenGrantRoot(directory) {
  if (!directory) return true;
  const parsed = path.parse(directory);
  if (parsed.root === directory) return true;
  const home = canonicalHome();
  const relativeHome = home ? path.relative(directory, home) : null;
  return relativeHome !== null && (relativeHome === '' ||
    (relativeHome !== '..' && !relativeHome.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeHome)));
}

/**
 * The grant targets the runtime OFFERS for one obligation (#587 C2): a file
 * may be granted as itself or through its folder (unless that folder is the
 * home dir / a root); a directory is only ever granted as itself.
 *
 * @param {{ resolvedPath: string, kind?: string }} obligation
 * @returns {string[]}
 */
export function offeredGrantTargets(obligation) {
  const kind = obligation.kind || resourceKind(obligation.resolvedPath);
  if (kind === 'directory') {
    return isForbiddenGrantRoot(obligation.resolvedPath) ? [] : ['directory'];
  }
  const parent = path.dirname(obligation.resolvedPath);
  return isForbiddenGrantRoot(parent) ? ['file'] : ['file', 'directory'];
}

export function capabilityFor(toolName, role) {
  const name = String(toolName || '');
  if (role === 'destination') return 'write';
  if (role === 'source') return MOVE_LIKE.test(name) || DELETE_LIKE.test(name) ? 'delete' : 'read';
  if (DELETE_LIKE.test(name)) return 'delete';
  if (WRITE_LIKE.test(name) || MOVE_LIKE.test(name)) return 'write';
  if (READ_LIKE.test(name)) return 'read';
  // Unknown verb: assume a mutation. A read grant never contains it.
  return 'write';
}

/**
 * Enumerate EVERY local-filesystem obligation a tool invocation declares
 * (copy = source read + destination write; move/rename = source read +
 * source delete + destination write). Unknown keys yield nothing — a tool
 * with no recognized path argument has no obligations.
 *
 * @param {string} toolName
 * @param {object} input
 * @param {{ containmentRoot?: string | null }} [options]
 * @returns {Array<{ capability: string, role: string, presentedPath: string, resolvedPath: string }>}
 */
export function enumerateResourceObligations(toolName, input, { containmentRoot = null } = {}) {
  const obligations = [];
  for (const { value, role } of collectPathArguments(input)) {
    let resolved;
    try {
      resolved = resolveCanonicalPath(value, { containmentRoot }).resolved;
    } catch {
      continue;
    }
    const capability = capabilityFor(toolName, role);
    const kind = resourceKind(resolved);
    obligations.push({ capability, role, presentedPath: value, resolvedPath: resolved, kind });
    if (role === 'source' && capability === 'delete') {
      // A move reads the source before it deletes it.
      obligations.push({ capability: 'read', role, presentedPath: value, resolvedPath: resolved, kind });
    }
  }
  return obligations;
}

/**
 * Uniform containment answer for a set of obligations.
 *
 * Effective containment = the containment root PLUS matching path grants
 * (#587 Phase C2, plan §1 step 5): an obligation is contained when it lies
 * within the root, or when an active grant covers it for exactly that
 * capability.
 *
 * @param {ReturnType<typeof enumerateResourceObligations>} obligations
 * @param {string | null | undefined} containmentRoot
 * @param {{ pathGrants?: Array<object> }} [options]
 * @returns {'inside'|'outside'|'not_applicable'}
 */
export function containmentForObligations(obligations, containmentRoot, { pathGrants = [] } = {}) {
  if (!obligations || obligations.length === 0) return 'not_applicable';
  const contained = (o) =>
    (containmentRoot && isWithinRoot(o.resolvedPath, containmentRoot)) ||
    findMatchingPathGrant(o.resolvedPath, o.capability, pathGrants) !== null;
  return obligations.every(contained) ? 'inside' : 'outside';
}

/**
 * Wire shape for the permissionRequest event (additive `resourceObligations`).
 *
 * Each entry carries the capability, the presented and canonical paths, the
 * resource `kind` the runtime observed, the persistence `scopes` it OFFERS
 * and, when a durable scope is offered, the grant `targets` it offers. The
 * default is `once` only — a TOOL prompt (MCP / custom tool) is satisfied by
 * a tool rule, never by a path grant. Only the native sandbox prompts pass
 * `scopes: OFFERED_PATH_SCOPES`.
 *
 * @param {Array<{capability:string, presentedPath:string, resolvedPath:string, kind?:string}>} obligations
 * @param {{ scopes?: readonly string[] }} [options]
 * @returns {Array<{capability:string, presentedPath:string, resolvedPath:string, kind:string, scopes:string[], targets:string[]}> | null}
 */
export function toWireObligations(obligations, { scopes = ['once'] } = {}) {
  if (!obligations || obligations.length === 0) return null;
  const offered = [...scopes];
  const durable = offered.some((s) => s === 'project' || s === 'global');
  return obligations.map((o) => {
    const kind = o.kind || resourceKind(o.resolvedPath);
    const targets = durable ? offeredGrantTargets({ resolvedPath: o.resolvedPath, kind }) : [];
    // A resource with no grantable target (the home dir itself) is once-only.
    const entryScopes = durable && targets.length === 0 ? ['once'] : offered;
    return {
      capability: o.capability,
      presentedPath: o.presentedPath,
      resolvedPath: o.resolvedPath,
      kind,
      scopes: entryScopes,
      targets,
    };
  });
}
