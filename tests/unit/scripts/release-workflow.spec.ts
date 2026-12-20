/**
 * Tests for the GitHub Actions release workflow.
 *
 * Validates the YAML structure, required secrets, matrix configuration,
 * and key workflow properties without actually running the workflow.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { parse as parseYaml } from 'yaml'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const WORKFLOW_PATH = join(ROOT, '.github', 'workflows', 'release.yml')
const TAURI_CONFIG_PATH = join(ROOT, 'src-tauri', 'tauri.conf.json')
const PACKAGE_JSON_PATH = join(ROOT, 'package.json')
const CI_WORKFLOW_PATH = join(ROOT, '.github', 'workflows', 'test.yml')
const DEV_LOCAL_PATH = join(ROOT, 'scripts', 'dev-local.sh')

describe('release.yml workflow', () => {
  // =========================================================================
  // File existence
  // =========================================================================

  it('should exist at .github/workflows/release.yml', () => {
    expect(existsSync(WORKFLOW_PATH)).toBe(true)
  })

  // =========================================================================
  // YAML parsing
  // =========================================================================

  it('should be valid YAML', () => {
    const content = readFileSync(WORKFLOW_PATH, 'utf-8')
    const parsed = parseYaml(content)
    expect(parsed).toBeDefined()
    expect(typeof parsed).toBe('object')
  })

  // =========================================================================
  // Trigger configuration
  // =========================================================================

  describe('triggers', () => {
    it('should trigger on tag push matching v*', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      expect(wf.on?.push?.tags).toBeDefined()
      expect(wf.on.push.tags).toContain('v*')
    })

    it('should NOT trigger on branch push', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      // Should not have branches in the push trigger
      expect(wf.on?.push?.branches).toBeUndefined()
    })

    it('should be tag-push only and fail closed on a non-tag ref', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const preflight = wf.jobs?.['release-preflight']
      const refStep = preflight?.steps?.find(
        (step: Record<string, string>) =>
          step.name === 'Require an exact release tag and matching versions',
      )
      expect(wf.on?.workflow_dispatch).toBeUndefined()
      expect(refStep?.env?.RELEASE_REF_TYPE).toContain('github.ref_type')
      expect(refStep?.run).toContain('"$RELEASE_REF_TYPE" != "tag"')
      expect(wf.jobs?.release?.needs).toBe('release-preflight')
    })
  })

  it('should serialize releases so stable-tag promotions cannot overlap', () => {
    const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
    expect(wf.concurrency).toEqual({ group: 'orion-release', 'cancel-in-progress': false })
  })

  // =========================================================================
  // Matrix strategy
  // =========================================================================

  describe('build matrix', () => {
    function getReleaseJob() {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      return wf.jobs?.release
    }

    it('should have a release job', () => {
      expect(getReleaseJob()).toBeDefined()
    })

    it('should use a matrix strategy', () => {
      const job = getReleaseJob()
      expect(job?.strategy?.matrix).toBeDefined()
    })

    it('should have fail-fast disabled', () => {
      const job = getReleaseJob()
      expect(job?.strategy?.['fail-fast']).toBe(false)
    })

    it('should include aarch64-apple-darwin target', () => {
      const job = getReleaseJob()
      const includes = job?.strategy?.matrix?.include || []
      const arm = includes.find(
        (m: Record<string, string>) => m.rust_target === 'aarch64-apple-darwin',
      )
      expect(arm).toBeDefined()
    })

    it('should include x86_64-pc-windows-msvc target', () => {
      const job = getReleaseJob()
      const includes = job?.strategy?.matrix?.include || []
      const windows = includes.find(
        (m: Record<string, string>) => m.rust_target === 'x86_64-pc-windows-msvc',
      )
      expect(windows).toBeDefined()
    })

    it('should use macos-14 for ARM', () => {
      const job = getReleaseJob()
      const includes = job?.strategy?.matrix?.include || []
      const arm = includes.find(
        (m: Record<string, string>) => m.rust_target === 'aarch64-apple-darwin',
      )
      expect(arm?.platform).toBe('macos-14')
    })

    it('should use windows-latest for Windows', () => {
      const job = getReleaseJob()
      const includes = job?.strategy?.matrix?.include || []
      const windows = includes.find(
        (m: Record<string, string>) => m.rust_target === 'x86_64-pc-windows-msvc',
      )
      expect(windows?.platform).toBe('windows-latest')
    })

    it('should use matrix.platform for runs-on', () => {
      const job = getReleaseJob()
      expect(job?.['runs-on']).toContain('matrix.platform')
    })
  })

  // =========================================================================
  // Required secrets
  // =========================================================================

  describe('secrets', () => {
    function getWorkflowContent(): string {
      return readFileSync(WORKFLOW_PATH, 'utf-8')
    }

    it('should reference APPLE_CERTIFICATE secret', () => {
      expect(getWorkflowContent()).toContain('secrets.APPLE_CERTIFICATE')
    })

    it('should reference APPLE_CERTIFICATE_PASSWORD secret', () => {
      expect(getWorkflowContent()).toContain('secrets.APPLE_CERTIFICATE_PASSWORD')
    })

    it('should reference TAURI_SIGNING_PRIVATE_KEY secret', () => {
      expect(getWorkflowContent()).toContain('secrets.TAURI_SIGNING_PRIVATE_KEY')
    })

    it('should reference APPLE_ID secret for notarization', () => {
      expect(getWorkflowContent()).toContain('secrets.APPLE_ID')
    })

    it('should not have stable-channel credentials or mutation authority', () => {
      const content = getWorkflowContent()
      expect(content).not.toContain('secrets.CLOUDFLARE_API_TOKEN')
      expect(content).not.toContain('secrets.CLOUDFLARE_ACCOUNT_ID')
      expect(content).not.toContain('update:stable_tag')
      expect(content).not.toContain('kv key put')
      expect(content).not.toContain('gh release edit "$TAG" --latest\n')
    })

    it('should reference APPLE_TEAM_ID secret', () => {
      expect(getWorkflowContent()).toContain('secrets.APPLE_TEAM_ID')
    })

    it('should reference GITHUB_TOKEN', () => {
      expect(getWorkflowContent()).toContain('secrets.GITHUB_TOKEN')
    })
  })

  // =========================================================================
  // Build steps
  // =========================================================================

  describe('build steps', () => {
    function getStepNames(): string[] {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const steps = wf.jobs?.release?.steps || []
      return steps.map((s: Record<string, string>) => s.name || s.uses || '')
    }

    it('should checkout code', () => {
      const steps = getStepNames()
      expect(steps.some((n: string) => n.includes('checkout') || n.includes('Checkout'))).toBe(
        true,
      )
    })

    it('should setup Node.js', () => {
      const steps = getStepNames()
      expect(steps.some((n: string) => n.toLowerCase().includes('node'))).toBe(true)
    })

    it('should setup Rust toolchain', () => {
      const steps = getStepNames()
      expect(steps.some((n: string) => n.toLowerCase().includes('rust'))).toBe(true)
    })

    it('should install npm dependencies', () => {
      const steps = getStepNames()
      expect(
        steps.some((n: string) => n.toLowerCase().includes('install') || n.includes('npm ci')),
      ).toBe(true)
    })

    it('should import Apple certificates', () => {
      const steps = getStepNames()
      expect(
        steps.some(
          (n: string) =>
            n.toLowerCase().includes('certificate') || n.toLowerCase().includes('apple'),
        ),
      ).toBe(true)
    })

    it('should use tauri-action for build', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const steps = wf.jobs?.release?.steps || []
      const tauriStep = steps.find((s: Record<string, string>) =>
        s.uses?.includes('tauri-apps/tauri-action'),
      )
      expect(tauriStep).toBeDefined()
    })

    it('should preserve the sidecar lockfile peer mode in Tauri builds', () => {
      const packageJson = JSON.parse(readFileSync(PACKAGE_JSON_PATH, 'utf-8'))
      const tauriConfig = JSON.parse(readFileSync(TAURI_CONFIG_PATH, 'utf-8'))
      const beforeBuildCommand = tauriConfig.build?.beforeBuildCommand || ''

      expect(packageJson.scripts?.['install:sidecar:locked']).toBe(
        'npm ci --prefix src-tauri/sidecar --legacy-peer-deps',
      )
      expect(beforeBuildCommand).toContain('npm run install:sidecar:locked')
      expect(beforeBuildCommand.indexOf('npm run install:sidecar:locked')).toBeLessThan(
        beforeBuildCommand.indexOf('npm run build'),
      )

      const releaseWorkflow = readFileSync(WORKFLOW_PATH, 'utf-8')
      const ciWorkflow = readFileSync(CI_WORKFLOW_PATH, 'utf-8')
      const devLocalScript = readFileSync(DEV_LOCAL_PATH, 'utf-8')
      expect(releaseWorkflow).toContain('run: npm run install:sidecar:locked')
      expect(ciWorkflow.match(/run: npm run install:sidecar:locked/g)).toHaveLength(6)
      expect(devLocalScript).toContain('npm run install:sidecar:locked')
    })
  })

  // =========================================================================
  // Release configuration
  // =========================================================================

  describe('release configuration', () => {
    function getTauriActionStep() {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const steps = wf.jobs?.release?.steps || []
      return steps.find((s: Record<string, string>) =>
        s.uses?.includes('tauri-apps/tauri-action'),
      )
    }

    it('should require exact tag/version preflight before tauri-action draft creation', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const preflight = wf.jobs?.['release-preflight']
      const preflightStep = preflight?.steps?.find(
        (step: Record<string, string>) =>
          step.name === 'Require an exact release tag and matching versions',
      )
      expect(preflight).toBeDefined()
      expect(preflightStep?.run).toContain('^v[0-9]+\\.[0-9]+\\.[0-9]+$')
      expect(preflightStep?.run).toContain('--version-only')
      expect(preflightStep?.run).toContain('--tag "$RELEASE_REF_NAME"')
      const releaseStateStep = preflight?.steps?.find(
        (step: Record<string, string>) =>
          step.name === 'Require tag release to be absent or draft',
      )
      expect(releaseStateStep?.run).toContain('HTTP_CODE')
      expect(releaseStateStep?.run).toContain('release.draft !== true')
      expect(releaseStateStep?.run).toContain('404')
      expect(
        preflight?.steps?.some(
          (step: Record<string, string>) => step.name?.includes('stable-channel'),
        ),
      ).toBe(false)
      expect(wf.jobs?.release?.needs).toBe('release-preflight')

      const steps = wf.jobs?.release?.steps ?? []
      const gateIndex = steps.findIndex(
        (step: Record<string, string>) => step.name === 'Verify Pi runtime contract before release action',
      )
      const tauriSteps = steps.filter((step: Record<string, string>) =>
        step.uses?.includes('tauri-apps/tauri-action'),
      )
      expect(gateIndex).toBeGreaterThanOrEqual(0)
      expect(tauriSteps.length).toBeGreaterThan(0)
      for (const step of tauriSteps) {
        expect(steps.indexOf(step)).toBeGreaterThan(gateIndex)
        expect(step?.with?.releaseDraft).toBe(true)
        expect(step?.with?.tagName).toBe('${{ github.ref_name }}')
      }
    })

    it('should NOT upload updater JSON from matrix jobs', () => {
      const step = getTauriActionStep()
      expect(step?.with?.includeUpdaterJson).toBe(false)
      expect(readFileSync(WORKFLOW_PATH, 'utf-8')).not.toContain('uploadUpdaterJson')
    })

    it('should use the pushed tag for tauri-action and the final manifest', () => {
      const content = readFileSync(WORKFLOW_PATH, 'utf-8')
      expect(getTauriActionStep()?.with?.tagName).toBe('${{ github.ref_name }}')
      expect(content).toContain('TAG: ${{ github.ref_name }}')
    })

    it('should generate latest.json in one final release-manifest job', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const manifestJob = wf.jobs?.['release-manifest']
      expect(manifestJob?.needs).toBe('release')
      const steps = manifestJob?.steps || []
      const stepNames = steps.map((s: Record<string, string>) => s.name || '')
      expect(stepNames).toContain('Generate and validate draft candidate latest.json')
      expect(stepNames).toContain('Upload and revalidate draft candidate latest.json')
      expect(stepNames).toContain('Download current-run platform provenance')
      expect(stepNames).toContain('Assemble and upload candidate provenance manifest')
      expect(stepNames).toContain('Upload immutable candidate manifests')
      expect(stepNames).toContain('Publish and revalidate non-latest candidate')
      expect(stepNames).not.toContain('Promote stable tag and validate production with rollback')
    })

    it('should validate exact draft assets and uploaded manifest before publication', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const steps = wf.jobs?.['release-manifest']?.steps || []
      const generate = steps.find(
        (step: Record<string, string>) =>
          step.name === 'Generate and validate draft candidate latest.json',
      )
      const upload = steps.find(
        (step: Record<string, string>) =>
          step.name === 'Upload and revalidate draft candidate latest.json',
      )

      expect(generate?.run).toContain('release.isDraft !== true')
      expect(generate?.run).toContain('expected exactly one release asset')
      expect(generate?.run).toContain('actualUpdaterAssets')
      expect(generate?.run).toContain('--tag "$TAG"')
      expect(upload?.run).toContain('IS_DRAFT')
      expect(upload?.run).toContain('cmp --silent')
      expect(upload?.run).toContain('--manifest "$CANDIDATE_DIR/latest.json"')
    })

    it('should remove stale macOS updater archives and orphan signatures', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const steps = wf.jobs?.release?.steps || []
      const repackage = steps.find(
        (step: Record<string, string>) =>
          step.name === 'Re-package and upload notarized artifacts',
      )
      const run = repackage?.run || ''

      expect(run).toContain("grep -E '\\.app\\.tar\\.gz(\\.sig)?$'")
      expect(run).toContain('while IFS= read -r STALE_ASSET')
      expect(run).toContain('gh release delete-asset "$TAG" "$STALE_ASSET" --yes')
      expect(run).not.toContain('2>/dev/null || true')
    })

    it('should bind both platform artifacts to this run attempt before publication', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const releaseSteps = wf.jobs?.release?.steps || []
      const steps = wf.jobs?.['release-manifest']?.steps || []
      const names = steps.map((step: Record<string, string>) => step.name || '')
      const uploadIndex = names.indexOf('Upload and revalidate draft candidate latest.json')
      const downloadIndex = names.indexOf('Download current-run platform provenance')
      const assembleIndex = names.indexOf('Assemble and upload candidate provenance manifest')
      const immutableIndex = names.indexOf('Upload immutable candidate manifests')
      const publishIndex = names.indexOf('Publish and revalidate non-latest candidate')

      expect(
        releaseSteps.some(
          (step: Record<string, string>) => step.name === 'Record release artifact provenance',
        ),
      ).toBe(true)
      expect(
        releaseSteps.some((step: Record<string, string>) =>
          step.uses?.startsWith('actions/upload-artifact@'),
        ),
      ).toBe(true)
      expect(downloadIndex).toBeGreaterThan(uploadIndex)
      expect(assembleIndex).toBeGreaterThan(downloadIndex)
      expect(immutableIndex).toBeGreaterThan(assembleIndex)
      expect(publishIndex).toBeGreaterThan(immutableIndex)

      const download = steps[downloadIndex] || {}
      const assemble = steps[assembleIndex]?.run || ''
      const publish = steps[publishIndex]?.run || ''
      const immutable = steps[immutableIndex] || {}
      const record = releaseSteps.find(
        (step: Record<string, string>) => step.name === 'Record release artifact provenance',
      )?.run || ''
      expect(record).toContain("-name '*.dmg'")
      expect(record).toContain("-name '*-setup.exe'")
      expect(record).toContain('--asset "$MANUAL_INSTALLER"')
      expect(record).toContain('--asset "${MANUAL_INSTALLER}.sig"')
      expect(download?.with?.pattern).toContain('${{ github.run_attempt }}')
      expect(assemble).toContain('release-candidate-provenance.mjs assemble')
      expect(assemble).toContain('--run-id "${{ github.run_id }}"')
      expect(assemble).toContain('--run-attempt "${{ github.run_attempt }}"')
      expect(assemble).toContain('candidate-manifest.json')
      expect(assemble).toContain("--pattern '*.dmg'")
      expect(assemble).toContain("--pattern '*-setup.exe'")
      expect(immutable?.uses).toContain('actions/upload-artifact@')
      expect(immutable?.with?.name).toContain('${{ github.run_attempt }}')
      expect(immutable?.with?.path).toContain('latest.json')
      expect(immutable?.with?.path).toContain('candidate-manifest.json')
      expect(publish).toContain('gh release edit "$TAG" --draft=false --latest=false')
      expect(publish).toContain('cmp --silent latest.json "$CANDIDATE_DIR/latest.json"')
      expect(publish).toContain(
        'cmp --silent candidate-manifest.json "$CANDIDATE_DIR/candidate-manifest.json"',
      )
      expect(publish).toContain('release-candidate-provenance.mjs assemble')
      expect(publish).toContain('--receipts-dir release-provenance')
      expect(publish).toContain('expected-candidate-manifest.json')
      expect(publish).toContain('cmp --silent')
      expect(publish).toContain('IS_LATEST')
      expect(publish).toContain('trap cleanup_candidate EXIT')
      expect(publish).toContain('gh release edit "$TAG" --draft')
    })

    it('should publish macOS and Windows OTA platforms by default', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      expect(wf.env?.OTA_PLATFORMS).toBe('darwin-aarch64,windows-x86_64')
      expect(wf.env?.WINDOWS_OTA_ENABLED).toBe('true')
    })
  })

  // =========================================================================
  // Updater signing (post-notarization re-sign)
  // =========================================================================

  describe('updater signing', () => {
    function getStepNames(): string[] {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const steps = wf.jobs?.release?.steps || []
      return steps.map((s: Record<string, string>) => s.name || s.uses || '')
    }

    function getWorkflowContent(): string {
      return readFileSync(WORKFLOW_PATH, 'utf-8')
    }

    it('should use tauri signer for updater signing', () => {
      const content = getWorkflowContent()
      expect(content).toContain('tauri signer sign')
    })

    it('should verify minisign signature format', () => {
      const content = getWorkflowContent()
      expect(content).toContain('minisign signature')
    })

    it('should have a "Verify updater signature" step', () => {
      const steps = getStepNames()
      expect(steps.some((n: string) => n.includes('Verify updater signature'))).toBe(true)
    })

    it('should verify signature after upload', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const steps = wf.jobs?.release?.steps || []
      const names = steps.map((s: Record<string, string>) => s.name || '')
      const uploadIdx = names.findIndex((n: string) => n.includes('Re-package'))
      const verifyIdx = names.findIndex((n: string) => n.includes('Verify updater'))
      expect(verifyIdx).toBeGreaterThan(uploadIdx)
    })

    it('should use python3 (not python) in all steps', () => {
      const content = getWorkflowContent()
      // All Python invocations should use python3
      const pythonCalls = content.match(/\b(python3?)\s+-c/g) || []
      for (const call of pythonCalls) {
        expect(call).toMatch(/^python3/)
      }
    })
  })

  // =========================================================================
  // Permissions
  // =========================================================================

  describe('permissions', () => {
    it('should have contents: write permission', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const perms = wf.jobs?.release?.permissions
      expect(perms?.contents).toBe('write')
    })

    it('should let the final manifest job publish the release', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const perms = wf.jobs?.['release-manifest']?.permissions
      expect(perms?.contents).toBe('write')
    })
  })

  // =========================================================================
  // Caching
  // =========================================================================

  describe('caching', () => {
    it('should cache Rust build artifacts', () => {
      const content = readFileSync(WORKFLOW_PATH, 'utf-8')
      expect(content).toContain('rust-cache')
    })

    it('should cache npm dependencies', () => {
      const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
      const steps = wf.jobs?.release?.steps || []
      const nodeStep = steps.find((s: Record<string, string>) =>
        s.uses?.includes('actions/setup-node'),
      )
      expect(nodeStep?.with?.cache).toBe('npm')
    })
  })

  // =========================================================================
  // Node.js version consistency
  // =========================================================================

  it('should use the exact .nvmrc Node version', () => {
    const wf = parseYaml(readFileSync(WORKFLOW_PATH, 'utf-8'))
    const steps = wf.jobs?.release?.steps || []
    const nodeStep = steps.find((s: Record<string, string>) =>
      s.uses?.includes('actions/setup-node'),
    )
    expect(nodeStep?.with?.['node-version-file']).toBe('.nvmrc')
    expect(nodeStep?.with?.['node-version']).toBeUndefined()
  })
})
