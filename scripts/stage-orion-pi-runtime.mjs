#!/usr/bin/env node
// Deterministic staging of canonical Orion resources into the
// @orion/pi-runtime package (Spec 4 / mega-plan Task 6 Step 3, brief M14).
//
// Sources (and ONLY these — never widen staging to the prompts/ root:
// prompts/.claude.json, projects/, session-env/, context/, agent-memory/
// can exist in user/shipped trees, and prompts/settings.json stays
// host-read via loadHooksConfig):
//
//   prompts/skills/<dir>/**       -> generated/skills/<dir>/**   (dirs with SKILL.md only)
//   prompts/system/*.md           -> generated/system/           (OPAQUE payload — Contract 2)
//   prompts/system-reminders/*.md -> generated/system-reminders/ (OPAQUE payload — Contract 2)
//   prompts/agents/**             -> generated/agents/           (full folder-per-agent tree)
//   prompts/prompt-templates/**   -> generated/prompt-templates/ (ONLY canonical Pi
//                                    prompt-template source; currently absent — when it
//                                    exists the target manifest gains pi.prompts)
//
// Contract 7 (self-authenticating staging): generated/manifest.json is the
// bytewise-sorted canonical inventory {path, bytes, mode, sha256} of every
// payload/provenance file, EXCLUDING itself and manifest.sha256;
// generated/manifest.sha256 holds the detached lowercase SHA-256 of the
// exact manifest.json bytes plus one trailing newline. The manifest never
// hashes itself.
//
// Provenance: generated/build-provenance.json carries sourceCommit from
// ORION_BUILD_SOURCE_COMMIT (release CI exports github.sha) or the literal
// "development-unattested" for ordinary dev builds. Production bundle
// verification rejects development-unattested (canary --require-attested).
//
// Hazard guards: fails on duplicate normalized paths, case-fold
// collisions, non-regular entries, symlinks escaping a canonical source
// root, and skill directories without SKILL.md.
//
// Style mirrors scripts/migrate-bundled-agents.mjs: buildPlan/applyPlan
// split, atomic tempfile+rename writes, named exports, --dry-run.
//
// Usage:
//   node scripts/stage-orion-pi-runtime.mjs             # stage
//   node scripts/stage-orion-pi-runtime.mjs --dry-run   # print plan, no writes
//   node scripts/stage-orion-pi-runtime.mjs --source-root <p> --package-root <p>

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs'
import { createHash, randomUUID } from 'crypto'
import { dirname, join, posix, resolve, sep } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const DEFAULT_SOURCE_ROOT = resolve(__dirname, '..')
const DEFAULT_PACKAGE_ROOT = resolve(
  __dirname,
  '..',
  'src-tauri',
  'sidecar',
  'orion-pi-runtime',
)

/** Directory names defensively excluded from every walk. */
const EXCLUDED_DIR_NAMES = new Set(['node_modules', '.venv'])

// ---------------------------------------------------------------------------
// CLI parsing
// ---------------------------------------------------------------------------

export function parseArgs(argv) {
  const args = {
    dryRun: false,
    sourceRoot: DEFAULT_SOURCE_ROOT,
    packageRoot: DEFAULT_PACKAGE_ROOT,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--dry-run') args.dryRun = true
    else if (a === '--source-root') args.sourceRoot = resolve(argv[++i] ?? '')
    else if (a === '--package-root') args.packageRoot = resolve(argv[++i] ?? '')
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: stage-orion-pi-runtime.mjs [--dry-run] [--source-root <path>] [--package-root <path>]',
      )
      process.exit(0)
    } else throw new Error(`unknown argument: ${a}`)
  }
  return args
}

// ---------------------------------------------------------------------------
// Hazard guards
// ---------------------------------------------------------------------------

/**
 * Fail on duplicate normalized paths or case-fold collisions.
 * @param {string[]} paths - posix-style destination-relative paths
 */
export function assertNoPathCollisions(paths) {
  const seen = new Set()
  const seenFolded = new Map()
  for (const p of paths) {
    const normalized = posix.normalize(p)
    if (seen.has(normalized)) {
      throw new Error(`stage-orion-pi-runtime: duplicate normalized path "${normalized}"`)
    }
    seen.add(normalized)
    const folded = normalized.toLowerCase()
    const prior = seenFolded.get(folded)
    if (prior !== undefined && prior !== normalized) {
      throw new Error(
        `stage-orion-pi-runtime: case-fold collision between "${prior}" and "${normalized}" — would corrupt on case-insensitive filesystems`,
      )
    }
    seenFolded.set(folded, normalized)
  }
}

/**
 * Classify a directory entry with symlink/non-regular guards.
 * Symlinks are allowed only when their real path stays under
 * `canonicalRoot` — the canonical source SUBTREE being staged
 * (prompts/skills, prompts/system, prompts/system-reminders,
 * prompts/agents, or prompts/prompt-templates), NOT the repo root: a
 * committed symlink like prompts/system/x.md -> ../settings.json (or
 * -> ../../.env.bundle) resolves inside the repo but would exfiltrate
 * host-only config or secrets into generated/.
 *
 * @returns {'file'|'dir'} for the effective entry type
 */
function classifyEntry(absPath, canonicalRoot) {
  const st = lstatSync(absPath)
  if (st.isSymbolicLink()) {
    const real = realpathSync(absPath)
    const rootReal = realpathSync(canonicalRoot)
    if (real !== rootReal && !real.startsWith(rootReal + sep)) {
      throw new Error(
        `stage-orion-pi-runtime: symlink escapes its canonical source subtree (${canonicalRoot}): ${absPath} -> ${real}`,
      )
    }
    const target = statSync(absPath)
    if (target.isFile()) return 'file'
    if (target.isDirectory()) return 'dir'
    throw new Error(`stage-orion-pi-runtime: non-regular symlink target: ${absPath}`)
  }
  if (st.isFile()) return 'file'
  if (st.isDirectory()) return 'dir'
  throw new Error(`stage-orion-pi-runtime: non-regular entry: ${absPath}`)
}

// ---------------------------------------------------------------------------
// Plan building
// ---------------------------------------------------------------------------

/** Recursively collect files under `dir` into the plan. */
function collectTree(dir, destPrefix, canonicalRoot, files) {
  for (const name of readdirSync(dir).sort()) {
    if (EXCLUDED_DIR_NAMES.has(name)) continue
    const abs = join(dir, name)
    const kind = classifyEntry(abs, canonicalRoot)
    const destRel = posix.join(destPrefix, name)
    if (kind === 'dir') {
      collectTree(abs, destRel, canonicalRoot, files)
    } else {
      files.push({ sourceAbs: abs, destRel })
    }
  }
}

/**
 * Build the deterministic staging plan (no writes).
 *
 * @param {object} [options]
 * @param {string} [options.sourceRoot]
 * @param {string} [options.packageRoot]
 * @param {string} [options.sourceCommit] - overrides ORION_BUILD_SOURCE_COMMIT
 */
export function buildStagePlan(options = {}) {
  const sourceRoot = resolve(options.sourceRoot ?? DEFAULT_SOURCE_ROOT)
  const packageRoot = resolve(options.packageRoot ?? DEFAULT_PACKAGE_ROOT)
  const promptsRoot = join(sourceRoot, 'prompts')
  const files = []

  // 1. Skills — DIRECTORIES only; each must contain SKILL.md; top-level
  //    files (README.md, skill-rules.json, .gitignore, ...) never stage.
  const skillsDir = join(promptsRoot, 'skills')
  if (existsSync(skillsDir)) {
    for (const name of readdirSync(skillsDir).sort()) {
      if (EXCLUDED_DIR_NAMES.has(name)) continue
      const abs = join(skillsDir, name)
      if (classifyEntry(abs, skillsDir) !== 'dir') continue
      if (!existsSync(join(abs, 'SKILL.md'))) {
        throw new Error(
          `stage-orion-pi-runtime: skill directory without SKILL.md: ${abs}`,
        )
      }
      collectTree(abs, posix.join('skills', name), skillsDir, files)
    }
  }

  // 2+3. Opaque system payloads (Contract 2: NEVER Pi prompt templates).
  for (const [dirName, destPrefix] of [
    ['system', 'system'],
    ['system-reminders', 'system-reminders'],
  ]) {
    const dir = join(promptsRoot, dirName)
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir).sort()) {
      if (!name.endsWith('.md')) continue
      const abs = join(dir, name)
      if (classifyEntry(abs, dir) !== 'file') continue
      files.push({ sourceAbs: abs, destRel: posix.join(destPrefix, name) })
    }
  }

  // 4. Complete folder-per-agent tree.
  const agentsDir = join(promptsRoot, 'agents')
  if (existsSync(agentsDir)) {
    collectTree(agentsDir, 'agents', agentsDir, files)
  }

  // 5. Prompt templates — ONLY prompts/prompt-templates/ may ever be a
  //    canonical Pi prompt-template source (Contract 2). Never infer
  //    templates from design-templates, system, system-reminders, tasks,
  //    skills, or arbitrary Markdown.
  const promptTemplatesDir = join(promptsRoot, 'prompt-templates')
  let hasPromptTemplates = false
  if (existsSync(promptTemplatesDir) && readdirSync(promptTemplatesDir).length > 0) {
    hasPromptTemplates = true
    collectTree(promptTemplatesDir, 'prompt-templates', promptTemplatesDir, files)
  }

  const destPaths = files.map((f) => f.destRel)
  assertNoPathCollisions([...destPaths, 'build-provenance.json'])

  const sourceCommit =
    options.sourceCommit ??
    process.env.ORION_BUILD_SOURCE_COMMIT ??
    'development-unattested'

  return { sourceRoot, packageRoot, files, hasPromptTemplates, sourceCommit }
}

// ---------------------------------------------------------------------------
// Plan application
// ---------------------------------------------------------------------------

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** Atomic write: tempfile + rename (migrate-bundled-agents pattern). */
function writeFileAtomic(destAbs, content, mode) {
  mkdirSync(dirname(destAbs), { recursive: true })
  const tmp = join(dirname(destAbs), `.stage-tmp-${randomUUID()}`)
  writeFileSync(tmp, content, mode !== undefined ? { mode } : undefined)
  renameSync(tmp, destAbs)
}

/**
 * Apply the plan: remove ONLY <packageRoot>/generated, copy every payload,
 * write provenance + canonical manifest + detached sha256.
 */
export function applyStagePlan(plan, { dryRun = false, log = console.log } = {}) {
  const generatedDir = join(plan.packageRoot, 'generated')
  if (dryRun) {
    log(
      `[stage-orion-pi-runtime] DRY RUN: would stage ${plan.files.length} file(s) into ${generatedDir} (sourceCommit=${plan.sourceCommit})`,
    )
    return { generatedDir, staged: 0, dryRun: true }
  }

  rmSync(generatedDir, { recursive: true, force: true })
  mkdirSync(generatedDir, { recursive: true })

  const entries = []
  for (const file of plan.files) {
    const content = readFileSync(file.sourceAbs)
    const mode = statSync(file.sourceAbs).mode & 0o777
    writeFileAtomic(join(generatedDir, ...file.destRel.split('/')), content, mode)
    entries.push({
      path: file.destRel,
      bytes: content.length,
      mode: mode.toString(8),
      sha256: sha256Hex(content),
    })
  }

  // Provenance rides the manifest like every other payload (deterministic:
  // no timestamps).
  const provenanceBytes = Buffer.from(
    `${JSON.stringify({ schemaVersion: 1, sourceCommit: plan.sourceCommit }, null, 2)}\n`,
    'utf8',
  )
  writeFileAtomic(join(generatedDir, 'build-provenance.json'), provenanceBytes, 0o644)
  entries.push({
    path: 'build-provenance.json',
    bytes: provenanceBytes.length,
    mode: '644',
    sha256: sha256Hex(provenanceBytes),
  })

  // Canonical manifest: bytewise-sorted by path; excludes itself and its
  // detached hash (Contract 7).
  entries.sort((a, b) =>
    Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')),
  )
  const manifestBytes = Buffer.from(
    `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`,
    'utf8',
  )
  writeFileAtomic(join(generatedDir, 'manifest.json'), manifestBytes, 0o644)
  writeFileAtomic(
    join(generatedDir, 'manifest.sha256'),
    `${sha256Hex(manifestBytes)}\n`,
    0o644,
  )

  // Fixture-only: a real canonical prompt-template source declares
  // pi.prompts on the TARGET manifest. The committed production manifest is
  // never rewritten (the production tree has no prompt-template source).
  const packageJsonPath = join(plan.packageRoot, 'package.json')
  if (plan.hasPromptTemplates && existsSync(packageJsonPath)) {
    const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
    manifest.pi = { ...(manifest.pi || {}), prompts: ['./generated/prompt-templates'] }
    writeFileAtomic(packageJsonPath, `${JSON.stringify(manifest, null, 2)}\n`, 0o644)
  }

  return { generatedDir, staged: entries.length, dryRun: false }
}

/** Build + apply in one call. */
export function stageOrionPiRuntime(options = {}) {
  const plan = buildStagePlan(options)
  return applyStagePlan(plan, { dryRun: options.dryRun, log: options.log })
}

// ---------------------------------------------------------------------------
// CLI entry
// ---------------------------------------------------------------------------

const isMain =
  process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))

if (isMain) {
  const args = parseArgs(process.argv.slice(2))
  const plan = buildStagePlan(args)
  const result = applyStagePlan(plan, { dryRun: args.dryRun })
  if (!result.dryRun) {
    console.log(
      `[stage-orion-pi-runtime] staged ${result.staged} file(s) into ${result.generatedDir} (sourceCommit=${plan.sourceCommit})`,
    )
  }
}
