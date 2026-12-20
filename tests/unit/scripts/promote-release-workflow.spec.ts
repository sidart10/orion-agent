import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'fs'
import { join } from 'path'
import { parse as parseYaml } from 'yaml'

const ROOT = join(import.meta.dirname, '..', '..', '..')
const CANDIDATE_WORKFLOW_PATH = join(ROOT, '.github', 'workflows', 'release.yml')
const PROMOTE_WORKFLOW_PATH = join(ROOT, '.github', 'workflows', 'promote-release.yml')

function readPromotionWorkflow() {
  return readFileSync(PROMOTE_WORKFLOW_PATH, 'utf-8')
}

function parsePromotionWorkflow() {
  return parseYaml(readPromotionWorkflow())
}

describe('promote-release.yml workflow', () => {
  it('should exist and parse as YAML', () => {
    expect(existsSync(PROMOTE_WORKFLOW_PATH)).toBe(true)
    expect(parsePromotionWorkflow()).toBeDefined()
  })

  it('should be an explicit dispatch-only workflow with exact confirmation inputs', () => {
    const wf = parsePromotionWorkflow()
    expect(wf.on?.workflow_dispatch).toBeDefined()
    expect(wf.on?.push).toBeUndefined()
    expect(wf.on?.pull_request).toBeUndefined()
    expect(wf.on.workflow_dispatch.inputs?.tag?.required).toBe(true)
    expect(wf.on.workflow_dispatch.inputs?.confirm?.required).toBe(true)
  })

  it('should share the non-cancelling release concurrency lock', () => {
    const wf = parsePromotionWorkflow()
    expect(wf.concurrency).toEqual({ group: 'orion-release', 'cancel-in-progress': false })
  })

  it('should authorize only an owner-triggered dispatch from main', () => {
    const wf = parsePromotionWorkflow()
    const steps = wf.jobs?.preflight?.steps || []
    const guard = steps.find(
      (step: Record<string, string>) =>
        step.name === 'Require owner-authorized main-branch dispatch',
    )
    expect(guard?.env?.ACTOR).toContain('github.actor')
    expect(guard?.env?.TRIGGERING_ACTOR).toContain('github.triggering_actor')
    expect(guard?.env?.DISPATCH_REF).toContain('github.ref')
    expect(guard?.run).toContain('sidart10')
    expect(guard?.run).toContain('refs/heads/main')
    expect(guard?.run).toContain('PROMOTE ${TAG}')
    expect(guard?.run).toContain('^v[0-9]+\\.[0-9]+\\.[0-9]+$')

    const trustedCheckouts = [
      ...(wf.jobs?.preflight?.steps || []),
      ...(wf.jobs?.promote?.steps || []),
    ].filter(
      (step: Record<string, string>) =>
        step.name === 'Checkout trusted promotion code from main',
    )
    expect(trustedCheckouts).toHaveLength(2)
    for (const checkout of trustedCheckouts) {
      expect(checkout?.with?.ref).toBe('${{ github.sha }}')
    }
  })

  it('should keep candidate verification read-only before granting promotion authority', () => {
    const wf = parsePromotionWorkflow()
    expect(wf.jobs?.preflight?.permissions).toEqual({ contents: 'read', actions: 'read' })
    expect(wf.jobs?.promote?.needs).toBe('preflight')
    expect(wf.jobs?.promote?.permissions?.contents).toBe('write')
    expect(wf.jobs?.promote?.permissions?.actions).toBe('read')
  })

  it('should verify the exact tag commit, release state, source run, and candidate digests', () => {
    const wf = parsePromotionWorkflow()
    const steps = wf.jobs?.preflight?.steps || []
    const resolve = steps.find(
      (step: Record<string, string>) => step.name === 'Resolve and validate exact release tag',
    )
    const verify = steps.find(
      (step: Record<string, string>) => step.name === 'Download and verify candidate provenance',
    )

    expect(resolve?.run).toContain('git rev-parse "${TAG}^{commit}"')
    expect(resolve?.run).toContain('refs/tags/${TAG}:refs/tags/${TAG}')
    expect(resolve?.run).toContain('git rev-parse HEAD')
    expect(resolve?.run).toContain('DISPATCH_SHA')
    expect(resolve?.run).toContain('merge-base --is-ancestor')
    expect(resolve?.run).toContain('--version-only')
    expect(verify?.run).toContain('candidate-manifest.json')
    expect(verify?.run).toContain("--pattern '*.dmg'")
    expect(verify?.run).toContain("--pattern '*-setup.exe'")
    expect(verify?.run).toContain("--pattern '*-setup.exe.sig'")
    expect(verify?.run).toContain('release-candidate-provenance.mjs verify')
    expect(verify?.run).toContain('actions/runs/${SOURCE_RUN_ID}')
    expect(verify?.run).toContain('run_attempt')
    expect(verify?.run).toContain('gh run download "$SOURCE_RUN_ID"')
    expect(verify?.run).toContain('release-candidate-manifests-${SOURCE_RUN_ATTEMPT}')
    expect(verify?.run).toContain('immutable/latest.json')
    expect(verify?.run).toContain('immutable/candidate-manifest.json')
    expect(verify?.run).toContain('release-candidate-provenance.mjs assemble')
    expect(verify?.run).toContain('expected-candidate-manifest.json')
    expect(verify?.run).toContain('cmp --silent')
    expect(verify?.run).toContain('release.draft !== false')
    expect(verify?.run).toContain('LATEST_TAG')
    expect(verify?.run).toContain('release.prerelease !== false')
    expect(verify?.run).toContain('target_commitish')
  })

  it('should replay immutable provenance immediately before stable-channel mutation', () => {
    const wf = parsePromotionWorkflow()
    const steps = wf.jobs?.promote?.steps || []
    const names = steps.map((step: Record<string, string>) => step.name || '')
    const stableCaptureIndex = names.indexOf('Capture and validate current stable tag')
    const oldEndpointIndex = names.indexOf('Validate current stable endpoint before promotion')
    const promoteIndex = names.indexOf('Promote stable tag and validate production with rollback')

    expect(stableCaptureIndex).toBeGreaterThanOrEqual(0)
    expect(oldEndpointIndex).toBeGreaterThan(stableCaptureIndex)
    expect(promoteIndex).toBeGreaterThan(oldEndpointIndex)

    const promote = steps[promoteIndex]?.run || ''
    expect(promote).toContain('gh run download "$SOURCE_RUN_ID"')
    expect(promote).toContain('release-candidate-manifests-${SOURCE_RUN_ATTEMPT}')
    expect(promote).toContain('immutable/latest.json')
    expect(promote).toContain('immutable/candidate-manifest.json')
    expect(promote).toContain('release-candidate-provenance.mjs assemble')
    expect(promote).toContain('expected-candidate-manifest.json')
    expect(promote).toContain('cmp --silent')
    expect(promote).toContain('git show-ref --verify --quiet "refs/tags/${TAG}"')
    expect(promote).toContain('refs/tags/${TAG}:refs/tags/${TAG}')
    expect(promote).toContain('CURRENT_TAG_SHA')
    expect(promote).toContain('stable tag changed after capture')
    expect(promote.indexOf('cmp --silent')).toBeLessThan(
      promote.indexOf('kv key put "$STABLE_KEY" "$TAG"'),
    )
  })

  it('should retain fail-closed endpoint validation, rollback, and latest ordering', () => {
    const wf = parsePromotionWorkflow()
    const steps = wf.jobs?.promote?.steps || []
    const promote = steps.find(
      (step: Record<string, string>) =>
        step.name === 'Promote stable tag and validate production with rollback',
    )
    const run = promote?.run || ''

    expect(run).toContain('kv key put "$STABLE_KEY" "$TAG"')
    expect(run).toContain('wait_for_endpoint "$VERSION" "$OTA_PLATFORMS"')
    expect(run).toContain('rollback_stable_channel')
    expect(run).toContain('kv key put "$STABLE_KEY" "$PREVIOUS_STABLE_TAG"')
    expect(run).toContain('gh release edit "$TAG" --latest')
    expect(run.indexOf('wait_for_endpoint "$VERSION" "$OTA_PLATFORMS"')).toBeLessThan(
      run.indexOf('gh release edit "$TAG" --latest'),
    )
  })

  it('should keep build, signing, uploads, and manifest rewrites out of promotion', () => {
    const content = readPromotionWorkflow()
    expect(content).not.toContain('tauri-apps/tauri-action')
    expect(content).not.toContain('notarytool')
    expect(content).not.toContain('gh release upload')
    expect(content).not.toContain('writeFileSync')

    const candidate = readFileSync(CANDIDATE_WORKFLOW_PATH, 'utf-8')
    expect(candidate).not.toContain('kv key put')
  })
})
