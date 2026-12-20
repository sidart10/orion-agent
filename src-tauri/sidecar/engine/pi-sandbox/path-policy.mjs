/**
 * Path Policy — In-Process File Tool Intercepts
 *
 * Pure Node.js path-matching + traversal detection. Runs BEFORE Pi's file
 * tools (Read/Write/Edit/Grep/Find/Ls) execute. The OS sandbox can't protect
 * these because they run directly in the sidecar Node.js process, not as
 * subprocesses. This module is the only boundary for in-process file access.
 *
 * Ported from OpenClaw's sandbox-paths.ts + pi-sandbox's path matching, with
 * Orion-specific policy shape.
 *
 * Security properties enforced:
 *   - Path traversal detection (rel starts with '..' or is absolute)
 *   - Symlink-aware walk: every path segment resolved; symlinks escaping
 *     the root are rejected even if the final target looks contained
 *   - denyWrite ALWAYS wins over allowWrite (no prompt, no override)
 *   - Non-existent paths resolve via longest-existing-ancestor (for Write
 *     tool creating new files under an allowed dir)
 *
 * @module engine/pi-sandbox/path-policy
 */

import { realpathSync, lstatSync, existsSync } from 'fs';
import { homedir } from 'os';
import path from 'path';

/**
 * Thrown when a path violates policy. Carries the original path, the policy
 * root, and a human-readable reason for logging + UI display.
 */
export class SandboxViolationError extends Error {
  constructor(filePath, root, reason) {
    super(`Sandbox violation: ${reason} (path=${filePath}, root=${root})`);
    this.name = 'SandboxViolationError';
    this.filePath = filePath;
    this.root = root;
    this.reason = reason;
  }
}

/**
 * Expand leading `~` to the user's home directory. Does NOT expand env vars
 * (those are outside our trust boundary — an LLM-supplied `$HOME` should not
 * silently become the user's real home).
 *
 * @param {string} p
 * @returns {string}
 */
export function expandTilde(p) {
  if (!p || typeof p !== 'string') return p;
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return path.join(homedir(), p.slice(2));
  return p;
}

/**
 * Resolve a path to its real (symlink-followed) absolute form, tolerating
 * non-existent leaf segments so that Write tool creating a new file under
 * `~/Orion/vaults/uid/Projects/foo/new.md` still resolves correctly via the
 * existing parent directory.
 *
 * Algorithm: walk the path from left to right, realpath() each existing
 * ancestor; for the non-existent tail, just path.join() it on.
 *
 * @param {string} p - Path to resolve
 * @returns {string} Absolute real-path form
 */
export function realpathSyncSafe(p) {
  const abs = path.resolve(expandTilde(p));
  if (existsSync(abs)) {
    try {
      return realpathSync(abs);
    } catch {
      // Race: path was deleted between existsSync and realpath. Fall through.
    }
  }
  // Walk up until we find an existing ancestor, realpath it, join the tail.
  const parts = abs.split(path.sep);
  const tail = [];
  while (parts.length > 1) {
    tail.unshift(parts.pop());
    const candidate = parts.join(path.sep) || path.sep;
    if (existsSync(candidate)) {
      try {
        return path.join(realpathSync(candidate), ...tail);
      } catch {
        // keep walking up
      }
    }
  }
  return abs;
}

/**
 * Walk every segment of an absolute path from root downward; if any segment
 * is a symlink whose target escapes `root`, throw. Protects against a symlink
 * planted inside an allowed root (e.g. `vault/shortcut → /etc`).
 *
 * @param {string} absPath - Already-resolved absolute path
 * @param {string} root - Allowed containing root (absolute)
 * @throws {SandboxViolationError}
 */
export function walkSegmentsForSymlinks(absPath, root) {
  const absRoot = path.resolve(expandTilde(root));
  const initialRelative = path.relative(absRoot, absPath);
  if (
    initialRelative === '..' ||
    initialRelative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(initialRelative)
  ) {
    // Outside root already — caller should have caught this, but be defensive.
    throw new SandboxViolationError(absPath, absRoot, 'resolved path outside root');
  }
  // Walk from root down. Each intermediate segment: if it's a symlink and the
  // symlink resolves outside root, reject.
  const rel = path.relative(absRoot, absPath);
  const segments = rel.split(path.sep).filter(Boolean);
  let current = absRoot;
  for (const seg of segments) {
    current = path.join(current, seg);
    if (!existsSync(current)) return; // non-existent tail — can't be a symlink
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) {
        const resolved = realpathSync(current);
        const resolvedRelative = path.relative(absRoot, resolved);
        if (
          resolvedRelative === '..' ||
          resolvedRelative.startsWith(`..${path.sep}`) ||
          path.isAbsolute(resolvedRelative)
        ) {
          throw new SandboxViolationError(
            absPath,
            absRoot,
            `symlink at ${current} escapes root (→ ${resolved})`,
          );
        }
      }
    } catch (err) {
      if (err instanceof SandboxViolationError) throw err;
      // lstat failed — treat as non-existent and continue
    }
  }
}

/**
 * The primary gate. Resolves `filePath`, verifies it doesn't escape `root`
 * via `..` traversal OR via symlinks. Returns the resolved absolute path
 * that callers should use downstream (never trust the raw input).
 *
 * @param {string} filePath - Raw path supplied by the LLM
 * @param {string} root - Allowed root (absolute or tilde-expanded)
 * @returns {string} Resolved absolute path, guaranteed to be within root
 * @throws {SandboxViolationError}
 */
export function assertSandboxPath(filePath, root) {
  if (!filePath || typeof filePath !== 'string') {
    throw new SandboxViolationError(String(filePath), root, 'invalid path');
  }
  // realpath BOTH sides — macOS redirects /tmp → /private/tmp and /var → /private/var.
  // Without this, a file inside an allowed root appears to escape it.
  const absRoot = realpathSyncSafe(root);
  const resolved = realpathSyncSafe(filePath);
  const rel = path.relative(absRoot, resolved);
  if (rel === '' || rel === '.') return resolved; // path IS the root
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new SandboxViolationError(filePath, absRoot, 'path escapes root');
  }
  walkSegmentsForSymlinks(resolved, absRoot);
  return resolved;
}

/**
 * Glob-like pattern matching for allow/deny lists.
 * Supports:
 *   - `.env`                 — exact segment match at any depth
 *   - `.env.*`               — prefix wildcard for extension
 *   - `*.pem`                — suffix wildcard
 *   - `**\/id_rsa`            — any-depth match
 *   - `/tmp`, `~/Orion`      — prefix match for allow lists (treated as dir scope)
 *
 * Prefix matching: a pattern without wildcards matches if the filePath IS
 * the pattern OR is contained within it (treating it as a directory).
 *
 * @param {string} filePath - Resolved absolute path
 * @param {string[]} patterns - Pattern list
 * @returns {boolean}
 */
export function matchesPattern(filePath, patterns) {
  if (!patterns || patterns.length === 0) return false;
  // Realpath the filePath to resolve macOS /tmp → /private/tmp and follow
  // any symlinks. This mirrors what the sandbox enforcement actually sees.
  const abs = realpathSyncSafe(filePath);
  const basename = path.basename(abs);

  for (const raw of patterns) {
    const pat = expandTilde(raw);

    // No wildcards: two interpretations depending on whether the pattern
    // looks like a path or a bare filename.
    if (!pat.includes('*') && !pat.includes('?')) {
      // Bare filename (no path separators) → match basename at any depth
      if (!pat.includes('/') && !pat.includes(path.sep)) {
        if (basename === pat) return true;
        continue;
      }
      // Path-shaped → directory-scope prefix match. Apply realpath to both
      // sides so macOS's /tmp → /private/tmp redirection works correctly.
      let absPat;
      try { absPat = realpathSyncSafe(pat); } catch { absPat = path.resolve(pat); }
      if (abs === absPat) return true;
      const withSep = absPat.endsWith(path.sep) ? absPat : absPat + path.sep;
      if (abs.startsWith(withSep)) return true;
      continue;
    }

    // Convert glob to regex. Handle **, *, ? separately.
    const regex = globToRegex(pat);

    // Patterns are matched against:
    //   - full absolute path (for patterns like `/tmp/*.log`)
    //   - basename (for patterns like `.env.*`, `*.pem` — which we expect to
    //     match at any depth without the caller writing `**/` each time)
    if (regex.test(abs)) return true;
    if (regex.test(basename)) return true;
  }
  return false;
}

/**
 * Convert a glob pattern to a RegExp. Supports `**`, `*`, `?`.
 * Anchored — patterns must match the full string.
 *
 * @param {string} pattern
 * @returns {RegExp}
 */
function globToRegex(pattern) {
  // Escape regex metachars except our glob chars
  let re = '';
  let i = 0;
  while (i < pattern.length) {
    const c = pattern[i];
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        re += '.*';
        i += 2;
      } else {
        re += '[^/]*';
        i += 1;
      }
    } else if (c === '?') {
      re += '[^/]';
      i += 1;
    } else if (/[.+^$(){}|[\]\\]/.test(c)) {
      re += '\\' + c;
      i += 1;
    } else {
      re += c;
      i += 1;
    }
  }
  return new RegExp('^' + re + '$');
}

/**
 * Check if a path is allowed for READ.
 *
 * Precedence (from pi-sandbox docs):
 *   - Any read is prompted unless the path is already in allowRead
 *   - denyRead is NOT a hard-block; it marks regions as denied by default
 *
 * @param {string} filePath - Resolved absolute path
 * @param {{ allowRead: string[], denyRead: string[] }} policy
 * @returns {boolean}
 */
export function isAllowedRead(filePath, policy) {
  return checkAllowedRead(filePath, policy).allowed;
}

/**
 * Detailed read decision. hardDenyRead is a non-overridable credential floor
 * and therefore precedes ordinary allow roots.
 */
export function checkAllowedRead(filePath, policy) {
  if (matchesPattern(filePath, policy.hardDenyRead || [])) {
    return { allowed: false, hardBlocked: true, reason: 'protected credential path' };
  }
  if (matchesPattern(filePath, policy.allowRead || [])) {
    return { allowed: true, hardBlocked: false };
  }
  // denyRead is informational for prompt defaults — it doesn't hard-block
  return { allowed: false, hardBlocked: false, reason: 'path not in allowRead' };
}

/**
 * Check if a path is allowed for WRITE.
 *
 * Precedence:
 *   - denyWrite ALWAYS wins — hard block, no prompt, no override
 *   - empty allowWrite → no write access at all (return false)
 *
 * @param {string} filePath - Resolved absolute path
 * @param {{ allowWrite: string[], denyWrite: string[] }} policy
 * @returns {{ allowed: boolean, hardBlocked: boolean, reason?: string }}
 */
export function isAllowedWrite(filePath, policy) {
  // Hard block first
  if (
    matchesPattern(filePath, policy.hardDenyWrite || []) ||
    matchesPattern(filePath, policy.denyWrite || [])
  ) {
    return { allowed: false, hardBlocked: true, reason: 'path matches denyWrite (hard-blocked)' };
  }
  if (matchesPattern(filePath, policy.allowWrite || [])) {
    return { allowed: true, hardBlocked: false };
  }
  return { allowed: false, hardBlocked: false, reason: 'path not in allowWrite' };
}
