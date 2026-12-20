/**
 * Tests for the @orion/pi-runtime package contract and
 * scripts/stage-orion-pi-runtime.mjs (Spec 4 / mega-plan Task 6).
 *
 * Package manifest contract (Task 6 Step 1):
 *   - private, keywords ["pi-package"], pi.extensions + pi.skills declared
 *   - NO pi.prompts while the repo has no canonical prompt-template source
 *   - peerDependencies "*" for the two pi packages + typebox (Orion
 *     convention — pi-coding-agent never reads them; extension imports
 *     resolve via jiti alias/virtualModules, not npm peers)
 *   - orionRuntime pins the exact locked Pi runtime versions
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  assertNoPathCollisions,
  buildStagePlan,
  stageOrionPiRuntime,
} from '../../../scripts/stage-orion-pi-runtime.mjs'

const ROOT = resolve(import.meta.dirname, '..', '..', '..')
const SIDECAR_ROOT = join(ROOT, 'src-tauri', 'sidecar')
const PACKAGE_ROOT = join(SIDECAR_ROOT, 'orion-pi-runtime')

function readJson(path: string): Record<string, any> {
  return JSON.parse(readFileSync(path, 'utf8'))
}

const sha256Hex = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex')

describe('@orion/pi-runtime package manifest contract', () => {
  it('is a committed private pi-package', () => {
    const manifest = readJson(join(PACKAGE_ROOT, 'package.json'))
    expect(manifest.name).toBe('@orion/pi-runtime')
    expect(manifest.private).toBe(true)
    expect(manifest.type).toBe('module')
    expect(manifest.keywords).toEqual(['pi-package'])
  })

  it('declares the runtime extension and staged skills under pi, with NO pi.prompts', () => {
    const manifest = readJson(join(PACKAGE_ROOT, 'package.json'))
    expect(manifest.pi).toBeDefined()
    expect(manifest.pi.extensions).toEqual(['./extensions/orion-runtime.mjs'])
    expect(manifest.pi.skills).toEqual(['./generated/skills'])
    // Contract 2: prompts/system + prompts/system-reminders are opaque
    // system-assembly inputs, never Pi prompt templates. The production
    // manifest must omit pi.prompts while prompts/prompt-templates/ is
    // absent/empty (asserted below).
    expect(manifest.pi.prompts).toBeUndefined()
  })

  it('has no canonical Pi prompt-template source in the current tree', () => {
    const promptTemplates = join(ROOT, 'prompts', 'prompt-templates')
    if (existsSync(promptTemplates)) {
      // Absent OR empty are both acceptable; anything else means the
      // manifest + stager must grow a pi.prompts entry in the same change.
      expect(readdirSync(promptTemplates)).toHaveLength(0)
    }
  })

  it('declares loose peers for the pi packages + typebox (Orion convention, not a Pi requirement)', () => {
    const manifest = readJson(join(PACKAGE_ROOT, 'package.json'))
    expect(manifest.peerDependencies).toEqual({
      '@earendil-works/pi-ai': '*',
      '@earendil-works/pi-coding-agent': '*',
      typebox: '*',
    })
  })

  it('pins the exact locked Pi runtime versions in orionRuntime metadata', () => {
    const manifest = readJson(join(PACKAGE_ROOT, 'package.json'))
    const sidecarManifest = readJson(join(SIDECAR_ROOT, 'package.json'))
    expect(manifest.orionRuntime).toBeDefined()
    expect(manifest.orionRuntime.schemaVersion).toBe(1)
    // Locked versions come from the sidecar package.json (exact pins) so a
    // Pi upgrade PR must update the package manifest in the same change.
    expect(manifest.orionRuntime.piAiVersion).toBe(
      sidecarManifest.dependencies['@earendil-works/pi-ai'],
    )
    expect(manifest.orionRuntime.piCodingAgentVersion).toBe(
      sidecarManifest.dependencies['@earendil-works/pi-coding-agent'],
    )
  })
})

// ---------------------------------------------------------------------------
// Staging pipeline (Task 6 Step 3 / brief M14)
// ---------------------------------------------------------------------------

/** Build a minimal synthetic source tree + package root for staging tests. */
function makeFixture(workDir: string, opts: { promptTemplates?: boolean } = {}) {
  const sourceRoot = join(workDir, 'source')
  const packageRoot = join(workDir, 'package')
  const write = (rel: string, content: string) => {
    const abs = join(sourceRoot, rel)
    mkdirSync(resolve(abs, '..'), { recursive: true })
    writeFileSync(abs, content)
  }
  // Canonical sources
  write('prompts/skills/alpha-skill/SKILL.md', '# Alpha skill\n')
  write('prompts/skills/alpha-skill/references/notes.md', 'notes\n')
  write('prompts/skills/beta-skill/SKILL.md', '# Beta skill\n')
  write('prompts/system/orion-core.md', 'OPAQUE SYSTEM FRAGMENT\n')
  write('prompts/system-reminders/canvas-reminder.md', 'REMINDER\n')
  write('prompts/agents/general/AGENTS.md', 'General agent body\n')
  write('prompts/agents/general/config.yaml', 'name: general\n')
  // Top-level non-skill files that must NEVER stage
  write('prompts/skills/README.md', 'not a skill\n')
  write('prompts/skills/skill-rules.json', '{}\n')
  write('prompts/skills/.gitignore', 'x\n')
  // Defensive excludes inside a skill dir
  write('prompts/skills/alpha-skill/node_modules/dep/index.js', 'x\n')
  write('prompts/skills/alpha-skill/.venv/bin/python', 'x\n')
  // prompts-root runtime state that must NEVER stage (never widen staging
  // to the prompts/ root)
  write('prompts/.claude.json', '{}\n')
  write('prompts/projects/session-x/transcript.jsonl', '{}\n')
  write('prompts/context/conv-1.md', 'ctx\n')
  write('prompts/settings.json', '{"hooks":{}}\n')
  write('prompts/design-templates/deck.html', '<html></html>\n')
  if (opts.promptTemplates) {
    write('prompts/prompt-templates/example-template.md', 'TEMPLATE\n')
  }
  mkdirSync(packageRoot, { recursive: true })
  writeFileSync(
    join(packageRoot, 'package.json'),
    JSON.stringify(
      {
        name: '@orion/pi-runtime',
        private: true,
        type: 'module',
        keywords: ['pi-package'],
        pi: { extensions: ['./extensions/orion-runtime.mjs'], skills: ['./generated/skills'] },
      },
      null,
      2,
    ) + '\n',
  )
  return { sourceRoot, packageRoot }
}

describe('stage-orion-pi-runtime staging pipeline', () => {
  let workDir: string

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-stage-'))
  })

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true })
    delete process.env.ORION_BUILD_SOURCE_COMMIT
  })

  it('is deterministic: two runs produce byte-identical manifest.json and manifest.sha256', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    const firstManifest = readFileSync(join(packageRoot, 'generated', 'manifest.json'))
    const firstSha = readFileSync(join(packageRoot, 'generated', 'manifest.sha256'))
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    const secondManifest = readFileSync(join(packageRoot, 'generated', 'manifest.json'))
    const secondSha = readFileSync(join(packageRoot, 'generated', 'manifest.sha256'))
    expect(secondManifest.equals(firstManifest)).toBe(true)
    expect(secondSha.equals(firstSha)).toBe(true)
  })

  it('Contract 7: manifest never hashes itself; detached sha256 authenticates the exact manifest bytes', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    const manifestBytes = readFileSync(join(packageRoot, 'generated', 'manifest.json'))
    const shaFile = readFileSync(join(packageRoot, 'generated', 'manifest.sha256'), 'utf8')
    expect(shaFile).toBe(`${sha256Hex(manifestBytes)}\n`)
    const manifest = JSON.parse(manifestBytes.toString('utf8'))
    const paths = manifest.entries.map((e: any) => e.path)
    expect(paths).not.toContain('manifest.json')
    expect(paths).not.toContain('manifest.sha256')
    expect(paths).toContain('build-provenance.json')
    // Bytewise-sorted canonical order
    const sorted = [...paths].sort((a: string, b: string) =>
      Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')),
    )
    expect(paths).toEqual(sorted)
    // Every entry's recorded bytes + sha256 + mode match the staged payload
    // (mode is an authenticated Contract 7 field, not decoration).
    for (const entry of manifest.entries) {
      const staged = join(packageRoot, 'generated', entry.path)
      const payload = readFileSync(staged)
      expect(payload.length).toBe(entry.bytes)
      expect(sha256Hex(payload)).toBe(entry.sha256)
      expect(typeof entry.mode).toBe('string')
      if (process.platform !== 'win32') {
        expect((statSync(staged).mode & 0o777).toString(8)).toBe(entry.mode)
      }
    }
  })

  it('stages skill DIRECTORIES only and never the prompts/ root runtime state', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    const generated = join(packageRoot, 'generated')
    expect(existsSync(join(generated, 'skills', 'alpha-skill', 'SKILL.md'))).toBe(true)
    expect(existsSync(join(generated, 'skills', 'beta-skill', 'SKILL.md'))).toBe(true)
    // Top-level non-skill files excluded
    expect(existsSync(join(generated, 'skills', 'README.md'))).toBe(false)
    expect(existsSync(join(generated, 'skills', 'skill-rules.json'))).toBe(false)
    expect(existsSync(join(generated, 'skills', '.gitignore'))).toBe(false)
    // Defensive excludes
    expect(existsSync(join(generated, 'skills', 'alpha-skill', 'node_modules'))).toBe(false)
    expect(existsSync(join(generated, 'skills', 'alpha-skill', '.venv'))).toBe(false)
    // prompts-root runtime state and host-read config never staged
    const manifest = readJson(join(generated, 'manifest.json'))
    const paths = manifest.entries.map((e: any) => e.path)
    for (const forbidden of ['.claude.json', 'projects/', 'context/', 'settings.json', 'design-templates/']) {
      expect(paths.some((p: string) => p.includes(forbidden))).toBe(false)
    }
    // Opaque payloads + full agents tree staged
    expect(paths).toContain('system/orion-core.md')
    expect(paths).toContain('system-reminders/canvas-reminder.md')
    expect(paths).toContain('agents/general/AGENTS.md')
    expect(paths).toContain('agents/general/config.yaml')
  })

  it('fails loud on a skill directory without SKILL.md', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    mkdirSync(join(sourceRoot, 'prompts', 'skills', 'broken-skill'), { recursive: true })
    writeFileSync(join(sourceRoot, 'prompts', 'skills', 'broken-skill', 'notes.md'), 'x\n')
    expect(() => stageOrionPiRuntime({ sourceRoot, packageRoot })).toThrowError(
      /SKILL\.md/,
    )
  })

  it('fails loud on a symlink that escapes a canonical source root', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    const outside = join(workDir, 'outside.md')
    writeFileSync(outside, 'outside\n')
    symlinkSync(outside, join(sourceRoot, 'prompts', 'system', 'escape.md'))
    expect(() => stageOrionPiRuntime({ sourceRoot, packageRoot })).toThrowError(
      /symlink/i,
    )
  })

  it('fails loud on a symlink that stays inside the repo but escapes its CANONICAL subtree (secret exfiltration guard)', () => {
    // The escape boundary is the canonical source SUBTREE (prompts/system
    // here), not the repo root — a committed symlink
    // prompts/system/x.md -> ../settings.json resolves inside the repo yet
    // would ship host-only config (or .env.bundle secrets) in generated/.
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    symlinkSync(
      join(sourceRoot, 'prompts', 'settings.json'),
      join(sourceRoot, 'prompts', 'system', 'leak.md'),
    )
    expect(() => stageOrionPiRuntime({ sourceRoot, packageRoot })).toThrowError(
      /symlink/i,
    )
  })

  it('still allows a symlink whose target stays inside the SAME canonical subtree', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    symlinkSync(
      join(sourceRoot, 'prompts', 'system', 'orion-core.md'),
      join(sourceRoot, 'prompts', 'system', 'alias.md'),
    )
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    const manifest = readJson(join(packageRoot, 'generated', 'manifest.json'))
    expect(manifest.entries.map((e: any) => e.path)).toContain('system/alias.md')
  })

  it('fails loud on non-regular entries (fifo)', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    execFileSync('mkfifo', [join(sourceRoot, 'prompts', 'system', 'pipe.md')])
    expect(() => stageOrionPiRuntime({ sourceRoot, packageRoot })).toThrowError(
      /non-regular/i,
    )
  })

  it('rejects duplicate normalized paths and case-fold collisions (checker unit)', () => {
    expect(() =>
      assertNoPathCollisions(['skills/a/SKILL.md', 'skills/a/SKILL.md']),
    ).toThrowError(/duplicate/i)
    expect(() =>
      assertNoPathCollisions(['skills/Alpha/SKILL.md', 'skills/alpha/SKILL.md']),
    ).toThrowError(/case-fold/i)
    expect(() =>
      assertNoPathCollisions(['skills/a/SKILL.md', 'skills/b/SKILL.md']),
    ).not.toThrow()
  })

  it('writes attested provenance from ORION_BUILD_SOURCE_COMMIT, development-unattested otherwise', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    expect(
      readJson(join(packageRoot, 'generated', 'build-provenance.json')).sourceCommit,
    ).toBe('development-unattested')
    process.env.ORION_BUILD_SOURCE_COMMIT = 'abc123def456'
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    expect(
      readJson(join(packageRoot, 'generated', 'build-provenance.json')).sourceCommit,
    ).toBe('abc123def456')
  })

  it('production tree: no prompt-template source → no generated/prompt-templates, package.json untouched (no pi.prompts)', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    const before = readFileSync(join(packageRoot, 'package.json'), 'utf8')
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    expect(existsSync(join(packageRoot, 'generated', 'prompt-templates'))).toBe(false)
    expect(readFileSync(join(packageRoot, 'package.json'), 'utf8')).toBe(before)
    expect(readJson(join(packageRoot, 'package.json')).pi.prompts).toBeUndefined()
  })

  it('fixture tree: a synthetic prompts/prompt-templates source stages exactly once and declares pi.prompts', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir, { promptTemplates: true })
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    const staged = join(packageRoot, 'generated', 'prompt-templates', 'example-template.md')
    expect(existsSync(staged)).toBe(true)
    const manifest = readJson(join(packageRoot, 'generated', 'manifest.json'))
    const templateEntries = manifest.entries.filter((e: any) =>
      e.path.startsWith('prompt-templates/'),
    )
    expect(templateEntries).toHaveLength(1)
    expect(readJson(join(packageRoot, 'package.json')).pi.prompts).toEqual([
      './generated/prompt-templates',
    ])
  })

  it('removes ONLY orion-pi-runtime/generated between runs (committed package files survive)', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    // A stale generated file disappears on restage; committed files survive.
    writeFileSync(join(packageRoot, 'generated', 'stale.md'), 'stale\n')
    stageOrionPiRuntime({ sourceRoot, packageRoot })
    expect(existsSync(join(packageRoot, 'generated', 'stale.md'))).toBe(false)
    expect(existsSync(join(packageRoot, 'package.json'))).toBe(true)
  })

  it('dry-run writes nothing', () => {
    const { sourceRoot, packageRoot } = makeFixture(workDir)
    stageOrionPiRuntime({ sourceRoot, packageRoot, dryRun: true })
    expect(existsSync(join(packageRoot, 'generated'))).toBe(false)
  })

  it('real-tree plan is count-agnostic but non-empty for every canonical source', () => {
    const plan = buildStagePlan({ sourceRoot: ROOT, packageRoot: PACKAGE_ROOT })
    const byPrefix = (prefix: string) =>
      plan.files.filter((f: any) => f.destRel.startsWith(prefix)).length
    expect(byPrefix('skills/')).toBeGreaterThan(0)
    expect(byPrefix('system/')).toBeGreaterThan(0)
    expect(byPrefix('system-reminders/')).toBeGreaterThan(0)
    expect(byPrefix('agents/')).toBeGreaterThan(0)
    expect(byPrefix('prompt-templates/')).toBe(0)
  })
})
