/**
 * Tests for the version bump script.
 *
 * Validates that scripts/bump-version.sh correctly updates version strings
 * in package.json, tauri.conf.json, and Cargo.toml.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execSync } from 'child_process'
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  copyFileSync,
  mkdtempSync,
  statSync,
} from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'bump-version.sh')

let tmpDir: string

function setupTempFiles() {
  // Each test gets a unique temp directory to avoid interference
  tmpDir = mkdtempSync(join(tmpdir(), 'bump-test-'))
  mkdirSync(join(tmpDir, 'src-tauri'), { recursive: true })

  // Minimal package.json
  writeFileSync(
    join(tmpDir, 'package.json'),
    JSON.stringify({ name: 'test', version: '0.1.0', private: true }, null, 2),
  )

  // Minimal tauri.conf.json
  writeFileSync(
    join(tmpDir, 'src-tauri', 'tauri.conf.json'),
    JSON.stringify({ productName: 'Test', version: '0.1.0' }, null, 2),
  )

  // Minimal Cargo.toml
  writeFileSync(
    join(tmpDir, 'src-tauri', 'Cargo.toml'),
    [
      '[package]',
      'name = "test-app"',
      'version = "0.1.0"',
      'edition = "2021"',
      '',
      '[dependencies]',
      'serde = { version = "1.0", features = ["derive"] }',
    ].join('\n') + '\n',
  )

  // Copy the bump script into the temp dir
  copyFileSync(SCRIPT, join(tmpDir, 'bump-version.sh'))
  execSync(`chmod +x "${join(tmpDir, 'bump-version.sh')}"`)
}

function cleanupTempFiles() {
  try {
    rmSync(tmpDir, { recursive: true, force: true })
  } catch {
    // ignore
  }
}

/**
 * Run bump-version.sh against the temp directory.
 * The script operates on files relative to CWD, so we run from tmpDir.
 */
function runBump(version: string, expectError = false): string {
  try {
    return execSync(`bash ./bump-version.sh ${version}`, {
      cwd: tmpDir,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
    })
  } catch (err: unknown) {
    if (expectError) {
      const e = err as { stderr?: string; stdout?: string; status?: number }
      return e.stderr || e.stdout || ''
    }
    throw err
  }
}

describe('bump-version.sh', () => {
  beforeEach(() => {
    setupTempFiles()
  })

  afterEach(() => {
    cleanupTempFiles()
  })

  // =========================================================================
  // Script existence and executability
  // =========================================================================

  it('should exist as an executable script', () => {
    // Owner-execute bit; `stat -f` is BSD-only, so read the mode directly.
    expect(statSync(SCRIPT).mode & 0o100).not.toBe(0)
  })

  it('should have a bash shebang', () => {
    const content = readFileSync(SCRIPT, 'utf-8')
    expect(content.startsWith('#!/usr/bin/env bash')).toBe(true)
  })

  // =========================================================================
  // Argument validation
  // =========================================================================

  it('should fail with usage message when no version argument provided', () => {
    const output = runBump('', true)
    expect(output).toContain('Usage')
  })

  it('should reject invalid version format', () => {
    const output = runBump('not-a-version', true)
    expect(output).toContain('semver')
  })

  it('should reject version with leading v', () => {
    const output = runBump('v1.0.0', true)
    expect(output).toContain('semver')
  })

  // =========================================================================
  // Version bumping -- standard semver
  // =========================================================================

  it('should update package.json version', () => {
    runBump('0.2.0')
    const pkg = JSON.parse(readFileSync(join(tmpDir, 'package.json'), 'utf-8'))
    expect(pkg.version).toBe('0.2.0')
  })

  it('should update tauri.conf.json version', () => {
    runBump('0.2.0')
    const conf = JSON.parse(
      readFileSync(join(tmpDir, 'src-tauri', 'tauri.conf.json'), 'utf-8'),
    )
    expect(conf.version).toBe('0.2.0')
  })

  it('should update Cargo.toml version', () => {
    runBump('0.2.0')
    const cargo = readFileSync(join(tmpDir, 'src-tauri', 'Cargo.toml'), 'utf-8')
    expect(cargo).toContain('version = "0.2.0"')
  })

  it('should NOT change dependency versions in Cargo.toml', () => {
    runBump('0.2.0')
    const cargo = readFileSync(join(tmpDir, 'src-tauri', 'Cargo.toml'), 'utf-8')
    // The serde dependency should still say version = "1.0"
    expect(cargo).toContain('version = "1.0"')
  })

  it('should update all three files in one run', () => {
    runBump('1.0.0')

    const pkg = JSON.parse(readFileSync(join(tmpDir, 'package.json'), 'utf-8'))
    const conf = JSON.parse(
      readFileSync(join(tmpDir, 'src-tauri', 'tauri.conf.json'), 'utf-8'),
    )
    const cargo = readFileSync(join(tmpDir, 'src-tauri', 'Cargo.toml'), 'utf-8')

    expect(pkg.version).toBe('1.0.0')
    expect(conf.version).toBe('1.0.0')
    expect(cargo).toMatch(/^version = "1\.0\.0"/m)
  })

  // =========================================================================
  // Pre-release versions
  // =========================================================================

  it('should accept pre-release version with hyphen suffix', () => {
    runBump('1.0.0-beta.1')
    const pkg = JSON.parse(readFileSync(join(tmpDir, 'package.json'), 'utf-8'))
    expect(pkg.version).toBe('1.0.0-beta.1')
  })

  it('should accept alpha pre-release version', () => {
    runBump('0.3.0-alpha.2')
    const conf = JSON.parse(
      readFileSync(join(tmpDir, 'src-tauri', 'tauri.conf.json'), 'utf-8'),
    )
    expect(conf.version).toBe('0.3.0-alpha.2')
  })

  // =========================================================================
  // Output messages
  // =========================================================================

  it('should print confirmation of updated files', () => {
    const output = runBump('0.2.0')
    expect(output).toContain('package.json')
    expect(output).toContain('tauri.conf.json')
    expect(output).toContain('Cargo.toml')
  })

  it('should print next steps with git commands', () => {
    const output = runBump('0.2.0')
    expect(output).toContain('git')
    expect(output).toContain('v0.2.0')
  })

  // =========================================================================
  // Idempotency
  // =========================================================================

  it('should be idempotent when run twice with same version', () => {
    runBump('0.5.0')
    runBump('0.5.0')

    const pkg = JSON.parse(readFileSync(join(tmpDir, 'package.json'), 'utf-8'))
    expect(pkg.version).toBe('0.5.0')
  })
})
