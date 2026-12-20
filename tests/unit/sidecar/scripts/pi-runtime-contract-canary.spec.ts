import { afterEach, describe, expect, it } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(import.meta.dirname, '..', '..', '..', '..')
const SCRIPT = join(ROOT, 'src-tauri', 'sidecar', 'scripts', 'pi-runtime-contract-canary.mjs')
const SIDECAR_ROOT = join(ROOT, 'src-tauri', 'sidecar')
const SIDECAR_PACKAGE = JSON.parse(
  readFileSync(join(SIDECAR_ROOT, 'package.json'), 'utf8'),
)
const EXPECTED_PI_AI_VERSION =
  SIDECAR_PACKAGE.dependencies['@earendil-works/pi-ai']
const EXPECTED_PI_CODING_AGENT_VERSION =
  SIDECAR_PACKAGE.dependencies['@earendil-works/pi-coding-agent']

let cwd: string | undefined

afterEach(() => {
  if (cwd) rmSync(cwd, { recursive: true, force: true })
  cwd = undefined
})

describe('real Pi runtime contract canary', () => {
  it('runs the exact pinned real Pi AgentSession from outside the repo cwd', () => {
    cwd = mkdtempSync(join(tmpdir(), 'orion-pi-runtime-contract-'))
    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--sidecar-root', SIDECAR_ROOT, '--json'],
      { cwd, encoding: 'utf8', timeout: 30_000 },
    )

    expect(result.status, result.stderr || result.stdout).toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report).toMatchObject({
      ok: true,
      packageVersion: EXPECTED_PI_CODING_AGENT_VERSION,
      expectedPiCodingAgentVersion: EXPECTED_PI_CODING_AGENT_VERSION,
      expectedPiAiVersion: EXPECTED_PI_AI_VERSION,
      expectedToolNames: ['wrapped_canary'],
      activeToolNames: ['wrapped_canary'],
      allToolNames: ['wrapped_canary'],
      providerToolNames: ['wrapped_canary'],
      wrapperExecutions: 1,
      toolExecutions: 1,
      registrationContractVersion: 1,
      registrationFingerprint: expect.stringMatching(
        /^pi-tool-registration\/v1\/[a-f0-9]{64}$/,
      ),
      registrationDiagnostic: {
        registrationVersion: 1,
        expectedToolCount: 1,
        registeredToolCount: 1,
        activeToolCount: 1,
        sdkToolCount: 1,
        toolNameFingerprint: expect.stringMatching(
          /^pi-tool-registration\/v1\/[a-f0-9]{64}$/,
        ),
        toolNames: ['wrapped_canary'],
      },
      finalText: 'FINAL:orion-pi-runtime-contract',
      mismatchCode: 'PI_TOOL_SURFACE_MISMATCH',
      mismatchDiagnostic: {
        registrationVersion: 1,
        expectedToolCount: 2,
        registeredToolCount: 1,
        activeToolCount: 1,
        sdkToolCount: 1,
        toolNames: ['wrapped_canary', 'missing_packaged_canary'],
      },
    })
    expect(report.sidecarRoot).toBe(resolve(SIDECAR_ROOT))
    expect(report.toolStart).toMatchObject({
      type: 'tool_execution_start',
      toolCallId: 'orion-pi-tool-call-1',
      toolName: 'wrapped_canary',
      args: { nonce: 'orion-pi-runtime-contract' },
    })
    expect(report.toolEnd).toMatchObject({
      type: 'tool_execution_end',
      toolCallId: 'orion-pi-tool-call-1',
      toolName: 'wrapped_canary',
      isError: false,
    })
    expect(report.toolResult).toMatchObject({
      role: 'toolResult',
      toolCallId: 'orion-pi-tool-call-1',
      toolName: 'wrapped_canary',
      isError: false,
    })
    expect(JSON.stringify(report.toolResult.content)).toContain('CANARY:orion-pi-runtime-contract')
  }, 35_000)

  it('fails closed instead of falling back to the source checkout when sidecar root is invalid', () => {
    cwd = mkdtempSync(join(tmpdir(), 'orion-pi-runtime-invalid-'))
    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--sidecar-root', join(cwd, 'missing-sidecar'), '--json'],
      { cwd, encoding: 'utf8', timeout: 10_000 },
    )

    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('missing Pi coding-agent package')
  })
})

describe('staged @orion/pi-runtime validation (Spec 4 verify hardening)', () => {
  const GENERATED_DIR = join(SIDECAR_ROOT, 'orion-pi-runtime', 'generated')

  /** Canonical skill inventory: prompts/skills dirs bearing SKILL.md. */
  const canonicalSkillDirs = () =>
    readdirSync(join(ROOT, 'prompts', 'skills'), { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          entry.name !== 'node_modules' &&
          entry.name !== '.venv' &&
          existsSync(join(ROOT, 'prompts', 'skills', entry.name, 'SKILL.md')),
      )
      .map((entry) => entry.name)

  it('reports the EXACT canonical skill inventory (identity budget filter) and the resolved canonical prompts root', () => {
    cwd = mkdtempSync(join(tmpdir(), 'orion-pi-runtime-skills-'))
    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--sidecar-root', SIDECAR_ROOT, '--json'],
      { cwd, encoding: 'utf8', timeout: 60_000 },
    )
    expect(result.status, result.stderr || result.stdout).toBe(0)
    const report = JSON.parse(result.stdout)
    // Verify F4: a stager regression that drops skill dirs must not hide
    // behind the budget trim or the stager's own (self-consistent)
    // manifest — the canary loads with an identity budget filter and the
    // count + set must match the canonical source exactly.
    const expected = canonicalSkillDirs()
    expect(expected.length).toBeGreaterThan(0)
    expect(report.packagedRuntime.packageSkills).toBe(expected.length)
    expect(report.packagedRuntime.skillsMatchCanonical).toBe(true)
    // Verify F6: the canonical prompts dir must actually be FOUND (repo
    // layout: <sidecarRoot>/../../prompts; bundle layout:
    // <sidecarRoot>/../prompts) so the prompt-template absence assertion
    // can never pass vacuously.
    expect(String(report.packagedRuntime.canonicalPromptsRoot ?? '')).toMatch(/prompts$/)
  }, 60_000)

  it.skipIf(process.platform === 'win32')(
    'rejects exec-bit tampering on a staged payload (manifest mode validation)',
    () => {
      // Verify F3: mode is one of the manifest's authenticated fields —
      // a chmod on an installed payload must fail the canary.
      const manifest = JSON.parse(
        readFileSync(join(GENERATED_DIR, 'manifest.json'), 'utf8'),
      )
      const entry = manifest.entries.find((e: any) => e.path.startsWith('system/'))
      expect(entry).toBeDefined()
      const target = join(GENERATED_DIR, ...entry.path.split('/'))
      chmodSync(target, 0o755)
      try {
        cwd = mkdtempSync(join(tmpdir(), 'orion-pi-runtime-mode-'))
        const result = spawnSync(
          process.execPath,
          [SCRIPT, '--sidecar-root', SIDECAR_ROOT, '--json'],
          { cwd, encoding: 'utf8', timeout: 60_000 },
        )
        expect(result.status).not.toBe(0)
        expect((result.stdout ?? '') + (result.stderr ?? '')).toContain('mode mismatch')
      } finally {
        // Restore deterministically by restaging.
        const restage = spawnSync(
          process.execPath,
          [join(ROOT, 'scripts', 'stage-orion-pi-runtime.mjs')],
          { encoding: 'utf8', timeout: 60_000 },
        )
        expect(restage.status, restage.stderr || restage.stdout).toBe(0)
      }
    },
    90_000,
  )
})
