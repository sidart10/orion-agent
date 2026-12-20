/**
 * Spec 5 (M14) — pi-live-session-cache ownership import-scan gate.
 *
 * PiSessionHost (engine/pi-session-host.mjs) is the ONLY production module
 * allowed to reference engine/pi-live-session-cache.mjs. Every other
 * consumer (sdk-runner shutdown, pi-session-manager conversation delete,
 * credential hot-swap, pi-session first-turn caching) must route through
 * the host's exports (`removeAllPiSessions` / `evictPiSession` /
 * cacheHooks) so cache identity + dispose semantics have one owner.
 *
 * Pattern: native recursive walk + regex, same as pi-no-stream-refs.spec.ts
 * (no rg/grep binary dependency in Vitest's sandbox).
 */

import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';

const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');
const SIDECAR_ROOT = join(REPO_ROOT, 'src-tauri', 'sidecar');

/** Modules allowed to reference the cache (relative to src-tauri/sidecar). */
const ALLOWED = new Set([
  // The cache itself + its type shim.
  'engine/pi-live-session-cache.mjs',
  'engine/pi-live-session-cache.d.mts',
  // THE sole sanctioned production caller (Spec 5 M14).
  'engine/pi-session-host.mjs',
  'engine/pi-session-host.d.mts',
]);

const EXCLUDED_DIRS = new Set(['node_modules', 'wasm', 'dist', 'build']);
const CODE_EXTS = new Set(['.mjs', '.cjs', '.js']);

/**
 * Match actual module references (static import, dynamic import(),
 * require()) — doc comments describing the cache's ownership model are
 * allowed; imports are not.
 */
const IMPORT_PATTERN =
  /(from\s+["'][^"']*pi-live-session-cache[^"']*["'])|(import\(\s*["'][^"']*pi-live-session-cache[^"']*["'])|(require\(\s*["'][^"']*pi-live-session-cache[^"']*["'])/;

function* walk(dir: string): Generator<string> {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (EXCLUDED_DIRS.has(ent.name)) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      yield* walk(full);
    } else if (ent.isFile()) {
      const dot = ent.name.lastIndexOf('.');
      if (dot >= 0 && CODE_EXTS.has(ent.name.slice(dot))) yield full;
    }
  }
}

describe('pi-live-session-cache ownership (Spec 5 M14)', () => {
  it('only engine/pi-session-host.mjs references the live session cache', () => {
    const offenders: string[] = [];
    for (const file of walk(SIDECAR_ROOT)) {
      const rel = relative(SIDECAR_ROOT, file);
      if (ALLOWED.has(rel)) continue;
      let content: string;
      try {
        content = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      if (IMPORT_PATTERN.test(content)) {
        offenders.push(rel);
      }
    }
    expect(
      offenders,
      `pi-live-session-cache may only be referenced by engine/pi-session-host.mjs — ` +
        `route through removeAllPiSessions()/evictPiSession()/cacheHooks instead. Offenders: ${offenders.join(', ')}`,
    ).toEqual([]);
  });
});
