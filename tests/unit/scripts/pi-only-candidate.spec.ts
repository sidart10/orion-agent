/**
 * Spec 8 (Phase C, C1) — slim attested candidate build wrapper +
 * digest-bound bundle verifier.
 *
 *  - scripts/build-pi-only-candidate.mjs: clean-commit release build ritual.
 *    Refuses a dirty tree, exports ORION_BUILD_SOURCE_COMMIT=HEAD into the
 *    build, refuses builds that mutate tracked files, and refuses bundles
 *    whose bundled generated/build-provenance.json does not attest HEAD.
 *  - scripts/verify-pi-only-bundle.mjs: slim verifier over a built .app —
 *    validates the staged @orion/pi-runtime inventory (manifest.json +
 *    detached manifest.sha256), locked Pi package resolution from the
 *    INSTALLED sidecar, bundle containment (no runtime resource escaping the
 *    .app), and writes a digest-bound bundle-attestation.json.
 *
 * Spec 9 (Task 11) added the Claude-SDK absence gate: the verifier now
 * REFUSES a bundle whose installed sidecar still carries the Agent SDK (or a
 * Claude-only runtime module), and records the result as `absenceScan` in a
 * schemaVersion-2 attestation. The shared definition of "absent" lives in
 * src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs (see
 * tests/unit/scripts/verify-claude-sdk-absence.spec.ts for its own contract).
 *
 * Hermetic: every fixture lives in a mkdtemp dir; git operations run against
 * a throwaway local repo; the "build" is an injected stub. No network, no
 * real release build, no writes outside the temp dirs.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import {
  candidateTauriBuildArgs,
  runCandidateBuild,
} from '../../../scripts/build-pi-only-candidate.mjs';
import {
  assertAttestationFresh,
  computeBundleDigests,
  verifyPiOnlyBundle,
} from '../../../scripts/verify-pi-only-bundle.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');

const sha256Hex = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Init a throwaway local git repo with one clean commit. */
function initRepo(dir: string) {
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  execFileSync('git', ['init', '-q', dir], { encoding: 'utf8' });
  git('config', 'user.email', 'spec8@example.invalid');
  git('config', 'user.name', 'Spec8 Fixture');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'README.md'), 'candidate fixture\n');
  git('add', 'README.md');
  git('commit', '-q', '-m', 'init');
  return git;
}

/**
 * Stage a synthetic generated/ payload tree with a Contract-7-shaped
 * manifest (bytewise-sorted entries, detached manifest.sha256 of the exact
 * manifest bytes + one trailing newline) and build provenance.
 */
function writeGenerated(
  generatedDir: string,
  opts: { sourceCommit: string; payloads?: Record<string, string> },
) {
  const entries: Array<{ path: string; bytes: number; mode: string; sha256: string }> = [];
  const put = (rel: string, content: string) => {
    const abs = join(generatedDir, ...rel.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
    entries.push({
      path: rel,
      bytes: Buffer.byteLength(content),
      mode: (statSync(abs).mode & 0o777).toString(8),
      sha256: sha256Hex(Buffer.from(content)),
    });
  };
  const payloads = opts.payloads ?? {
    'skills/demo-skill/SKILL.md': '# Demo skill\n',
    'system/orion-core.md': 'OPAQUE SYSTEM FRAGMENT\n',
  };
  for (const [rel, content] of Object.entries(payloads)) put(rel, content);
  put(
    'build-provenance.json',
    `${JSON.stringify({ schemaVersion: 1, sourceCommit: opts.sourceCommit }, null, 2)}\n`,
  );
  entries.sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')));
  const manifestBytes = Buffer.from(
    `${JSON.stringify({ schemaVersion: 1, entries }, null, 2)}\n`,
    'utf8',
  );
  writeFileSync(join(generatedDir, 'manifest.json'), manifestBytes);
  writeFileSync(join(generatedDir, 'manifest.sha256'), `${sha256Hex(manifestBytes)}\n`);
}

/** Build a minimal synthetic installed .app bundle. */
function makeAppFixture(
  root: string,
  opts: { sourceCommit?: string; withLegacySdk?: boolean } = {},
) {
  const sourceCommit = opts.sourceCommit ?? 'a'.repeat(40);
  const appPath = join(root, 'Orion.app');
  const resourcesDir = join(appPath, 'Contents', 'Resources');
  const macosDir = join(appPath, 'Contents', 'MacOS');
  const sidecarDir = join(resourcesDir, 'sidecar');
  mkdirSync(macosDir, { recursive: true });
  mkdirSync(sidecarDir, { recursive: true });

  writeFileSync(
    join(appPath, 'Contents', 'Info.plist'),
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<plist version="1.0"><dict>',
      '  <key>CFBundleExecutable</key><string>Orion</string>',
      '  <key>CFBundleShortVersionString</key><string>0.1.33</string>',
      '</dict></plist>',
      '',
    ].join('\n'),
  );
  writeFileSync(join(macosDir, 'Orion'), 'ORION-EXECUTABLE-BYTES\n');

  // Installed sidecar with exact Pi pins + resolvable installed packages
  // (nested compat copy mirrors the shipped shrinkwrap layout).
  writeFileSync(
    join(sidecarDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'orion-sidecar-fixture',
        dependencies: {
          '@earendil-works/pi-ai': '1.2.3',
          '@earendil-works/pi-coding-agent': '4.5.6',
        },
      },
      null,
      2,
    )}\n`,
  );
  const codingAgentRoot = join(sidecarDir, 'node_modules', '@earendil-works', 'pi-coding-agent');
  mkdirSync(join(codingAgentRoot, 'dist'), { recursive: true });
  writeFileSync(join(codingAgentRoot, 'dist', 'index.js'), '// pi-coding-agent stub\n');
  writeFileSync(
    join(codingAgentRoot, 'package.json'),
    `${JSON.stringify({ name: '@earendil-works/pi-coding-agent', version: '4.5.6' }, null, 2)}\n`,
  );
  const nestedPiAi = join(codingAgentRoot, 'node_modules', '@earendil-works', 'pi-ai');
  mkdirSync(join(nestedPiAi, 'dist'), { recursive: true });
  writeFileSync(join(nestedPiAi, 'dist', 'compat.js'), '// pi-ai compat stub\n');
  writeFileSync(
    join(nestedPiAi, 'package.json'),
    `${JSON.stringify({ name: '@earendil-works/pi-ai', version: '1.2.3' }, null, 2)}\n`,
  );

  const packageRoot = join(sidecarDir, 'orion-pi-runtime');
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(
    join(packageRoot, 'package.json'),
    `${JSON.stringify({ name: '@orion/pi-runtime', private: true, version: '0.1.0' }, null, 2)}\n`,
  );
  writeGenerated(join(packageRoot, 'generated'), { sourceCommit });

  if (opts.withLegacySdk) {
    const sdkDir = join(sidecarDir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
    mkdirSync(sdkDir, { recursive: true });
    writeFileSync(join(sdkDir, 'sdk.mjs'), '// legacy sdk stub\n');
  }

  return { appPath, resourcesDir, sidecarDir, packageRoot, sourceCommit };
}

// ---------------------------------------------------------------------------
// C1.1 — build wrapper
// ---------------------------------------------------------------------------

describe('build-pi-only-candidate (attested build wrapper)', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-candidate-spec-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('refuses a dirty working tree without invoking the build', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    writeFileSync(join(repo, 'uncommitted.txt'), 'dirty\n');
    let buildInvoked = false;
    await expect(
      runCandidateBuild({
        repoRoot: repo,
        platform: 'darwin',
        build: async () => {
          buildInvoked = true;
        },
      }),
    ).rejects.toThrow(/working tree|clean/i);
    expect(buildInvoked).toBe(false);
  });

  it('fails with a clear message on non-macOS platforms instead of crashing', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    await expect(
      runCandidateBuild({ repoRoot: repo, platform: 'linux', build: async () => {} }),
    ).rejects.toThrow(/macOS/);
  });

  it('exports ORION_BUILD_SOURCE_COMMIT=HEAD and accepts a HEAD-attested bundle', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
    }).trim();
    const bundleRoot = join(repo, 'src-tauri', 'target', 'release', 'bundle', 'macos');
    let seenSourceCommit: string | undefined;
    const result = await runCandidateBuild({
      repoRoot: repo,
      platform: 'darwin',
      build: async ({ env }: { env: Record<string, string | undefined> }) => {
        seenSourceCommit = env.ORION_BUILD_SOURCE_COMMIT;
        mkdirSync(bundleRoot, { recursive: true });
        makeAppFixture(bundleRoot, { sourceCommit: env.ORION_BUILD_SOURCE_COMMIT });
      },
      verifySignature: async () => {},
    });
    expect(seenSourceCommit).toBe(head);
    expect(result.sourceCommit).toBe(head);
    expect(existsSync(result.appPath)).toBe(true);
  });

  it('uses an app-only ad-hoc-signed local bundle without updater secrets', () => {
    const localConfig = {
      bundle: {
        createUpdaterArtifacts: false,
        macOS: {
          signingIdentity: '-',
          entitlements: 'Entitlements.plist',
        },
      },
    };
    const args = candidateTauriBuildArgs();

    expect(args).toEqual([
      'run',
      'tauri:build',
      '--',
      '--bundles',
      'app',
      '--config',
      JSON.stringify(localConfig),
    ]);
  });

  it('defaults to codesign --verify --deep --strict for the built app', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    const bundleRoot = join(repo, 'src-tauri', 'target', 'release', 'bundle', 'macos');
    let invocation: { file: string; args: string[] } | null = null;

    const result = await runCandidateBuild({
      repoRoot: repo,
      platform: 'darwin',
      build: async ({ env }: { env: Record<string, string | undefined> }) => {
        mkdirSync(bundleRoot, { recursive: true });
        makeAppFixture(bundleRoot, { sourceCommit: env.ORION_BUILD_SOURCE_COMMIT });
      },
      signatureExec: (file: string, args: string[]) => {
        invocation = { file, args };
      },
    });

    expect(invocation).toEqual({
      file: 'codesign',
      args: ['--verify', '--deep', '--strict', result.appPath],
    });
  });

  it('verifies the built app signature before accepting the candidate', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    const bundleRoot = join(repo, 'src-tauri', 'target', 'release', 'bundle', 'macos');
    let verifiedPath: string | null = null;

    const result = await runCandidateBuild({
      repoRoot: repo,
      platform: 'darwin',
      build: async ({ env }: { env: Record<string, string | undefined> }) => {
        mkdirSync(bundleRoot, { recursive: true });
        makeAppFixture(bundleRoot, { sourceCommit: env.ORION_BUILD_SOURCE_COMMIT });
      },
      verifySignature: async (appPath: string) => {
        verifiedPath = appPath;
      },
    });

    expect(verifiedPath).toBe(result.appPath);
  });

  it('refuses the candidate when signature verification fails', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    const bundleRoot = join(repo, 'src-tauri', 'target', 'release', 'bundle', 'macos');

    await expect(
      runCandidateBuild({
        repoRoot: repo,
        platform: 'darwin',
        build: async ({ env }: { env: Record<string, string | undefined> }) => {
          mkdirSync(bundleRoot, { recursive: true });
          makeAppFixture(bundleRoot, { sourceCommit: env.ORION_BUILD_SOURCE_COMMIT });
        },
        verifySignature: async () => {
          throw new Error('invalid signature');
        },
      }),
    ).rejects.toThrow(/invalid signature/);
  });

  it('refuses a bundle attested as development-unattested', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    const bundleRoot = join(repo, 'src-tauri', 'target', 'release', 'bundle', 'macos');
    await expect(
      runCandidateBuild({
        repoRoot: repo,
        platform: 'darwin',
        build: async () => {
          mkdirSync(bundleRoot, { recursive: true });
          makeAppFixture(bundleRoot, { sourceCommit: 'development-unattested' });
        },
        verifySignature: async () => {},
      }),
    ).rejects.toThrow(/development-unattested/);
  });

  it('refuses a bundle whose provenance attests a different commit than HEAD', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    const bundleRoot = join(repo, 'src-tauri', 'target', 'release', 'bundle', 'macos');
    await expect(
      runCandidateBuild({
        repoRoot: repo,
        platform: 'darwin',
        build: async () => {
          mkdirSync(bundleRoot, { recursive: true });
          makeAppFixture(bundleRoot, { sourceCommit: 'b'.repeat(40) });
        },
        verifySignature: async () => {},
      }),
    ).rejects.toThrow(/sourceCommit|HEAD/i);
  });

  it('refuses a build that mutated tracked files', async () => {
    const repo = join(workDir, 'repo');
    mkdirSync(repo);
    initRepo(repo);
    const bundleRoot = join(repo, 'src-tauri', 'target', 'release', 'bundle', 'macos');
    await expect(
      runCandidateBuild({
        repoRoot: repo,
        platform: 'darwin',
        build: async ({ env }: { env: Record<string, string | undefined> }) => {
          writeFileSync(join(repo, 'README.md'), 'mutated by the build\n');
          mkdirSync(bundleRoot, { recursive: true });
          makeAppFixture(bundleRoot, { sourceCommit: env.ORION_BUILD_SOURCE_COMMIT });
        },
        verifySignature: async () => {},
      }),
    ).rejects.toThrow(/mutated tracked/i);
  });
});

// ---------------------------------------------------------------------------
// C1.2 — slim bundle verifier + digest-bound attestation
// ---------------------------------------------------------------------------

describe('verify-pi-only-bundle (slim digest-bound verifier)', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'orion-pi-verify-spec-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('writes a digest-bound bundle-attestation.json for a valid bundle', () => {
    const { appPath, sourceCommit } = makeAppFixture(workDir);
    const outPath = join(workDir, 'proof', 'bundle-attestation.json');
    const { attestation, attestationPath } = verifyPiOnlyBundle({ appPath, outPath });
    expect(attestationPath).toBe(outPath);
    const onDisk = JSON.parse(readFileSync(outPath, 'utf8'));
    expect(onDisk.schemaVersion).toBe(2); // Spec 9 Task 11 added absenceScan
    expect(onDisk.appPath).toBe(resolve(appPath));
    expect(onDisk.version).toBe('0.1.33');
    // sourceCommit is read ONLY from the bundled build-provenance.json.
    expect(onDisk.sourceCommit).toBe(sourceCommit);
    for (const field of [
      'executableSha256',
      'resourceInventorySha256',
      'packageManifestSha256',
      'detachedManifestSha256',
      'auxiliaryInventorySha256',
      'bundleSha256',
    ]) {
      expect(onDisk[field]).toMatch(/^[0-9a-f]{64}$/);
      expect(onDisk[field]).toBe(attestation[field as keyof typeof attestation]);
    }
    // The digests are reproducible from the bundle alone.
    expect(computeBundleDigests(appPath).bundleSha256).toBe(onDisk.bundleSha256);
  });

  it('REFUSES development-unattested provenance', () => {
    const { appPath } = makeAppFixture(workDir, {
      sourceCommit: 'development-unattested',
    });
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /development-unattested/,
    );
  });

  it('fails when a single staged payload byte is tampered (digest-bound)', () => {
    const { appPath, packageRoot } = makeAppFixture(workDir);
    const outPath = join(workDir, 'att.json');
    verifyPiOnlyBundle({ appPath, outPath });
    const payload = join(packageRoot, 'generated', 'skills', 'demo-skill', 'SKILL.md');
    writeFileSync(payload, '# Demo skilL\n'); // one byte flipped
    expect(() => verifyPiOnlyBundle({ appPath, outPath })).toThrow(/sha256|mismatch/i);
  });

  it('M4: fails typed on a directory symlink ALIASING an already-walked bundle directory', () => {
    const { appPath } = makeAppFixture(workDir);
    const resourcesDir = join(appPath, 'Contents', 'Resources');
    // In-bundle target, so containment passes — only the revisit guard can
    // catch the duplicate walk.
    symlinkSync(join(resourcesDir, 'sidecar'), join(resourcesDir, 'sidecar-alias'));
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /symlink cycle|aliased directory/i,
    );
  });

  it('M4: fails typed on a symlink CYCLE (child link back to an ancestor directory)', () => {
    const { appPath } = makeAppFixture(workDir);
    const resourcesDir = join(appPath, 'Contents', 'Resources');
    symlinkSync(resourcesDir, join(resourcesDir, 'loop'));
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /symlink cycle|aliased directory/i,
    );
  });

  it('L9: missing generated/manifest.json fails in house style, not raw ENOENT', () => {
    const { appPath, packageRoot } = makeAppFixture(workDir);
    rmSync(join(packageRoot, 'generated', 'manifest.json'));
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /missing staged manifest\.json/i,
    );
  });

  it('L9: missing generated/manifest.sha256 fails in house style, not raw ENOENT', () => {
    const { appPath, packageRoot } = makeAppFixture(workDir);
    rmSync(join(packageRoot, 'generated', 'manifest.sha256'));
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /missing detached manifest hash/i,
    );
  });

  it('fails on unlisted payloads smuggled under generated/', () => {
    const { appPath, packageRoot } = makeAppFixture(workDir);
    writeFileSync(join(packageRoot, 'generated', 'smuggled.md'), 'not in manifest\n');
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /unlisted/i,
    );
  });

  it('fails when locked Pi package versions do not match the installed sidecar pins', () => {
    const { appPath, sidecarDir } = makeAppFixture(workDir);
    const nestedPiAiPkg = join(
      sidecarDir,
      'node_modules',
      '@earendil-works',
      'pi-coding-agent',
      'node_modules',
      '@earendil-works',
      'pi-ai',
      'package.json',
    );
    writeFileSync(
      nestedPiAiPkg,
      `${JSON.stringify({ name: '@earendil-works/pi-ai', version: '9.9.9' }, null, 2)}\n`,
    );
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /pi-ai/,
    );
  });

  it('assertAttestationFresh passes while fresh and throws after the executable changes', () => {
    const { appPath } = makeAppFixture(workDir);
    const outPath = join(workDir, 'att.json');
    verifyPiOnlyBundle({ appPath, outPath });
    expect(() => assertAttestationFresh(outPath, appPath)).not.toThrow();
    writeFileSync(join(appPath, 'Contents', 'MacOS', 'Orion'), 'TAMPERED-EXECUTABLE-BYTES\n');
    expect(() => assertAttestationFresh(outPath, appPath)).toThrow(/stale|mismatch/i);
  });

  it('F7: assertAttestationFresh throws after Contents/Info.plist changes', () => {
    const { appPath } = makeAppFixture(workDir);
    const outPath = join(workDir, 'att.json');
    verifyPiOnlyBundle({ appPath, outPath });
    expect(() => assertAttestationFresh(outPath, appPath)).not.toThrow();
    const plistPath = join(appPath, 'Contents', 'Info.plist');
    writeFileSync(plistPath, readFileSync(plistPath, 'utf8').replace('0.1.33', '9.9.99'));
    expect(() => assertAttestationFresh(outPath, appPath)).toThrow(/stale|mismatch/i);
  });

  it('F7: assertAttestationFresh throws after a file lands under Contents/Frameworks/', () => {
    const { appPath } = makeAppFixture(workDir);
    const outPath = join(workDir, 'att.json');
    verifyPiOnlyBundle({ appPath, outPath });
    const frameworksDir = join(appPath, 'Contents', 'Frameworks');
    mkdirSync(frameworksDir, { recursive: true });
    writeFileSync(join(frameworksDir, 'libinjected.dylib'), 'INJECTED-DYLIB-BYTES\n');
    expect(() => assertAttestationFresh(outPath, appPath)).toThrow(/stale|mismatch/i);
  });

  it('F7: assertAttestationFresh throws after an extra binary lands in Contents/MacOS/', () => {
    const { appPath } = makeAppFixture(workDir);
    const outPath = join(workDir, 'att.json');
    verifyPiOnlyBundle({ appPath, outPath });
    writeFileSync(join(appPath, 'Contents', 'MacOS', 'helper'), 'EXTRA-BINARY-BYTES\n');
    expect(() => assertAttestationFresh(outPath, appPath)).toThrow(/stale|mismatch/i);
  });

  it('F7: an existing Frameworks tree is digest-bound (swapping a dylib goes stale)', () => {
    const { appPath } = makeAppFixture(workDir);
    const frameworksDir = join(appPath, 'Contents', 'Frameworks');
    mkdirSync(frameworksDir, { recursive: true });
    writeFileSync(join(frameworksDir, 'libreal.dylib'), 'REAL-DYLIB-BYTES\n');
    const outPath = join(workDir, 'att.json');
    verifyPiOnlyBundle({ appPath, outPath });
    expect(() => assertAttestationFresh(outPath, appPath)).not.toThrow();
    writeFileSync(join(frameworksDir, 'libreal.dylib'), 'SWAPPED-DYLIB-BYTES\n');
    expect(() => assertAttestationFresh(outPath, appPath)).toThrow(/stale|mismatch/i);
  });

  it('F9: REFUSES a manifest entry path with .. segments (path traversal)', () => {
    const { appPath, packageRoot } = makeAppFixture(workDir);
    const generatedDir = join(packageRoot, 'generated');
    // Plant a real file OUTSIDE generated/ that the traversal entry points at,
    // with matching bytes/sha256 — pre-fix this verified clean.
    const escapeContent = 'ESCAPED-PAYLOAD\n';
    writeFileSync(join(packageRoot, 'escape.md'), escapeContent);
    const manifest = JSON.parse(readFileSync(join(generatedDir, 'manifest.json'), 'utf8'));
    manifest.entries.push({
      path: '../escape.md',
      bytes: Buffer.byteLength(escapeContent),
      mode: '644',
      sha256: sha256Hex(Buffer.from(escapeContent)),
    });
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    writeFileSync(join(generatedDir, 'manifest.json'), manifestBytes);
    writeFileSync(join(generatedDir, 'manifest.sha256'), `${sha256Hex(manifestBytes)}\n`);
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /traver|absolute|\.\./i,
    );
  });

  // F9 re-verify MINOR-1: the refusal implements seven forms; pin the four
  // that the two full-fixture cases above don't cover, so a refactor cannot
  // silently drop them.
  it.each([
    ['backslash form', 'generated\\evil.md'],
    ['drive-letter form', 'C:/evil.md'],
    ['dot segment', './escape.md'],
    ['empty segment', 'generated//evil.md'],
  ])('F9: REFUSES a manifest entry path with a %s', (_label, hostilePath) => {
    const { appPath, packageRoot } = makeAppFixture(workDir);
    const generatedDir = join(packageRoot, 'generated');
    const manifest = JSON.parse(readFileSync(join(generatedDir, 'manifest.json'), 'utf8'));
    manifest.entries.push({ path: hostilePath, bytes: 1, mode: '644', sha256: '0'.repeat(64) });
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    writeFileSync(join(generatedDir, 'manifest.json'), manifestBytes);
    writeFileSync(join(generatedDir, 'manifest.sha256'), `${sha256Hex(manifestBytes)}\n`);
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /traver|absolute|\.\./i,
    );
  });

  it('F9: REFUSES an absolute manifest entry path', () => {
    const { appPath, packageRoot } = makeAppFixture(workDir);
    const generatedDir = join(packageRoot, 'generated');
    const manifest = JSON.parse(readFileSync(join(generatedDir, 'manifest.json'), 'utf8'));
    manifest.entries.push({
      path: '/etc/hosts',
      bytes: 1,
      mode: '644',
      sha256: '0'.repeat(64),
    });
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    writeFileSync(join(generatedDir, 'manifest.json'), manifestBytes);
    writeFileSync(join(generatedDir, 'manifest.sha256'), `${sha256Hex(manifestBytes)}\n`);
    expect(() => verifyPiOnlyBundle({ appPath, outPath: join(workDir, 'att.json') })).toThrow(
      /traver|absolute|\.\./i,
    );
  });

  // -------------------------------------------------------------------------
  // Spec 9, Task 11 — Claude Agent SDK absence is now a bundle gate.
  // -------------------------------------------------------------------------

  it('REFUSES a bundle whose installed sidecar still carries the Claude Agent SDK', () => {
    const withSdk = makeAppFixture(join(workDir, 'with'), { withLegacySdk: true });
    expect(() =>
      verifyPiOnlyBundle({
        appPath: withSdk.appPath,
        outPath: join(workDir, 'with-att.json'),
      }),
    ).toThrow(/Claude Agent SDK runtime/i);
    // Refused BEFORE minting an attestation.
    expect(existsSync(join(workDir, 'with-att.json'))).toBe(false);
  });

  it('records a passing absenceScan in the attestation when the SDK is absent', () => {
    const withoutSdk = makeAppFixture(join(workDir, 'without'), { withLegacySdk: false });
    const { attestation } = verifyPiOnlyBundle({
      appPath: withoutSdk.appPath,
      outPath: join(workDir, 'without-att.json'),
    });
    expect(attestation.schemaVersion).toBe(2);
    expect(attestation.absenceScan).toMatchObject({
      ok: true,
      violationCount: 0,
      scannedRoot: 'Contents/Resources/sidecar',
    });
    expect(typeof attestation.absenceScan.scannerVersion).toBe('number');
  });

  it('REFUSES a bundle carrying a Claude-only runtime module under the sidecar', () => {
    const fixture = makeAppFixture(join(workDir, 'runtime-module'));
    const queryDir = join(fixture.sidecarDir, 'query');
    mkdirSync(queryDir, { recursive: true });
    writeFileSync(join(queryDir, 'run-claude-engine.mjs'), '// legacy engine\n');
    expect(() =>
      verifyPiOnlyBundle({
        appPath: fixture.appPath,
        outPath: join(workDir, 'runtime-module-att.json'),
      }),
    ).toThrow(/run-claude-engine\.mjs/);
  });

  it('assertAttestationFresh refuses an attestation with no passing absence scan', () => {
    const fixture = makeAppFixture(join(workDir, 'legacy-att'));
    const attestationPath = join(workDir, 'legacy-att.json');
    const { attestation } = verifyPiOnlyBundle({ appPath: fixture.appPath, outPath: attestationPath });
    // Simulate a schemaVersion-1 attestation minted before the absence scan.
    const { absenceScan: _dropped, ...legacy } = attestation as Record<string, unknown>;
    writeFileSync(attestationPath, `${JSON.stringify({ ...legacy, schemaVersion: 1 }, null, 2)}\n`);
    expect(() => assertAttestationFresh(attestationPath, fixture.appPath)).toThrow(
      /absence scan/i,
    );
  });

  it('assertAttestationFresh refuses an attestation minted by an older absence scanner', () => {
    const fixture = makeAppFixture(join(workDir, 'stale-scanner'));
    const attestationPath = join(workDir, 'stale-scanner.json');
    const { attestation } = verifyPiOnlyBundle({ appPath: fixture.appPath, outPath: attestationPath });
    // A scanner bump widens what "absent" means — the old pass must be re-earned.
    const stale = {
      ...attestation,
      absenceScan: { ...attestation.absenceScan, scannerVersion: attestation.absenceScan.scannerVersion - 1 },
    };
    writeFileSync(attestationPath, `${JSON.stringify(stale, null, 2)}\n`);
    expect(() => assertAttestationFresh(attestationPath, fixture.appPath)).toThrow(
      /absence scanner v/i,
    );
  });
});

// ---------------------------------------------------------------------------
// npm wiring
// ---------------------------------------------------------------------------

describe('package.json wiring (C1)', () => {
  it('exposes build:pi-only-candidate and verify:pi-only-bundle scripts', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['build:pi-only-candidate']).toBe('node scripts/build-pi-only-candidate.mjs');
    expect(pkg.scripts['verify:pi-only-bundle']).toBe('node scripts/verify-pi-only-bundle.mjs');
  });
});
