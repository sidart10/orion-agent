#!/usr/bin/env node
/**
 * check-node-version.mjs — warn-only .nvmrc drift check.
 *
 * Problem: the repo pins Node 22 (.nvmrc) because better-sqlite3's native
 * binary is built for Node 22's ABI, and newer shells (Node 26) surface
 * Next-internal DEP-class warnings (e.g. DEP0205) that read like regressions.
 * Silent version drift makes both classes of noise confusing.
 *
 * Fix: on dev start, compare the shell's Node major against .nvmrc and print
 * ONE warn line when they differ. Warn-only — this NEVER blocks.
 *
 * SAFETY: mirrors clear-stale-next.mjs — never throws (a predev failure would
 * block dev); missing or non-numeric .nvmrc (e.g. "lts/*") is silent; every
 * path exits 0 so the build always proceeds.
 *
 * Wired via package.json `predev` + `pretauri:dev`. On `tauri:dev` it runs
 * TWICE (once via pretauri:dev, once via beforeDevCommand → `npm run dev` →
 * predev) — accepted duplication, same as clear-stale-next.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const TAG = '[check-node-version]';

function expectedMajor() {
  try {
    const raw = readFileSync(resolve(process.cwd(), '.nvmrc'), 'utf8').trim();
    const m = raw.match(/^v?(\d+)/);
    return m ? Number(m[1]) : null; // "lts/*" and friends → null (silent)
  } catch {
    return null; // missing/unreadable .nvmrc — silent
  }
}

function currentMajor() {
  const m = process.version.match(/^v(\d+)/);
  return m ? Number(m[1]) : null;
}

try {
  const expected = expectedMajor();
  const actual = currentMajor();
  if (expected !== null && actual !== null && expected !== actual) {
    console.warn(
      `${TAG} shell Node v${actual} ≠ .nvmrc v${expected} — dev runs fine, but native-ABI tests and DEP-class warnings differ; run \`nvm use\``,
    );
  }
} catch {
  // Absolutely never block dev startup.
}
process.exit(0);
