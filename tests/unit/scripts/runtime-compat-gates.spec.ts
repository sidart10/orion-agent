import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const ROOT = resolve(import.meta.dirname, '..', '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'check-runtime-compat.mjs')

let tempDir: string | undefined

afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  tempDir = undefined
})

describe('Node and package runtime compatibility gates', () => {
  it('checks the active local Node binary by default', () => {
    const result = spawnSync(process.execPath, [SCRIPT, '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    })

    expect(result.status, result.stderr || result.stdout).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      nodeBinary: resolve(process.execPath),
      binaryNodeVersion: '22.23.1',
    })
  })

  it('uses exact Node 22.23.1 as the single source and satisfies all production dependency engines', () => {
    const sidecarPackage = JSON.parse(
      readFileSync(join(ROOT, 'src-tauri', 'sidecar', 'package.json'), 'utf8'),
    )
    const result = spawnSync(process.execPath, [SCRIPT, '--manifest-only', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    })

    expect(result.status, result.stderr || result.stdout).toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report).toMatchObject({
      ok: true,
      targetNodeVersion: '22.23.1',
      rootEngine: '>=22.23.1',
      sidecarEngine: '>=22.23.1',
      piAiVersion: sidecarPackage.dependencies['@earendil-works/pi-ai'],
      piCodingAgentVersion:
        sidecarPackage.dependencies['@earendil-works/pi-coding-agent'],
      incompatibleDependencies: [],
    })
    expect(readFileSync(join(ROOT, '.nvmrc'), 'utf8').trim()).toBe('22.23.1')
  })

  it('rejects a package binary whose version does not exactly match .nvmrc', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-wrong-node-'))
    const wrongNode = join(tempDir, 'node')
    writeFileSync(wrongNode, '#!/bin/sh\necho v22.22.3\n')
    chmodSync(wrongNode, 0o755)

    const result = spawnSync(
      process.execPath,
      [SCRIPT, '--node-binary', wrongNode, '--json'],
      { cwd: ROOT, encoding: 'utf8', timeout: 30_000 },
    )

    expect(result.status).not.toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report.ok).toBe(false)
    expect(report.binaryNodeVersion).toBe('22.22.3')
    expect(report.errors.join('\n')).toContain('does not match .nvmrc 22.23.1')
  })

  it('derives each exact expected Pi version from the sidecar package spec', () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orion-runtime-spec-source-'))
    const sidecarRoot = join(tempDir, 'sidecar')
    mkdirSync(sidecarRoot, { recursive: true })
    writeFileSync(join(tempDir, '.nvmrc'), '22.23.1\n')
    writeFileSync(
      join(tempDir, 'package.json'),
      JSON.stringify({ engines: { node: '>=22.23.1' } }),
    )
    writeFileSync(
      join(sidecarRoot, 'package.json'),
      JSON.stringify({
        engines: { node: '>=22.23.1' },
        dependencies: {
          '@earendil-works/pi-ai': '0.80.4',
          '@earendil-works/pi-coding-agent': '0.80.5',
        },
      }),
    )
    writeFileSync(
      join(sidecarRoot, 'package-lock.json'),
      JSON.stringify({
        packages: {
          '': { engines: { node: '>=22.23.1' } },
          'node_modules/@earendil-works/pi-ai': { version: '0.80.3' },
          'node_modules/@earendil-works/pi-coding-agent': { version: '0.80.3' },
        },
      }),
    )

    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        '--root',
        tempDir,
        '--sidecar-root',
        sidecarRoot,
        '--manifest-only',
        '--json',
      ],
      { cwd: ROOT, encoding: 'utf8', timeout: 30_000 },
    )

    expect(result.status).not.toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report.expectedPiAiVersion).toBe('0.80.4')
    expect(report.expectedPiCodingAgentVersion).toBe('0.80.5')
    expect(report.errors.join('\n')).toContain('expected pi-ai 0.80.4, received 0.80.3')
    expect(report.errors.join('\n')).toContain(
      'expected pi-coding-agent 0.80.5, received 0.80.3',
    )
  })
})
