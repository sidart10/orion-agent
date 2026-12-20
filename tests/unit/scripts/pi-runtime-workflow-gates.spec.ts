import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');

describe('Pi runtime CI and release gates', () => {
  it('pins all active setup-node workflows to .nvmrc', () => {
    for (const file of [
      'test.yml',
      'release.yml',
      'canvas-restore-guard.yml',
      'brand-gate-check.yml',
    ]) {
      const workflow = parseYaml(readFileSync(join(ROOT, '.github', 'workflows', file), 'utf8'));
      const jobs = Object.values(workflow.jobs ?? {}) as Array<{
        steps?: Array<Record<string, unknown>>;
      }>;
      const setupSteps = jobs
        .flatMap((job) => job.steps ?? [])
        .filter((step) => String(step.uses ?? '').startsWith('actions/setup-node@'));
      expect(setupSteps.length, `${file} setup-node count`).toBeGreaterThan(0);
      for (const step of setupSteps) {
        expect(step.with, `${file} must use node-version-file`).toMatchObject({
          'node-version-file': '.nvmrc',
        });
        expect((step.with as Record<string, unknown>)['node-version']).toBeUndefined();
      }
    }
  });

  it('has a dedicated blocking pi-runtime-contract CI job included in the pipeline summary', () => {
    const workflow = parseYaml(
      readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8'),
    );
    const job = workflow.jobs?.['pi-runtime-contract'];
    expect(job).toBeDefined();
    expect(job?.['continue-on-error']).not.toBe(true);
    const commands = (job?.steps ?? []).map((step: { run?: string }) => step.run ?? '').join('\n');
    expect(commands).toContain('check:runtime-compat');
    expect(commands).toContain('check-models');
    expect(commands).toContain('check:pi-runtime-contract');

    const summaryNeeds = workflow.jobs?.summary?.needs;
    expect(summaryNeeds).toContain('pi-runtime-contract');
    const summaryScript = workflow.jobs?.summary?.steps
      ?.map((step: { run?: string }) => step.run ?? '')
      .join('\n');
    expect(summaryScript).toContain('needs.pi-runtime-contract.result');
  });

  it('verifies official Node checksums and runs packaged canaries before release uploads', () => {
    const downloadScript = readFileSync(join(ROOT, 'scripts', 'download-bundled-node.sh'), 'utf8');
    expect(downloadScript).toContain('NODE_VERSION="$(tr -d');
    expect(downloadScript).toContain('SHASUMS256.txt');
    expect(downloadScript).toContain('ACTUAL_SHA');

    const workflowSource = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    const releaseWorkflow = parseYaml(workflowSource);
    expect(workflowSource).toContain('SHASUMS256.txt');
    expect(workflowSource).toContain('Verify packaged Pi runtime contract (macOS)');
    expect(workflowSource).toContain('Verify installed Pi runtime contract (Windows)');

    const macCanary = workflowSource.indexOf('Verify packaged Pi runtime contract (macOS)');
    const macUpload = workflowSource.indexOf('Re-package and upload notarized artifacts');
    const windowsCanary = workflowSource.indexOf('Verify installed Pi runtime contract (Windows)');
    const windowsUpload = workflowSource.indexOf('Upload Windows updater artifact');
    expect(macCanary).toBeGreaterThan(0);
    expect(macCanary).toBeLessThan(macUpload);
    expect(windowsCanary).toBeGreaterThan(0);
    expect(windowsCanary).toBeLessThan(windowsUpload);

    expect(releaseWorkflow.jobs?.['prepare-release']).toBeUndefined();
    expect(releaseWorkflow.jobs?.release?.needs ?? []).not.toContain('prepare-release');
    const releaseSteps = releaseWorkflow.jobs?.release?.steps ?? [];
    const preActionCanaryIndex = releaseSteps.findIndex(
      (step: { name?: string }) => step.name === 'Verify Pi runtime contract before release action',
    );
    const tauriActions = releaseSteps.filter((step: { uses?: string }) =>
      String(step.uses ?? '').startsWith('tauri-apps/tauri-action@'),
    );
    expect(preActionCanaryIndex).toBeGreaterThanOrEqual(0);
    expect(tauriActions.length).toBeGreaterThan(0);
    for (const action of tauriActions) {
      expect(releaseSteps.indexOf(action)).toBeGreaterThan(preActionCanaryIndex);
      expect(action.with?.tagName).toBe('${{ github.ref_name }}');
      expect(action.with?.releaseDraft).toBe(true);
    }
    expect(preActionCanaryIndex).toBeLessThan(
      releaseSteps.findIndex((step: { run?: string }) =>
        String(step.run ?? '').includes('gh release upload'),
      ),
    );
  });

  it('stages the @orion/pi-runtime package before every canary that consumes it', () => {
    // test.yml: the pi-runtime-contract job stages before the canary runs
    // (the extended canary validates generated/, which is gitignored).
    const testWorkflow = parseYaml(
      readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8'),
    );
    const contractSteps = (testWorkflow.jobs?.['pi-runtime-contract']?.steps ?? []) as Array<{
      run?: string;
    }>;
    const stageIndex = contractSteps.findIndex((step) =>
      String(step.run ?? '').includes('stage:pi-runtime'),
    );
    const canaryIndex = contractSteps.findIndex((step) =>
      String(step.run ?? '').includes('check:pi-runtime-contract'),
    );
    const dormancyIndex = contractSteps.findIndex((step) =>
      String(step.run ?? '').includes('check:active-db-authority-dormancy'),
    );
    expect(stageIndex).toBeGreaterThanOrEqual(0);
    expect(dormancyIndex).toBeGreaterThanOrEqual(0);
    expect(canaryIndex).toBeGreaterThanOrEqual(0);
    expect(stageIndex).toBeLessThan(dormancyIndex);
    expect(stageIndex).toBeLessThan(canaryIndex);

    // unit shards run tests/unit/sidecar/scripts/pi-runtime-contract-canary.spec.ts,
    // which subprocess-runs the full canary against src-tauri/sidecar — they
    // must stage before vitest or the packaged-runtime validation fails.
    const unitSteps = (testWorkflow.jobs?.['unit-tests']?.steps ?? []) as Array<{ run?: string }>;
    const unitStageIndex = unitSteps.findIndex((step) =>
      String(step.run ?? '').includes('stage:pi-runtime'),
    );
    const unitTestIndex = unitSteps.findIndex((step) =>
      String(step.run ?? '').includes('vitest run'),
    );
    expect(unitStageIndex).toBeGreaterThanOrEqual(0);
    expect(unitTestIndex).toBeGreaterThanOrEqual(0);
    expect(unitStageIndex).toBeLessThan(unitTestIndex);

    // release.yml: the pre-action canary step (EXACT name preserved) stages
    // first, inside the same step, before invoking the canary.
    const releaseWorkflow = parseYaml(
      readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8'),
    );
    const releaseSteps = (releaseWorkflow.jobs?.release?.steps ?? []) as Array<{
      name?: string;
      run?: string;
    }>;
    const preAction = releaseSteps.find(
      (step) => step.name === 'Verify Pi runtime contract before release action',
    );
    expect(preAction).toBeDefined();
    const preActionRun = String(preAction?.run ?? '');
    expect(preActionRun).toContain('stage:pi-runtime');
    expect(preActionRun.indexOf('stage:pi-runtime')).toBeLessThan(
      preActionRun.indexOf('pi-runtime-contract-canary.mjs'),
    );
  });

  it('has NO flag-on CI legs — Pi is unconditional (migration scaffolding removed)', () => {
    // Task 10 removed the ORION_PI_ONLY flag entirely, so the dedicated flag-on
    // legs are gone: the offered-model gate (check-models) and the unit shard's
    // access-policy / feature-parity specs now cover Pi behavior unconditionally.
    // This is the inverse regression guard — the scaffolding legs must not return.
    const testWorkflow = parseYaml(
      readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8'),
    );
    const contractSteps = (testWorkflow.jobs?.['pi-runtime-contract']?.steps ?? []) as Array<{
      run?: string;
    }>;

    // stage:pi-runtime is RETAINED (the contract canary still needs the staged
    // package) and still precedes the contract leg.
    const stageIndex = contractSteps.findIndex((step) =>
      String(step.run ?? '').includes('stage:pi-runtime'),
    );
    expect(stageIndex).toBeGreaterThanOrEqual(0);
    const contractIndex = contractSteps.findIndex((step) =>
      String(step.run ?? '').includes('check:pi-runtime-contract'),
    );
    expect(contractIndex).toBeGreaterThan(stageIndex);

    // No leg may reference the removed flag or the deleted flag-on npm script.
    const removedLegMarkers = ['ORION_PI_ONLY', 'check-models:pi-only'];
    for (const step of contractSteps) {
      const run = String(step.run ?? '');
      for (const marker of removedLegMarkers) {
        expect(run, `removed flag-on leg reappeared: ${run}`).not.toContain(marker);
      }
    }
  });

  it('attests release provenance and requires it ONLY in bundle/installed canaries', () => {
    const releaseWorkflow = parseYaml(
      readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8'),
    );
    // Job-level export: staged provenance carries the exact release commit
    // (covers the pre-action staging AND tauri-action's prebuild restage on
    // both matrix platforms).
    expect(releaseWorkflow.jobs?.release?.env?.ORION_BUILD_SOURCE_COMMIT).toBe('${{ github.sha }}');

    const releaseSteps = (releaseWorkflow.jobs?.release?.steps ?? []) as Array<{
      name?: string;
      run?: string;
    }>;
    const stepRun = (name: string) =>
      String(releaseSteps.find((step) => step.name === name)?.run ?? '');
    // Bundle/installed canaries reject development-unattested…
    expect(stepRun('Verify packaged Pi runtime contract (macOS)')).toContain('--require-attested');
    expect(stepRun('Verify installed Pi runtime contract (Windows)')).toContain(
      '--require-attested',
    );
    // …while the pre-action canary (dev-shaped invocation) must keep
    // accepting development-unattested trees: no flag there.
    expect(stepRun('Verify Pi runtime contract before release action')).not.toContain(
      '--require-attested',
    );
  });

  it('hard-gates the staged package resources in the release bundle and force-includes them in tauri.conf.json', () => {
    const releaseSource = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    expect(releaseSource).toContain('"sidecar/orion-pi-runtime/package.json"');
    expect(releaseSource).toContain('"sidecar/orion-pi-runtime/generated/manifest.sha256"');

    // The explicit mapping makes the Rust build fail if the staged package is
    // missing (docs/architecture/tauri-resource-bundling.md).
    const tauriConf = JSON.parse(readFileSync(join(ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    expect(tauriConf.bundle.resources['sidecar/orion-pi-runtime/generated/']).toBe(
      'sidecar/orion-pi-runtime/generated/',
    );
  });

  // ───────────────────────── Spec 9 Task 14 ─────────────────────────
  //
  // Both release gates document WHY they omit --repo-root, so a naive
  // `not.toContain('--repo-root')` over the whole step body would match the
  // explanation rather than the invocation. Strip `#` comment lines (bash and
  // pwsh share the marker) so the assertions read the executable text only.
  const executableLines = (run: string) =>
    run
      .split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');

  // Release-side enforcement of the Task 11 absence definition. Until this
  // task, release.yml REQUIRED the Agent SDK inside Orion.app — Task 13
  // removed the dependency, so the presence gate had become unsatisfiable and
  // the next macOS release would have hard-failed at that step. These lock the
  // inverted contract: the SDK must be absent, and absence must be PROVEN by
  // the shared verifier on both platforms before anything ships.

  it('requires NO Claude Agent SDK path anywhere in the release workflow', () => {
    // The macOS bundle-resource hard gate used to list
    // `sidecar/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs` (removed) and its
    // darwin-arm64 sibling as REQUIRED. Task 13 deleted both from the
    // dependency tree; a release run would now fail "refusing to ship a broken
    // bundle" on files that are gone by design. Nothing in the release path may
    // demand the SDK again.
    const releaseSource = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    expect(releaseSource).not.toContain('@anthropic-ai');
    expect(releaseSource).not.toContain('claude-agent-sdk');
  });

  it('ships the absence verifier itself and hard-gates its presence in Orion.app', () => {
    // The bundle/installed gates below execute the verifier FROM the bundle, so
    // a bundling regression that dropped it would make the gate unrunnable.
    // Listing it in the same required[] array that guards the other packaged
    // scripts turns that into a loud, early failure.
    //
    // Assert inside the STEP BODY, not the whole file: a raw file-level
    // toContain() is satisfied by the string appearing in any comment, so
    // commenting the array entry out would keep this green.
    const releaseWorkflow = parseYaml(
      readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8'),
    );
    const releaseSteps = (releaseWorkflow.jobs?.release?.steps ?? []) as Array<{
      name?: string;
      run?: string;
    }>;
    const bundleGate = releaseSteps.find(
      (step) => step.name === 'Verify sidecar resources bundled in Orion.app',
    );
    expect(bundleGate, 'bundle-resource hard gate must exist').toBeDefined();
    const required = executableLines(String(bundleGate?.run ?? ''));
    expect(required).toContain('"sidecar/scripts/verify-claude-sdk-absence.mjs"');
    // The verifier refuses to scan a root with no package.json, and reads
    // package-lock.json for its lock-entry class — both are gate dependencies.
    expect(required).toContain('"sidecar/package.json"');
    expect(required).toContain('"sidecar/package-lock.json"');
  });

  it('proves Claude runtime absence in the macOS .app BEFORE signing and notarization', () => {
    const workflowSource = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    const releaseWorkflow = parseYaml(workflowSource);
    const releaseSteps = (releaseWorkflow.jobs?.release?.steps ?? []) as Array<{
      name?: string;
      run?: string;
      if?: string;
      'continue-on-error'?: boolean;
    }>;
    const stepIndex = (name: string) => releaseSteps.findIndex((step) => step.name === name);

    const absenceIndex = stepIndex('Verify Claude runtime absence in Orion.app');
    expect(absenceIndex, 'macOS absence gate step must exist').toBeGreaterThanOrEqual(0);

    // A gate that exists but never RUNS, or whose failure is swallowed, is not
    // a gate. Existence + position + flags are all satisfiable while the step
    // is disarmed, so pin reachability and failure propagation explicitly.
    expect(releaseSteps[absenceIndex]?.if, 'macOS gate must run on the macOS leg').toBe(
      "runner.os == 'macOS'",
    );
    expect(releaseSteps[absenceIndex]?.['continue-on-error']).not.toBe(true);

    const absenceRun = executableLines(String(releaseSteps[absenceIndex]?.run ?? ''));
    // Runs the SHARED verifier (one definition of absence, Task 11) against the
    // sidecar the .app actually embeds — not the repo working tree. Binding the
    // flag to its ARGUMENT is the point: `--sidecar-root src-tauri/sidecar`
    // would re-scan the tree CI already proved clean and tell us nothing about
    // the shipped bundle, while still containing both of those strings.
    expect(absenceRun).toContain('verify-claude-sdk-absence.mjs');
    expect(absenceRun).toContain('Orion.app/Contents/Resources');
    expect(absenceRun).toMatch(/--sidecar-root\s+"\$RES\/sidecar"/);
    // Scanning an installed bundle has no repo root to scan.
    expect(absenceRun).not.toContain('--repo-root');

    // Ordering: after the build produces the .app, and strictly before signing,
    // notarization and the notarized re-upload. (tauri-action itself uploads
    // DRAFT artifacts earlier — pre-existing structure this task leaves alone;
    // the existing resource and Pi-canary gates sit in the same position.)
    // Signing a bundle we have not yet proven clean is the failure mode this
    // ordering exists to prevent.
    const buildIndex = stepIndex('Build Tauri app (no notarization)');
    const signIndex = stepIndex('Sign all Mach-O binaries inside .app bundle');
    const notarizeIndex = stepIndex('Submit for notarization and wait');
    const uploadIndex = stepIndex('Re-package and upload notarized artifacts');
    expect(buildIndex).toBeGreaterThanOrEqual(0);
    expect(signIndex).toBeGreaterThanOrEqual(0);
    expect(absenceIndex).toBeGreaterThan(buildIndex);
    expect(absenceIndex).toBeLessThan(signIndex);
    expect(absenceIndex).toBeLessThan(notarizeIndex);
    expect(absenceIndex).toBeLessThan(uploadIndex);

    // The pre-existing Pi contract canary is PRESERVED, not replaced.
    expect(stepIndex('Verify packaged Pi runtime contract (macOS)')).toBeGreaterThanOrEqual(0);
  });

  it('proves Claude runtime absence in the INSTALLED Windows app before the updater upload', () => {
    const workflowSource = readFileSync(join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
    const releaseWorkflow = parseYaml(workflowSource);
    const releaseSteps = (releaseWorkflow.jobs?.release?.steps ?? []) as Array<{
      name?: string;
      run?: string;
      if?: string;
      'continue-on-error'?: boolean;
    }>;
    const stepIndex = (name: string) => releaseSteps.findIndex((step) => step.name === name);

    const absenceIndex = stepIndex('Verify Claude runtime absence in the installed Windows app');
    expect(absenceIndex, 'Windows absence gate step must exist').toBeGreaterThanOrEqual(0);

    // Same disarm surface as the macOS gate — pin reachability and failure
    // propagation, not just presence.
    expect(releaseSteps[absenceIndex]?.if, 'Windows gate must run on the Windows leg').toBe(
      "runner.os == 'Windows'",
    );
    expect(releaseSteps[absenceIndex]?.['continue-on-error']).not.toBe(true);

    const absenceRun = executableLines(String(releaseSteps[absenceIndex]?.run ?? ''));
    expect(absenceRun).toContain('verify-claude-sdk-absence.mjs');
    // As on macOS, bind the flag to its argument: $sidecarRoot is derived from
    // $installDir (the NSIS-extracted tree), so locking the name locks the root.
    expect(absenceRun).toMatch(/--sidecar-root\s+\$sidecarRoot/);
    expect(absenceRun).toContain('$installDir');
    expect(absenceRun).not.toContain('--repo-root');

    // pwsh does NOT fail a step on a native command's non-zero exit, so this
    // explicit check is what makes the Windows gate fail-closed at all. Without
    // it the verifier could report violations and the release would sail on.
    expect(absenceRun).toContain('$LASTEXITCODE -ne 0');
    expect(absenceRun).toContain("$ErrorActionPreference = 'Stop'");

    // Windows checks the tree NSIS actually extracts onto disk, so the gate
    // sees what a user would get — not the pre-install staging directory.
    const installIndex = stepIndex('Verify installed Pi runtime contract (Windows)');
    expect(installIndex).toBeGreaterThanOrEqual(0);
    expect(absenceIndex).toBeGreaterThan(installIndex);
    expect(absenceIndex).toBeLessThan(stepIndex('Upload Windows updater artifact'));

    // The install step must leave the extracted tree in place for this gate —
    // if it cleaned up, this gate would find nothing and (because it throws on
    // a missing tree) fail closed rather than pass vacuously. The last consumer
    // owns the cleanup instead.
    //
    // The install step keeps its PRE-install wipe (fresh-dir hygiene); what it
    // must not do is tear the tree down again afterwards. Position says which:
    // every Remove-Item there has to precede the install itself. Assert the
    // wipe EXISTS first — `lastIndexOf` returns -1 when it is absent, which
    // would otherwise satisfy the ordering comparison vacuously.
    const installRun = executableLines(String(releaseSteps[installIndex]?.run ?? ''));
    expect(installRun).toContain('Remove-Item $installDir');
    expect(installRun.lastIndexOf('Remove-Item $installDir')).toBeLessThan(
      installRun.indexOf('Start-Process'),
    );
    expect(absenceRun).toContain('Remove-Item $installDir -Recurse');
    // Fail closed if the install step ever stops leaving the tree behind.
    expect(absenceRun).toContain('throw "Installed app tree not found');
  });

  it('proves Claude runtime absence in the source tree as a blocking CI gate', () => {
    const testWorkflow = parseYaml(
      readFileSync(join(ROOT, '.github', 'workflows', 'test.yml'), 'utf8'),
    );
    const job = testWorkflow.jobs?.['pi-runtime-contract'];
    expect(job).toBeDefined();
    expect(job?.['continue-on-error']).not.toBe(true);

    const steps = (job?.steps ?? []) as Array<{ run?: string }>;
    const absenceIndex = steps.findIndex((step) =>
      String(step.run ?? '').includes('check:claude-absence'),
    );
    expect(absenceIndex, 'CI absence gate must exist in pi-runtime-contract').toBeGreaterThanOrEqual(
      0,
    );

    // The npm script is the single documented entry point, so local runs and CI
    // cannot drift apart on flags.
    const packageJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const script = String(packageJson.scripts?.['check:claude-absence'] ?? '');
    expect(script).toContain('verify-claude-sdk-absence.mjs');
    expect(script).toContain('--repo-root');
    expect(script).toContain('--sidecar-root');
  });
});
