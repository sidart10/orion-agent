#!/usr/bin/env node
/**
 * Build-time bundle migration: prompts/agents/<slug>.md -> folder structure.
 *
 * Converts each bundled flat-file agent into the unified folder layout
 * consumed by the IMPL-002 folder-aware loader (D11):
 *
 *   prompts/agents/<slug>.md
 *     -> prompts/agents/<slug>/AGENTS.md       (body, frontmatter stripped)
 *     -> prompts/agents/<slug>/config.yaml     (frontmatter as YAML)
 *     -> prompts/agents/.legacy/<slug>.md      (original preserved)
 *
 * Idempotent: re-running is a no-op when a folder with AGENTS.md + config.yaml
 * already exists for a slug. Pass --force to overwrite an existing folder.
 *
 * No hardcoded count. INITIAL_COUNT is whatever the scan finds at run time;
 * verification compares post-migration folder count and .legacy count to the
 * pre-migration scan.
 *
 * Atomic writes: tempfile + rename per OpenClaw workspace.ts pattern (already
 * used by src-tauri/sidecar/agents/loader.mjs::writeFileIfMissing).
 *
 * Usage:
 *   node scripts/migrate-bundled-agents.mjs               # migrate
 *   node scripts/migrate-bundled-agents.mjs --dry-run     # preview, no writes
 *   node scripts/migrate-bundled-agents.mjs --verbose     # log every action
 *   node scripts/migrate-bundled-agents.mjs --force       # overwrite folders
 *   node scripts/migrate-bundled-agents.mjs --dir <path>  # alt agents dir (tests)
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs'
import { basename, dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { stringify as stringifyYaml, parse as parseYaml } from 'yaml'

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = { dryRun: false, verbose: false, force: false, dir: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') args.dryRun = true
    else if (a === '--verbose' || a === '-v') args.verbose = true
    else if (a === '--force') args.force = true
    else if (a === '--dir') args.dir = argv[++i] ?? null
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: migrate-bundled-agents.mjs [--dry-run] [--verbose] [--force] [--dir <path>]',
      )
      process.exit(0)
    }
  }
  return args
}

// ---------------------------------------------------------------------------
// Frontmatter extraction (matches scripts/generate-agent-registry.mjs)
// ---------------------------------------------------------------------------

/**
 * Split a markdown file with leading YAML frontmatter into { data, body }.
 * Returns null when the file has no frontmatter or the YAML is malformed.
 *
 * @param {string} content
 * @returns {{ data: object, body: string } | null}
 */
function splitFrontmatter(content) {
  // Allow optional leading BOM and CRLF/LF endings.
  const normalized = content.replace(/^﻿/, '')
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/)
  if (!match) return null
  let data
  try {
    data = parseYaml(match[1])
  } catch {
    return null
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  return { data, body: match[2] ?? '' }
}

// ---------------------------------------------------------------------------
// Atomic write (tempfile + rename)
// ---------------------------------------------------------------------------

function atomicWrite(filePath, content) {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmp, content, 'utf8')
  renameSync(tmp, filePath)
}

// ---------------------------------------------------------------------------
// Migration logic
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} PlanEntry
 * @property {'migrate'|'skip'|'overwrite'|'error'} action
 * @property {string} slug
 * @property {string} sourceFile
 * @property {string} targetDir
 * @property {string} reason
 */

/**
 * Build the migration plan without performing any writes.
 *
 * @param {string} agentsDir
 * @param {{ force: boolean }} opts
 * @returns {{ plan: PlanEntry[], initialCount: number }}
 */
export function buildPlan(agentsDir, opts = {}) {
  const force = Boolean(opts.force)
  if (!existsSync(agentsDir)) {
    return { plan: [], initialCount: 0 }
  }

  const entries = readdirSync(agentsDir, { withFileTypes: true })
  const mdFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b))

  const plan = []
  for (const file of mdFiles) {
    const slug = file.replace(/\.md$/, '')
    const sourcePath = join(agentsDir, file)
    const targetDir = join(agentsDir, slug)
    const targetAgents = join(targetDir, 'AGENTS.md')
    const targetConfig = join(targetDir, 'config.yaml')

    const folderExists = existsSync(targetDir) && statSync(targetDir).isDirectory()
    const alreadyMigrated =
      folderExists && existsSync(targetAgents) && existsSync(targetConfig)

    if (alreadyMigrated && !force) {
      plan.push({
        action: 'skip',
        slug,
        sourceFile: sourcePath,
        targetDir,
        reason: 'already migrated (folder exists with AGENTS.md + config.yaml)',
      })
      continue
    }

    if (folderExists && !alreadyMigrated && !force) {
      plan.push({
        action: 'error',
        slug,
        sourceFile: sourcePath,
        targetDir,
        reason: 'folder exists but missing AGENTS.md or config.yaml; pass --force to overwrite',
      })
      continue
    }

    plan.push({
      action: alreadyMigrated && force ? 'overwrite' : 'migrate',
      slug,
      sourceFile: sourcePath,
      targetDir,
      reason: alreadyMigrated && force ? '--force' : 'flat .md found',
    })
  }

  return { plan, initialCount: mdFiles.length }
}

/**
 * Apply the migration plan.
 *
 * @param {PlanEntry[]} plan
 * @param {string} agentsDir
 * @param {{ verbose: boolean, force: boolean }} opts
 * @returns {{ migrated: number, skipped: number, errored: number }}
 */
export function applyPlan(plan, agentsDir, opts = {}) {
  const verbose = Boolean(opts.verbose)
  const legacyDir = join(agentsDir, '.legacy')

  let migrated = 0
  let skipped = 0
  let errored = 0

  for (const entry of plan) {
    if (entry.action === 'skip') {
      skipped++
      if (verbose) console.log(`  skip   ${entry.slug}: ${entry.reason}`)
      continue
    }

    if (entry.action === 'error') {
      errored++
      console.error(`  ERROR  ${entry.slug}: ${entry.reason}`)
      continue
    }

    try {
      const raw = readFileSync(entry.sourceFile, 'utf8')
      const split = splitFrontmatter(raw)
      if (!split) {
        errored++
        console.error(
          `  ERROR  ${entry.slug}: missing or malformed YAML frontmatter; skipping`,
        )
        continue
      }
      const { data, body } = split

      // Drop empty/null-valued top-level keys to keep config.yaml clean.
      const cleaned = {}
      for (const [k, v] of Object.entries(data)) {
        if (v === undefined || v === null) continue
        cleaned[k] = v
      }

      // Serialize config.yaml. Block-scalar style for readability of long
      // multi-line description fields. lineWidth: 0 disables auto-wrapping
      // so descriptions stay byte-for-byte equivalent (round-trip safe).
      const yamlText = stringifyYaml(cleaned, { lineWidth: 0 })

      // Body content: AGENTS.md is the body sans frontmatter. Preserve as-is.
      const agentsBody = body

      // Create target dir.
      mkdirSync(entry.targetDir, { recursive: true })

      // If overwriting, remove pre-existing AGENTS.md / config.yaml first so
      // the rename target is clean.
      if (entry.action === 'overwrite') {
        const a = join(entry.targetDir, 'AGENTS.md')
        const c = join(entry.targetDir, 'config.yaml')
        if (existsSync(a)) rmSync(a)
        if (existsSync(c)) rmSync(c)
      }

      atomicWrite(join(entry.targetDir, 'AGENTS.md'), agentsBody)
      atomicWrite(join(entry.targetDir, 'config.yaml'), yamlText)

      // Move original .md into .legacy/. Create .legacy on first use.
      mkdirSync(legacyDir, { recursive: true })
      const legacyTarget = join(legacyDir, basename(entry.sourceFile))
      // If a stale .legacy entry exists from a prior partial run, replace it.
      if (existsSync(legacyTarget)) rmSync(legacyTarget)
      renameSync(entry.sourceFile, legacyTarget)

      migrated++
      if (verbose) console.log(`  ok     ${entry.slug}`)
    } catch (err) {
      errored++
      console.error(`  ERROR  ${entry.slug}: ${err?.message || err}`)
    }
  }

  return { migrated, skipped, errored }
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

/**
 * Count valid agent folders + legacy entries after migration.
 *
 * @param {string} agentsDir
 * @returns {{ folderCount: number, legacyCount: number }}
 */
export function countPostMigration(agentsDir) {
  let folderCount = 0
  let legacyCount = 0

  if (existsSync(agentsDir)) {
    for (const e of readdirSync(agentsDir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      if (e.name === '.legacy') continue
      // Treat any subdirectory as a candidate folder. The loader will only
      // accept those with AGENTS.md + config.yaml; we count strictly to
      // satisfy the verification contract.
      const dir = join(agentsDir, e.name)
      const hasAgents = existsSync(join(dir, 'AGENTS.md'))
      const hasConfig = existsSync(join(dir, 'config.yaml'))
      if (hasAgents && hasConfig) folderCount++
    }
  }

  const legacyDir = join(agentsDir, '.legacy')
  if (existsSync(legacyDir)) {
    for (const e of readdirSync(legacyDir, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith('.md')) legacyCount++
    }
  }

  return { folderCount, legacyCount }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function defaultAgentsDir() {
  const here = dirname(fileURLToPath(import.meta.url))
  return resolve(here, '..', 'prompts', 'agents')
}

/**
 * Run the migration. Returns 0 on success, non-zero on verification failure
 * or any per-entry error.
 *
 * @param {{ dryRun?: boolean, verbose?: boolean, force?: boolean, dir?: string|null }} opts
 * @returns {number} exit code
 */
export function run(opts = {}) {
  const dryRun = Boolean(opts.dryRun)
  const verbose = Boolean(opts.verbose)
  const force = Boolean(opts.force)
  const agentsDir = opts.dir ? resolve(opts.dir) : defaultAgentsDir()

  console.log(`migrate-bundled-agents: ${agentsDir}${dryRun ? ' (dry-run)' : ''}`)
  if (!existsSync(agentsDir)) {
    console.error(`ERROR: agents directory not found: ${agentsDir}`)
    return 1
  }

  // Pre-migration scan -> INITIAL_COUNT.
  const { plan, initialCount } = buildPlan(agentsDir, { force })
  if (initialCount === 0) {
    // No flat .md to migrate. Verify the existing folder layout is consistent
    // (exit 0) since this is the steady-state idempotent case.
    const { folderCount, legacyCount } = countPostMigration(agentsDir)
    console.log(
      `OK: no flat agents to migrate (folders=${folderCount}, legacy=${legacyCount})`,
    )
    return 0
  }

  console.log(
    `Pre-migration scan: ${initialCount} flat .md file${initialCount === 1 ? '' : 's'}`,
  )
  if (verbose || dryRun) {
    for (const e of plan) {
      console.log(`  ${e.action.padEnd(9)} ${e.slug}  (${e.reason})`)
    }
  }

  if (dryRun) {
    const toMigrate = plan.filter((e) => e.action === 'migrate' || e.action === 'overwrite').length
    const toSkip = plan.filter((e) => e.action === 'skip').length
    const toError = plan.filter((e) => e.action === 'error').length
    console.log(
      `Dry-run summary: migrate=${toMigrate}, skip=${toSkip}, error=${toError}`,
    )
    return toError > 0 ? 1 : 0
  }

  const { migrated, skipped, errored } = applyPlan(plan, agentsDir, { verbose, force })
  console.log(
    `Apply summary: migrated=${migrated}, skipped=${skipped}, errored=${errored}`,
  )

  // Per-slug verification: every slug we planned to migrate or skip must end
  // with a valid folder (AGENTS.md + config.yaml). Every slug we planned to
  // migrate (i.e. that started as a flat .md) must also have a .legacy entry.
  // This is stricter than counting totals and tolerates pre-existing
  // folders/legacy entries from prior runs.
  const legacyDir = join(agentsDir, '.legacy')
  let missingFolder = 0
  let missingLegacy = 0
  for (const e of plan) {
    if (e.action === 'error') continue
    const dir = join(agentsDir, e.slug)
    if (
      !existsSync(join(dir, 'AGENTS.md')) ||
      !existsSync(join(dir, 'config.yaml'))
    ) {
      missingFolder++
    }
    if (e.action === 'migrate' || e.action === 'overwrite') {
      if (!existsSync(join(legacyDir, `${e.slug}.md`))) missingLegacy++
    }
  }

  const { folderCount, legacyCount } = countPostMigration(agentsDir)
  const ok = errored === 0 && missingFolder === 0 && missingLegacy === 0

  if (!ok) {
    console.error(
      `FAIL: verification failed (initial=${initialCount}, folders=${folderCount}, legacy=${legacyCount}, errored=${errored}, missingFolder=${missingFolder}, missingLegacy=${missingLegacy})`,
    )
    return 1
  }

  // Maintain the existing user-facing message: when initialCount entries
  // were planned for migration AND the on-disk totals match, print the
  // expected "OK: migrated <N> agents" line so the verification command
  // in the task JSON sees the canonical success output.
  if (
    folderCount === initialCount &&
    legacyCount === initialCount &&
    plan.every((e) => e.action === 'migrate' || e.action === 'overwrite')
  ) {
    console.log(`OK: migrated ${initialCount} agents`)
  } else {
    console.log(
      `OK: ${migrated} migrated, ${skipped} skipped (folders=${folderCount}, legacy=${legacyCount})`,
    )
  }
  return 0
}

// CLI entry: only invoke when run directly (allow import in tests).
const invokedDirectly =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])

if (invokedDirectly) {
  const args = parseArgs(process.argv.slice(2))
  process.exit(run(args))
}
