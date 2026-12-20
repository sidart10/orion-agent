#!/usr/bin/env node
/**
 * Tauri version-pairing check.
 *
 * `npx tauri build` hard-fails unless the Rust `tauri` crate and the npm
 * `@tauri-apps/api` package share the same major.minor. Regular CI never runs
 * `tauri build`, so a split pairing (e.g. dependabot bumping only one side —
 * the exact failure that broke the v0.1.35 release after PR #559 bumped
 * @tauri-apps/api alone) surfaces only at release time.
 *
 * This script fails PRs instead:
 *   1. src-tauri/Cargo.lock `tauri` version  <->  package.json @tauri-apps/api
 *      must share major.minor (this is what `tauri build` checks).
 *   2. package.json @tauri-apps/api must stay an exact pin (no ^ / ~), so npm
 *      resolution can't drift it.
 *   3. src-tauri/Cargo.toml `tauri` requirement must be tilde-pinned (~X.Y),
 *      so `cargo update` can't drift the crate to a new minor.
 *   4. package-lock.json must agree with package.json for @tauri-apps/api.
 *   5. Warns (non-fatal) if @tauri-apps/cli resolves to a different minor.
 *
 * Usage: node scripts/check-tauri-pairing.mjs   (run from repo root)
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const read = (rel) => readFileSync(join(root, rel), 'utf8');
const majorMinor = (v) => v.split('.').slice(0, 2).join('.');

const errors = [];
const warnings = [];

// --- 1. Locked Rust crate version (what `tauri build` actually compares) ---
const cargoLock = read('src-tauri/Cargo.lock');
const lockMatch = cargoLock.match(/name = "tauri"\nversion = "([^"]+)"/);
if (!lockMatch) {
  console.error('FATAL: could not find the `tauri` package in src-tauri/Cargo.lock');
  process.exit(1);
}
const crateVersion = lockMatch[1];

// --- 2. npm @tauri-apps/api pin ---
const pkg = JSON.parse(read('package.json'));
const apiRange = pkg.dependencies?.['@tauri-apps/api'];
if (!apiRange) {
  console.error('FATAL: @tauri-apps/api missing from package.json dependencies');
  process.exit(1);
}
if (!/^\d+\.\d+\.\d+$/.test(apiRange)) {
  errors.push(
    `@tauri-apps/api must be an EXACT pin in package.json (found "${apiRange}"). ` +
      'A range lets npm drift the minor away from the Rust tauri crate.'
  );
}
const apiVersion = apiRange.replace(/^[~^]/, '');

// --- 3. Cargo.toml requirement must be tilde-pinned to a minor ---
const cargoToml = read('src-tauri/Cargo.toml');
const reqMatches = [...cargoToml.matchAll(/^tauri = \{ version = "([^"]+)"/gm)];
if (reqMatches.length === 0) {
  console.error('FATAL: could not find the `tauri` requirement in src-tauri/Cargo.toml');
  process.exit(1);
}
for (const [, req] of reqMatches) {
  if (!/^~\d+\.\d+/.test(req) && !/^=\d+\.\d+\.\d+$/.test(req)) {
    errors.push(
      `src-tauri/Cargo.toml pins tauri as "${req}" — use a tilde requirement (e.g. "~2.10") ` +
        'so `cargo update` cannot drift the crate to a minor @tauri-apps/api is not pinned to.'
    );
  }
}

// --- The pairing itself ---
if (majorMinor(crateVersion) !== majorMinor(apiVersion)) {
  errors.push(
    `Tauri version pairing SPLIT: Rust tauri crate is ${crateVersion} (Cargo.lock) but ` +
      `@tauri-apps/api is ${apiVersion} (package.json). \`tauri build\` requires matching ` +
      'major.minor — bump both sides together.'
  );
}

// --- 4. package-lock agreement ---
try {
  const lock = JSON.parse(read('package-lock.json'));
  const lockedApi = lock.packages?.['node_modules/@tauri-apps/api']?.version;
  if (lockedApi && lockedApi !== apiVersion) {
    errors.push(
      `package-lock.json resolves @tauri-apps/api to ${lockedApi} but package.json pins ${apiVersion} — run npm install.`
    );
  }
  // --- 5. CLI minor (advisory only) ---
  const lockedCli = lock.packages?.['node_modules/@tauri-apps/cli']?.version;
  if (lockedCli && majorMinor(lockedCli) !== majorMinor(crateVersion)) {
    warnings.push(
      `@tauri-apps/cli resolves to ${lockedCli}, a different minor than the tauri crate (${crateVersion}). ` +
        'Not fatal, but keep the CLI on the same minor when doing coordinated upgrades.'
    );
  }
} catch {
  warnings.push('package-lock.json not readable — skipped lockfile agreement check.');
}

for (const w of warnings) console.warn(`WARN: ${w}`);
if (errors.length) {
  for (const e of errors) console.error(`ERROR: ${e}`);
  process.exit(1);
}
console.log(
  `OK: tauri crate ${crateVersion} <-> @tauri-apps/api ${apiVersion} share minor ${majorMinor(crateVersion)}.`
);
