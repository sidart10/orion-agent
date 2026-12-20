/**
 * Known-folder resolution for the built-in sandbox roots (#587 Phase C, D2 / B9).
 *
 * The Sandboxed profile's default writable roots are the vault, the OS
 * temporary directory, and the user's Desktop / Documents / Downloads —
 * "the personal folders a second-brain workspace needs". Folders are resolved
 * cross-platform, filtered to the ones that EXIST, and never created:
 *   - macOS / Windows: `<home>/Desktop|Documents|Downloads` (the default
 *     profile layout on both).
 *   - Linux: `~/.config/user-dirs.dirs` (XDG_DESKTOP_DIR etc.) when present,
 *     falling back to the same joins.
 * A known folder that resolves to the home directory itself (an XDG setup
 * with no desktop) is dropped — the home root is never a built-in root.
 *
 * All filesystem access is injectable so the policy is testable without a
 * real home directory.
 *
 * @module engine/pi-sandbox/known-folders
 */

import { existsSync, readFileSync, realpathSync } from 'fs';
import { homedir, platform as osPlatform, tmpdir as osTmpdir } from 'os';
import path from 'path';

const XDG_KEYS = Object.freeze({
  DESKTOP: 'desktop',
  DOCUMENTS: 'documents',
  DOWNLOAD: 'downloads',
});

/**
 * Parse the XDG user-dirs file. Only the three folders the sandbox uses.
 * Values are `"$HOME/Foo"` or absolute; anything else is ignored.
 *
 * @param {string} text
 * @param {string} home
 * @returns {{ desktop?: string, documents?: string, downloads?: string }}
 */
export function parseXdgUserDirs(text, home) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const match = line.match(/^\s*XDG_(DESKTOP|DOCUMENTS|DOWNLOAD)_DIR\s*=\s*"?([^"\n]*?)"?\s*$/);
    if (!match) continue;
    const value = match[2].replace(/^\$HOME(?=\/|$)/, home);
    if (!path.isAbsolute(value)) continue;
    out[XDG_KEYS[match[1]]] = path.normalize(value);
  }
  return out;
}

/**
 * @param {object} [deps]
 * @param {string} [deps.home]
 * @param {string} [deps.platform]
 * @param {(p: string) => boolean} [deps.exists]
 * @param {(p: string) => string} [deps.readFile]
 * @returns {{ desktop?: string, documents?: string, downloads?: string }} existing folders only
 */
export function resolveKnownFolders({
  home = homedir(),
  platform = osPlatform(),
  exists = existsSync,
  readFile = (p) => readFileSync(p, 'utf8'),
} = {}) {
  const defaults = {
    desktop: path.join(home, 'Desktop'),
    documents: path.join(home, 'Documents'),
    downloads: path.join(home, 'Downloads'),
  };
  let candidates = defaults;
  if (platform === 'linux') {
    try {
      candidates = { ...defaults, ...parseXdgUserDirs(readFile(path.join(home, '.config', 'user-dirs.dirs')), home) };
    } catch {
      // No XDG file — defaults apply.
    }
  }
  const result = {};
  const normalizedHome = path.normalize(home);
  for (const [key, candidate] of Object.entries(candidates)) {
    if (!candidate || path.normalize(candidate) === normalizedHome) continue;
    if (!exists(candidate)) continue; // missing folders are omitted, never created
    result[key] = candidate;
  }
  return result;
}

/**
 * OS temporary roots. `os.tmpdir()` plus its canonical form (macOS
 * `/var/folders/... → /private/var/folders/...`), plus the classic `/tmp`
 * aliases kept for compatibility with existing policy entries.
 *
 * @param {object} [deps]
 * @returns {string[]}
 */
export function resolveTempRoots({
  platform = osPlatform(),
  tmp = osTmpdir(),
  realpath = realpathSync,
  exists = existsSync,
} = {}) {
  const roots = new Set();
  if (tmp) {
    roots.add(tmp);
    try {
      if (exists(tmp)) roots.add(realpath(tmp));
    } catch {
      // keep the presented form only
    }
  }
  if (platform !== 'win32') {
    roots.add('/tmp');
    if (platform === 'darwin') roots.add('/private/tmp');
  }
  return [...roots];
}

/**
 * The built-in writable roots for the Sandboxed profile (D2): vault, OS temp,
 * and the existing personal folders. Readable roots are a superset.
 *
 * @param {object} params
 * @param {string} params.vault
 * @param {string} [params.home]
 * @param {string} [params.platform]
 * @param {object} [params.deps] - injectable fs/os for tests
 * @returns {{ write: string[], read: string[], knownFolders: Record<string,string> }}
 */
/**
 * The session's project cwd as a Sandboxed read+write root (2026-11 audit,
 * item 3). Returns the canonical (realpath) form, or null when the cwd is
 * not a safe root: relative/empty, the filesystem root, the home dir itself,
 * or any ancestor of it — a project root must never widen Sandboxed to the
 * whole home dir (the same rule the known folders follow). Floors are applied
 * before any root, so a project root never re-allows a credential path.
 *
 * @param {string | null | undefined} cwd
 * @param {{ home?: string, realpath?: (p: string) => string }} [deps]
 * @returns {string | null}
 */
export function resolveProjectRoot(cwd, { home = homedir(), realpath = realpathSync } = {}) {
  if (typeof cwd !== 'string' || cwd.length === 0 || !path.isAbsolute(cwd)) return null;
  let canonical;
  try {
    canonical = path.normalize(realpath(cwd));
  } catch {
    canonical = path.normalize(cwd);
  }
  canonical = canonical.length > 1 ? canonical.replace(/[\\/]+$/, '') : canonical;
  if (canonical === path.parse(canonical).root) return null;
  const normalizedHome = path.normalize(home).replace(/[\\/]+$/, '');
  const rel = path.relative(canonical, normalizedHome);
  // canonical === home, or home lies inside canonical → too broad.
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return null;
  return canonical;
}

export function resolveBuiltInRoots({ vault, home = homedir(), platform = osPlatform(), deps = {} } = {}) {
  const knownFolders = resolveKnownFolders({ home, platform, ...deps });
  const temp = resolveTempRoots({ platform, ...deps });
  const personal = Object.values(knownFolders);
  const write = [vault, ...temp, ...personal].filter(Boolean);
  const read = [
    vault,
    path.join(home, '.config'),
    path.join(home, '.cache'),
    path.join(home, '.local'),
    ...temp,
    ...personal,
  ].filter(Boolean);
  return { write: [...new Set(write)], read: [...new Set(read)], knownFolders };
}
