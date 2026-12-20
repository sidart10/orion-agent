#!/usr/bin/env node
/**
 * clear-stale-next.mjs — kill the "stale dev canvas" class of bug for good.
 *
 * Problem: after a branch switch / merge / pull, `next dev` can serve a 2-day-old
 * compiled page from `.next/` instead of rebuilding — so the UI (notably the canvas)
 * renders an OLD version even though the source is correct.
 *
 * Fix: stamp `.next/.built-from-sha` with the git HEAD it was built from. On the next
 * dev start, if HEAD has changed, clear `.next` so Next does a clean compile; if HEAD
 * is unchanged, keep the cache (fast incremental). Same-commit restarts stay fast;
 * cross-commit restarts always rebuild.
 *
 * SAFETY: only ever touches `<cwd>/.next`. Never throws (a predev failure would block
 * dev) — every failure path logs and exits 0 so the build always proceeds.
 *
 * Wired via package.json `predev` + `pretauri:dev`.
 */
import { execFileSync } from 'node:child_process';
import { rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, basename } from 'node:path';

const TAG = '[clear-stale-next]';
const root = process.cwd();
const nextDir = resolve(root, '.next');
const marker = join(nextDir, '.built-from-sha');

function log(msg) {
  console.log(`${TAG} ${msg}`);
}

function currentSha() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    return null; // not a git repo / git unavailable
  }
}

function readMarker() {
  try {
    return existsSync(marker) ? readFileSync(marker, 'utf8').trim() : null;
  } catch {
    return null;
  }
}

function stamp(sha) {
  try {
    mkdirSync(nextDir, { recursive: true });
    writeFileSync(marker, `${sha}\n`, 'utf8');
  } catch (e) {
    log(`warning: could not write marker (${e.message})`);
  }
}

function main() {
  const sha = currentSha();
  if (!sha) {
    log('no git HEAD available — skipping cache check, proceeding');
    return;
  }

  // Hard safety: never operate on anything that isn't literally a ".next" dir under cwd.
  if (basename(nextDir) !== '.next') {
    log('refusing to operate on non-.next path — skipping');
    return;
  }

  const cacheExists = existsSync(nextDir);
  const built = cacheExists ? readMarker() : null;

  if (cacheExists && built === sha) {
    log(`.next is current (${sha.slice(0, 8)}) — keeping incremental cache`);
    return;
  }

  if (cacheExists) {
    log(
      `.next built from ${built ? built.slice(0, 8) : 'unknown'} but HEAD is ${sha.slice(0, 8)} — clearing stale cache`,
    );
    try {
      rmSync(nextDir, { recursive: true, force: true });
    } catch (e) {
      log(`warning: failed to remove .next (${e.message}) — proceeding anyway`);
      // Still try to (re)stamp below so we don't loop on every start.
    }
  } else {
    log('no .next cache — fresh build');
  }

  // Record the SHA this build will be attributed to (creates .next if needed; Next
  // builds its own files alongside this marker, which it ignores).
  stamp(sha);
}

try {
  main();
} catch (e) {
  // Absolutely never block dev startup.
  console.log(`${TAG} unexpected error (${e?.message ?? e}) — proceeding`);
}
process.exit(0);
