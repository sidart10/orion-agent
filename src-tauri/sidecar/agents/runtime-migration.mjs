/**
 * Runtime auto-migration for legacy user vault agents.
 *
 * Part of WFS-agent-folder-unification IMPL-009 (D11).
 *
 * Converts legacy flat-`.md` agents in the LEGACY vault path
 *   <vault>/.orion/agents/<slug>.md
 * to the canonical folder layout (D3):
 *   <vault>/agents/<slug>/AGENTS.md       (body, frontmatter stripped)
 *   <vault>/agents/<slug>/config.yaml     (frontmatter as YAML)
 *
 * Originals are archived (NOT deleted) under
 *   <vault>/.orion/agents/.archived-pre-migration/<ISO>/<slug>.md
 *
 * Pre-migration safety net: full snapshot copy at
 *   <vault>/.orion/agents/.backup-<ISO>/
 *
 * Idempotency: a single marker file
 *   <vault>/.orion/agents/.migrated
 * prevents re-runs. The marker is written ONLY after a successful migration
 * (or when guard 3 short-circuits because the user already has folder agents).
 * On any error mid-migration the backup is left in place and the marker is
 * NOT written, so the next boot retries.
 *
 * Dry-run: ORION_AGENT_MIGRATION_DRY_RUN=1 prints the plan and writes nothing.
 *
 * Frontmatter splitting + atomic write logic is duplicated from
 * `scripts/migrate-bundled-agents.mjs` (IMPL-008) intentionally — that script
 * works in a single directory (build-time), whereas the runtime path moves
 * files BETWEEN directories (.orion/agents/ → agents/). The shared OpenClaw
 * patterns (splitFrontmatter, atomic tempfile rename, drop empty config keys,
 * yaml lineWidth: 0) are kept byte-equivalent.
 *
 * @module agents/runtime-migration
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

// ---------------------------------------------------------------------------
// Frontmatter split (mirrors scripts/migrate-bundled-agents.mjs::splitFrontmatter)
// ---------------------------------------------------------------------------

function splitFrontmatter(content) {
  const normalized = content.replace(/^﻿/, "");
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) return null;
  let data;
  try {
    data = parseYaml(match[1]);
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  return { data, body: match[2] ?? "" };
}

// ---------------------------------------------------------------------------
// Atomic write (tempfile + rename per OpenClaw workspace.ts pattern)
// ---------------------------------------------------------------------------

function atomicWrite(filePath, content) {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, content, "utf8");
  renameSync(tmp, filePath);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isoStamp() {
  // Filesystem-safe ISO-ish timestamp: 2026-04-29T13-22-05-123Z.
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function legacyAgentsDir(vaultRoot) {
  return join(vaultRoot, ".orion", "agents");
}

function canonicalAgentsDir(vaultRoot) {
  return join(vaultRoot, "agents");
}

function listLegacyMdFiles(legacyDir) {
  if (!existsSync(legacyDir)) return [];
  let entries;
  try {
    entries = readdirSync(legacyDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isFile() && e.name.endsWith(".md") && !e.name.startsWith("."))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

function canonicalDirHasFolderAgents(canonicalDir) {
  if (!existsSync(canonicalDir)) return false;
  let entries;
  try {
    entries = readdirSync(canonicalDir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".")) continue;
    const slugDir = join(canonicalDir, entry.name);
    if (existsSync(join(slugDir, "AGENTS.md"))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} RuntimeMigrationResult
 * @property {number} migrated  - Slugs converted to folder layout
 * @property {number} skipped   - 0 unless a guard short-circuited
 * @property {string|null} backupDir - Absolute path of the backup snapshot, if created
 * @property {string|null} archiveDir - Absolute path of the archive dir, if originals were moved
 * @property {string} reason   - Short status string ('disabled'|'no_vault'|'no_legacy'|'marker_present'|'canonical_populated'|'dry_run'|'migrated'|'error')
 * @property {Error|undefined} error - Set when migration aborted mid-flight
 */

/**
 * Run the runtime migration for the supplied vault root.
 *
 * @param {string|null|undefined} vaultRoot
 * @param {object} [options]
 * @param {boolean} [options.dryRun] - Print plan, write nothing. Defaults to env ORION_AGENT_MIGRATION_DRY_RUN === '1'.
 * @param {(msg: string) => void} [options.log]
 * @returns {Promise<RuntimeMigrationResult>}
 */
export async function runMigration(vaultRoot, options = {}) {
  const log = typeof options.log === "function" ? options.log : () => {};
  const dryRun =
    options.dryRun === true ||
    (options.dryRun === undefined &&
      process.env.ORION_AGENT_MIGRATION_DRY_RUN === "1");

  // Escape hatch — disable migration entirely.
  if (process.env.ORION_AGENT_MIGRATION_DISABLED === "1") {
    log("[agents-migrate] disabled via ORION_AGENT_MIGRATION_DISABLED=1");
    return { migrated: 0, skipped: 0, backupDir: null, archiveDir: null, reason: "disabled" };
  }

  // Guard 1: vaultRoot must exist.
  if (!vaultRoot || typeof vaultRoot !== "string" || !existsSync(vaultRoot)) {
    log(`[agents-migrate] no vault root — skipping (got: ${String(vaultRoot)})`);
    return { migrated: 0, skipped: 0, backupDir: null, archiveDir: null, reason: "no_vault" };
  }

  const legacyDir = legacyAgentsDir(vaultRoot);
  const canonicalDir = canonicalAgentsDir(vaultRoot);
  const markerPath = join(legacyDir, ".migrated");

  // Guard 2: marker file present → already done.
  if (existsSync(markerPath)) {
    log(`[agents-migrate] marker present at ${markerPath} — already migrated`);
    return { migrated: 0, skipped: 0, backupDir: null, archiveDir: null, reason: "marker_present" };
  }

  // Detect legacy files BEFORE checking canonical, so guard 3 can write a marker
  // even when there is no legacy work to do (avoids re-checking next boot).
  const legacyFiles = listLegacyMdFiles(legacyDir);

  // Guard 3: canonical dir already has folder agents → user is on the new layout.
  // Skip migration but write the marker so we don't re-check forever. (Only writes
  // a marker if the legacy dir at least exists — otherwise there's nothing to mark.)
  if (canonicalDirHasFolderAgents(canonicalDir)) {
    log(
      `[agents-migrate] canonical ${canonicalDir} already populated with folder agents — skipping (writing marker)`,
    );
    if (!dryRun && existsSync(legacyDir)) {
      try {
        writeMarker(markerPath, {
          reason: "canonical_populated",
          legacyCount: legacyFiles.length,
          backupDir: null,
        });
      } catch (err) {
        log(`[agents-migrate] WARN: failed to write marker: ${err?.message ?? err}`);
      }
    }
    return {
      migrated: 0,
      skipped: legacyFiles.length,
      backupDir: null,
      archiveDir: null,
      reason: "canonical_populated",
    };
  }

  // No legacy `.md` files — nothing to do. Write marker so future boots are fast.
  if (legacyFiles.length === 0) {
    log(`[agents-migrate] no legacy .md files in ${legacyDir} — skipping`);
    if (!dryRun && existsSync(legacyDir)) {
      try {
        writeMarker(markerPath, { reason: "no_legacy", legacyCount: 0, backupDir: null });
      } catch (err) {
        log(`[agents-migrate] WARN: failed to write marker: ${err?.message ?? err}`);
      }
    }
    return { migrated: 0, skipped: 0, backupDir: null, archiveDir: null, reason: "no_legacy" };
  }

  log(
    `[agents-migrate] vault=${vaultRoot} legacy=${legacyDir} canonical=${canonicalDir} count=${legacyFiles.length}${dryRun ? " (dry-run)" : ""}`,
  );

  // Dry-run: enumerate planned ops and exit.
  if (dryRun) {
    for (const file of legacyFiles) {
      const slug = file.replace(/\.md$/, "");
      log(`[agents-migrate] DRY: ${join(legacyDir, file)} → ${join(canonicalDir, slug)}/{AGENTS.md, config.yaml}`);
    }
    return { migrated: 0, skipped: legacyFiles.length, backupDir: null, archiveDir: null, reason: "dry_run" };
  }

  // Step A: pre-migration backup (file-by-file copy of legacyDir top-level
  // .md files into a sibling .backup-<stamp>/ inside the legacy dir per the
  // IMPL-009 spec). Cannot use cpSync(recursive:true) here because the
  // destination is a subdirectory of the source — Node refuses with
  // "Cannot copy <src> to a subdirectory of self <dst>". We only need the
  // top-level .md files for rollback; nested junk (other .backup-*, etc.)
  // is intentionally skipped.
  const stamp = isoStamp();
  const backupDir = join(legacyDir, `.backup-${stamp}`);
  try {
    mkdirSync(backupDir, { recursive: true });
    for (const file of legacyFiles) {
      copyFileSync(join(legacyDir, file), join(backupDir, file));
    }
  } catch (err) {
    log(`[agents-migrate] ERROR: failed to create backup at ${backupDir}: ${err?.message ?? err}`);
    return {
      migrated: 0,
      skipped: 0,
      backupDir: null,
      archiveDir: null,
      reason: "error",
      error: err instanceof Error ? err : new Error(String(err)),
    };
  }
  log(`[agents-migrate] backup created at ${backupDir} (${legacyFiles.length} files)`);

  // Step B + C: convert each legacy .md, then archive the original.
  // On any error mid-flight: leave backup in place, do NOT write marker.
  mkdirSync(canonicalDir, { recursive: true });
  const archiveDir = join(legacyDir, ".archived-pre-migration", stamp);
  mkdirSync(archiveDir, { recursive: true });

  let migrated = 0;
  for (const file of legacyFiles) {
    const slug = file.replace(/\.md$/, "");
    const sourcePath = join(legacyDir, file);
    const targetDir = join(canonicalDir, slug);
    try {
      // Reject if target already a non-empty agent folder. The user might have
      // partially-migrated by hand. Don't clobber.
      if (
        existsSync(targetDir) &&
        statSync(targetDir).isDirectory() &&
        existsSync(join(targetDir, "AGENTS.md"))
      ) {
        log(`[agents-migrate] WARN: ${targetDir} already exists with AGENTS.md — skipping ${slug}`);
        continue;
      }

      const raw = readFileSync(sourcePath, "utf8");
      const split = splitFrontmatter(raw);
      if (!split) {
        throw new Error(`missing or malformed YAML frontmatter in ${sourcePath}`);
      }
      const { data, body } = split;

      // Drop empty/null top-level keys to keep config.yaml clean (matches IMPL-008).
      const cleaned = {};
      for (const [k, v] of Object.entries(data)) {
        if (v === undefined || v === null) continue;
        cleaned[k] = v;
      }
      const yamlText = stringifyYaml(cleaned, { lineWidth: 0 });

      mkdirSync(targetDir, { recursive: true });
      atomicWrite(join(targetDir, "AGENTS.md"), body);
      atomicWrite(join(targetDir, "config.yaml"), yamlText);

      // Archive original (move, don't delete).
      renameSync(sourcePath, join(archiveDir, file));
      migrated++;
      log(`[agents-migrate] ok ${slug}`);
    } catch (err) {
      log(`[agents-migrate] ERROR ${slug}: ${err?.message ?? err}`);
      return {
        migrated,
        skipped: legacyFiles.length - migrated,
        backupDir,
        archiveDir,
        reason: "error",
        error: err instanceof Error ? err : new Error(String(err)),
      };
    }
  }

  // Step D: write marker (only after every file converted successfully).
  try {
    writeMarker(markerPath, {
      reason: "migrated",
      legacyCount: legacyFiles.length,
      migratedCount: migrated,
      backupDir,
      archiveDir,
    });
  } catch (err) {
    // Marker write failure is non-fatal but logged — next boot will see the
    // canonical dir already populated (Guard 3) and try to write the marker again.
    log(`[agents-migrate] WARN: failed to write marker: ${err?.message ?? err}`);
  }

  log(
    `[agents-migrate] complete migrated=${migrated} backup=${backupDir} archive=${archiveDir}`,
  );
  return { migrated, skipped: 0, backupDir, archiveDir, reason: "migrated" };
}

function writeMarker(markerPath, payload) {
  const meta = {
    migratedAt: new Date().toISOString(),
    ...payload,
  };
  atomicWrite(markerPath, JSON.stringify(meta, null, 2) + "\n");
}
