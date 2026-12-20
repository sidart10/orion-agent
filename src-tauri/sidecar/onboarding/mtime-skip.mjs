/**
 * mtime-skip predicate + copyWithSkip helper — preserves user edits across
 * re-installs of Orion's agent/skill packs.
 *
 * Contract (IMPL-008, Amendment 01 fix #6):
 *   - If destination file is newer than source file → user edited it → SKIP.
 *   - If destination file is older or missing → Orion source is newer → copy.
 *
 * The `copyWithSkip` helper encapsulates the pattern used by both the agent
 * and skill pack installers: check `shouldSkip`, either record a
 * `SKIPPED:<path>` sentinel in `report.errors` OR `mkdir -p` the parent dir
 * and copy the file. Every skip increments `report.skipped`; every copy
 * increments `report.count`.
 *
 * Why mtime (and not size / hash)?
 *   - Cheap (single `stat` call per file)
 *   - Robust: user edits always bump mtime; Orion-upgrade installs always
 *     bump source mtime (git checkout refreshes it).
 *   - HFS+ has 1-second precision; APFS has 1-nanosecond precision. Both
 *     are adequate — real-world installs and user edits are seconds+ apart.
 */

import { stat, mkdir, copyFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Return true iff `destPath` exists AND its mtime is strictly newer than
 * `srcPath`'s mtime (i.e., the user edited the destination after our last
 * install). Returns false when:
 *   - `destPath` does not exist (first install).
 *   - `destPath` is older than or equal to `srcPath` (Orion source is
 *     newer — safe to overwrite).
 *
 * Uses `stat` (follows symlinks) deliberately — if the repo uses symlinks
 * we want the target file's mtime, because that's what the user would
 * actually edit.
 *
 * @param {string} srcPath  Orion pack source file (e.g., prompts/agents/foo.md)
 * @param {string} destPath User-visible install location (e.g., ~/.claude/agents/orion/foo.md)
 * @returns {Promise<boolean>}
 */
export async function shouldSkip(srcPath, destPath) {
  let destStat;
  try {
    destStat = await stat(destPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return false;
    throw err;
  }
  const srcStat = await stat(srcPath);
  return destStat.mtimeMs > srcStat.mtimeMs;
}

/**
 * Copy `srcPath` → `destPath` with the mtime-skip predicate applied.
 * Mutates `report` in place.
 *
 * On skip: pushes `SKIPPED:<destPath>` into `report.errors` and increments
 * `report.skipped`. On overwrite (or first install): creates parent dir
 * recursively, copies the file, and increments `report.count`.
 *
 * Real errors (e.g., EACCES) bubble up and must be caught by the caller
 * (installers catch them and convert to plain-string entries in
 * `report.errors` WITHOUT the `SKIPPED:` prefix — the UI uses the prefix
 * as a sentinel to distinguish "preserved" from "failed").
 *
 * @param {string} srcPath
 * @param {string} destPath
 * @param {{ count: number, skipped: number, errors: string[] }} report
 */
export async function copyWithSkip(srcPath, destPath, report) {
  if (await shouldSkip(srcPath, destPath)) {
    report.errors.push(`SKIPPED:${destPath}`);
    report.skipped += 1;
    return;
  }
  await mkdir(dirname(destPath), { recursive: true });
  await copyFile(srcPath, destPath);
  report.count += 1;
}
