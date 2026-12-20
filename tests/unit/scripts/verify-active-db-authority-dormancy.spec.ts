// @vitest-environment node

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  ACTIVE_DATABASE_DORMANCY_MANIFEST_RELATIVE,
  EXPECTED_ACTIVE_DATABASE_BOUNDARIES,
  FROZEN_DORMANT_CORE_SHA256,
  FROZEN_DORMANT_CORE_SIZE_BYTES,
  attestActiveDatabaseDormancy,
  attestPackagedTree,
} from '../../../src-tauri/sidecar/scripts/verify-active-db-authority-dormancy.mjs';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');
const SCRIPT = join(
  ROOT,
  'src-tauri',
  'sidecar',
  'scripts',
  'verify-active-db-authority-dormancy.mjs',
);
const TICKET_3B_TRANSITION = join(
  ROOT,
  'docs',
  'architecture',
  'spec9-ticket-3b-active-database-cutover.md',
);
const roots: string[] = [];

const cleanBoundaryContents: Record<string, string> = {
  'src-tauri/sidecar/lib/active-database-publication-core.mjs': readFileSync(
    join(ROOT, 'src-tauri/sidecar/lib/active-database-publication-core.mjs'),
    'utf8',
  ),
  'src-tauri/sidecar/lib/active-database-publication-runtime.mjs': `
import { createActiveDatabasePublicationController } from './active-database-publication-core.mjs';
export function initializeActiveDatabasePublicationRuntime(options) {
  return createActiveDatabasePublicationController(options);
}
`,
  'src-tauri/sidecar/lib/active-database-authority.mjs': `
export class ActiveDatabaseAuthorityError extends Error {}
export function isActiveDatabaseAuthorityError(error) { return error instanceof ActiveDatabaseAuthorityError; }
export function withActiveDatabaseAuthority(_authority, fn) { return fn(); }
export function withUnboundActiveDatabaseAuthority(fn) { return fn(); }
`,
  'src-tauri/sidecar/query/query-profile-authority-ingress.mjs': `
export function dispatchQueryCommand(command) {
  return command.options?.activeDatabaseAuthority ?? null;
}
`,
  'src-tauri/sidecar/sdk-runner.mjs': 'export const PROTOCOL_VERSION = 3;\n',
  'src-tauri/src/db/active_database_publication.rs': `
pub(crate) struct ProfileDatabasePublicationV1;
#[cfg(test)] pub(super) fn snapshot_for_test() {}
`,
  'src-tauri/src/db/mod.rs':
    'mod active_database_publication;\npub(crate) use active_database_publication::ProfileDatabasePublicationV1;\n',
  'src-tauri/src/sidecar/events.rs': 'pub const SUPPORTED_PROTOCOL_VERSION: u32 = 3;\n',
  'src-tauri/src/sidecar/types.rs': `
pub struct QueryOptions {
    pub active_database_authority: Option<ActiveDatabaseAuthority>,
}
`,
  'src-tauri/tauri.conf.json': JSON.stringify({
    bundle: { resources: { 'sidecar/': 'sidecar/' } },
  }),
};

function sha256(contents: Buffer | string) {
  return createHash('sha256').update(contents).digest('hex');
}

function write(root: string, relativePath: string, contents: string | Buffer) {
  const absolutePath = join(root, relativePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, contents);
  chmodSync(absolutePath, 0o644);
  return absolutePath;
}

function buildManifest(root: string) {
  const entries = EXPECTED_ACTIVE_DATABASE_BOUNDARIES.map(({ path, role }) => ({
    path,
    role,
    sha256: sha256(readFileSync(join(root, path))),
    mode: '0644',
  }));
  return {
    schemaVersion: 1,
    threatModel: 'accidental-static-drift',
    entryCount: entries.length,
    entries,
  };
}

function createSourceFixture() {
  const root = mkdtempSync(join(tmpdir(), 'orion-active-db-manifest-'));
  roots.push(root);
  write(root, 'package.json', JSON.stringify({ private: true }));
  for (const boundary of EXPECTED_ACTIVE_DATABASE_BOUNDARIES) {
    const contents = cleanBoundaryContents[boundary.path];
    if (contents === undefined) throw new Error(`Missing fixture contents for ${boundary.path}`);
    write(root, boundary.path, contents);
  }
  const manifest = buildManifest(root);
  write(root, ACTIVE_DATABASE_DORMANCY_MANIFEST_RELATIVE, `${JSON.stringify(manifest, null, 2)}\n`);
  return { root, manifest };
}

function rewriteManifest(root: string, transform: (manifest: any) => void) {
  const path = join(root, ACTIVE_DATABASE_DORMANCY_MANIFEST_RELATIVE);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  transform(manifest);
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
}

function addResourceMapping(root: string, sourcePath: string) {
  const configPath = join(root, 'src-tauri/tauri.conf.json');
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  config.bundle.resources[sourcePath] = `mapped/${sourcePath.replaceAll('/', '-')}`;
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  rewriteManifest(root, (manifest) => {
    const entry = manifest.entries.find(
      (candidate: any) => candidate.path === 'src-tauri/tauri.conf.json',
    );
    entry.sha256 = sha256(readFileSync(configPath));
  });
}

function violationKinds(result: ReturnType<typeof attestActiveDatabaseDormancy>) {
  return result.violations.map((violation) => violation.kind);
}

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe('bounded active-database source attestation', () => {
  it('attests the exact path/role/count/hash/mode manifest deterministically', () => {
    const { root } = createSourceFixture();
    const first = attestActiveDatabaseDormancy({ repoRoot: root });
    const second = attestActiveDatabaseDormancy({ repoRoot: root });

    expect(first).toEqual(second);
    expect(first.ok, JSON.stringify(first.violations, null, 2)).toBe(true);
    expect(first.schemaVersion).toBe(1);
    expect(first.threatModel).toBe('accidental-static-drift');
    expect(first.manifestEntryCount).toBe(EXPECTED_ACTIVE_DATABASE_BOUNDARIES.length);
    expect(first.violations).toEqual([]);
  });

  it.each([
    ['raw-byte hash drift', (root: string) => writeFileSync(join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path), 'drift\n'), 'hash-mismatch'],
    ['mode drift', (root: string) => chmodSync(join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path), 0o755), 'mode-mismatch'],
    ['missing file', (root: string) => rmSync(join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path)), 'missing-boundary'],
    ['symlink file', (root: string) => {
      const target = join(root, 'target.mjs');
      writeFileSync(target, cleanBoundaryContents[EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path]);
      rmSync(join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path));
      symlinkSync(target, join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path));
    }, 'symlink-boundary'],
  ] as const)('rejects %s', (_label, mutate, kind) => {
    const { root } = createSourceFixture();
    mutate(root);
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(kind);
  });

  it('rejects coordinated dormant-core and manifest hash drift away from the frozen SHA', () => {
    const { root } = createSourceFixture();
    const corePath = join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[1].path);
    writeFileSync(corePath, `${readFileSync(corePath, 'utf8')}\n// coordinated drift\n`);
    rewriteManifest(root, (manifest) => {
      manifest.entries[1].sha256 = sha256(readFileSync(corePath));
    });

    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(
      'frozen-core-sha-mismatch',
    );
  });

  it('rejects a manifest that self-authorizes an executable boundary mode', () => {
    const { root } = createSourceFixture();
    const corePath = join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path);
    chmodSync(corePath, 0o755);
    rewriteManifest(root, (manifest) => {
      manifest.entries[0].mode = '0755';
    });

    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(
      'fixed-mode-mismatch',
    );
  });

  it('rejects a symlink ancestor before reading the boundary', () => {
    const { root } = createSourceFixture();
    const dormant = join(root, 'src-tauri', 'dormant-sidecar');
    const displaced = join(root, 'dormant-real');
    renameSync(dormant, displaced);
    symlinkSync(displaced, dormant);
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(
      'symlink-ancestor',
    );
  });

  it('rejects missing, extra, reordered, and role-mutated manifest entries', () => {
    for (const mutate of [
      (manifest: any) => manifest.entries.pop(),
      (manifest: any) => manifest.entries.push({ ...manifest.entries[0], path: 'extra.mjs' }),
      (manifest: any) => manifest.entries.reverse(),
      (manifest: any) => { manifest.entries[0].role = 'wrong-role'; },
    ]) {
      const { root } = createSourceFixture();
      rewriteManifest(root, mutate);
      expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(
        'manifest-shape-invalid',
      );
    }
  });

  it('requires the runtime adapter and rejects out-of-adapter factory references and copies', () => {
    const missingAdapter = createSourceFixture();
    rmSync(
      join(
        missingAdapter.root,
        'src-tauri/sidecar/lib/active-database-publication-runtime.mjs',
      ),
    );
    expect(
      violationKinds(attestActiveDatabaseDormancy({ repoRoot: missingAdapter.root })),
    ).toContain('runtime-adapter-missing');

    const reference = createSourceFixture();
    write(
      reference.root,
      'src-tauri/sidecar/engine/live.mjs',
      'createActiveDatabasePublicationController();\n',
    );
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: reference.root }))).toContain(
      'production-factory-reference',
    );

    const copy = createSourceFixture();
    write(
      copy.root,
      'src-tauri/sidecar/orion-pi-runtime/generated/renamed-copy.mjs',
      readFileSync(
        join(copy.root, 'src-tauri/sidecar/lib/active-database-publication-core.mjs'),
      ),
    );
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: copy.root }))).toContain(
      'dormant-core-copy',
    );

    const pathReference = createSourceFixture();
    write(
      pathReference.root,
      'src-tauri/sidecar/engine/path-only-reference.mjs',
      "import '../lib/active-database-publication-core.mjs';\n",
    );
    expect(
      violationKinds(attestActiveDatabaseDormancy({ repoRoot: pathReference.root })),
    ).toContain('production-dormant-core-reference');
  });

  it('scans every Tauri resource source mapping for dormant core copies', () => {
    const { root } = createSourceFixture();
    const configPath = join(root, 'src-tauri/tauri.conf.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    config.bundle.resources['resources/runtime/'] = 'runtime/';
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    rewriteManifest(root, (manifest) => {
      const entry = manifest.entries.find((candidate: any) => candidate.path === 'src-tauri/tauri.conf.json');
      entry.sha256 = sha256(readFileSync(configPath));
    });
    write(
      root,
      'src-tauri/resources/runtime/renamed.mjs',
      readFileSync(join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[1].path)),
    );

    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(
      'dormant-core-copy',
    );
  });

  it('tolerates cleanly absent generated resource roots during source attestation', () => {
    const { root } = createSourceFixture();
    addResourceMapping(root, 'sidecar/wasm/');

    const result = attestActiveDatabaseDormancy({ repoRoot: root });
    expect(result.ok, JSON.stringify(result.violations, null, 2)).toBe(true);
    expect(violationKinds(result)).not.toContain('resource_root_broken');
  });

  it('rejects an absent mapped resource outside the generated-root allowlist', () => {
    const { root } = createSourceFixture();
    addResourceMapping(root, 'resources/missing-unexpectedly/');

    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(
      'resource_root_broken',
    );
  });

  it('follows contained mapped-source symlinks and rejects escaping mapped-source symlinks', () => {
    const contained = createSourceFixture();
    const hiddenCore = write(
      contained.root,
      'src-tauri/hidden/core.bin',
      readFileSync(join(contained.root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[1].path)),
    );
    const containedLink = join(
      contained.root,
      'src-tauri/sidecar/generated/contained-link.mjs',
    );
    mkdirSync(dirname(containedLink), { recursive: true });
    symlinkSync(hiddenCore, containedLink, 'file');
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: contained.root }))).toContain(
      'dormant-core-copy',
    );

    const escaping = createSourceFixture();
    const outside = mkdtempSync(join(tmpdir(), 'orion-active-db-source-outside-'));
    roots.push(outside);
    const outsideFile = write(outside, 'clean.txt', 'outside\n');
    const escapingLink = join(escaping.root, 'src-tauri/sidecar/generated/escaping-link.mjs');
    mkdirSync(dirname(escapingLink), { recursive: true });
    symlinkSync(outsideFile, escapingLink, 'file');
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: escaping.root }))).toContain(
      'symlink-outside-root',
    );
  });

  it.each([
    ['direct-file', 'resource_root_symlink'],
    ['direct-directory', 'resource_root_symlink'],
    ['broken', 'resource_root_broken'],
    ['outside-repository', 'resource_root_escape'],
  ] as const)('rejects a %s Tauri resource source root', (mode, expectedKind) => {
    const { root } = createSourceFixture();
    const resources = join(root, 'src-tauri/resources');
    mkdirSync(resources, { recursive: true });
    let sourcePath;
    if (mode === 'direct-file') {
      const target = write(root, 'src-tauri/hidden/clean.mjs', 'export const clean = true;\n');
      const link = join(resources, 'direct-file.mjs');
      symlinkSync(target, link, 'file');
      sourcePath = 'resources/direct-file.mjs';
    } else if (mode === 'direct-directory') {
      const target = join(root, 'src-tauri/hidden-directory');
      write(root, 'src-tauri/hidden-directory/clean.mjs', 'export const clean = true;\n');
      const link = join(resources, 'direct-directory');
      symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
      sourcePath = 'resources/direct-directory/';
    } else if (mode === 'broken') {
      symlinkSync(join(root, 'src-tauri/missing-resource'), join(resources, 'broken.mjs'), 'file');
      sourcePath = 'resources/broken.mjs';
    } else {
      const outside = mkdtempSync(join(tmpdir(), 'orion-resource-root-outside-'));
      roots.push(outside);
      const target = write(outside, 'clean.mjs', 'export const clean = true;\n');
      symlinkSync(target, join(resources, 'outside.mjs'), 'file');
      sourcePath = 'resources/outside.mjs';
    }
    addResourceMapping(root, sourcePath);

    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(
      expectedKind,
    );

    if (mode === 'direct-file') {
      const ancestor = createSourceFixture();
      const targetDirectory = join(ancestor.root, 'src-tauri/real-resource-parent');
      write(
        ancestor.root,
        'src-tauri/real-resource-parent/clean.mjs',
        'export const clean = true;\n',
      );
      const linkedParent = join(ancestor.root, 'src-tauri/resources/linked-parent');
      mkdirSync(dirname(linkedParent), { recursive: true });
      symlinkSync(
        targetDirectory,
        linkedParent,
        process.platform === 'win32' ? 'junction' : 'dir',
      );
      addResourceMapping(ancestor.root, 'resources/linked-parent/clean.mjs');
      expect(
        violationKinds(attestActiveDatabaseDormancy({ repoRoot: ancestor.root })),
      ).toContain('resource_root_symlink');
    }
  });

  it('requires one factory export, crate-scoped Rust state, protocol 3 raw ingress, and no dormant resource mapping', () => {
    const core = createSourceFixture();
    const corePath = join(core.root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[1].path);
    writeFileSync(corePath, `${readFileSync(corePath, 'utf8')}\nexport const extra = true;\n`);
    rewriteManifest(core.root, (manifest) => {
      manifest.entries[1].sha256 = sha256(readFileSync(corePath));
    });
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: core.root }))).toContain(
      'factory-export-invalid',
    );

    const rust = createSourceFixture();
    writeFileSync(join(rust.root, 'src-tauri/src/db/mod.rs'), 'pub mod active_database_publication;\n');
    rewriteManifest(rust.root, (manifest) => {
      const entry = manifest.entries.find((candidate: any) => candidate.path === 'src-tauri/src/db/mod.rs');
      entry.sha256 = sha256(readFileSync(join(rust.root, entry.path)));
    });
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: rust.root }))).toContain(
      'rust-publication-visibility-invalid',
    );

    const protocol = createSourceFixture();
    writeFileSync(join(protocol.root, 'src-tauri/sidecar/sdk-runner.mjs'), 'export const PROTOCOL_VERSION = 2;\n');
    rewriteManifest(protocol.root, (manifest) => {
      const entry = manifest.entries.find((candidate: any) => candidate.path.endsWith('sdk-runner.mjs'));
      entry.sha256 = sha256(readFileSync(join(protocol.root, entry.path)));
    });
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: protocol.root }))).toContain(
      'protocol-boundary-invalid',
    );

    const resources = createSourceFixture();
    writeFileSync(
      join(resources.root, 'src-tauri/tauri.conf.json'),
      JSON.stringify({ bundle: { resources: { 'dormant-sidecar/': 'dormant-sidecar/' } } }),
    );
    rewriteManifest(resources.root, (manifest) => {
      const entry = manifest.entries.find((candidate: any) => candidate.path.endsWith('tauri.conf.json'));
      entry.sha256 = sha256(readFileSync(join(resources.root, entry.path)));
    });
    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: resources.root }))).toContain(
      'dormant-resource-mapping',
    );
  });

  it.each([
    [
      'a Node line-comment decoy',
      'src-tauri/sidecar/sdk-runner.mjs',
      'export const PROTOCOL_VERSION = 2;\n// export const PROTOCOL_VERSION = 3;\n',
    ],
    [
      'a Node string-literal decoy',
      'src-tauri/sidecar/sdk-runner.mjs',
      "export const PROTOCOL_VERSION = 2;\nconst decoy = 'export const PROTOCOL_VERSION = 3;';\n",
    ],
    [
      'a Rust block-comment decoy',
      'src-tauri/src/sidecar/events.rs',
      'pub const SUPPORTED_PROTOCOL_VERSION: u32 = 2;\n/* pub const SUPPORTED_PROTOCOL_VERSION: u32 = 3; */\n',
    ],
    [
      'a Rust raw-string decoy',
      'src-tauri/src/sidecar/events.rs',
      'pub const SUPPORTED_PROTOCOL_VERSION: u32 = 2;\nconst DECOY: &str = r#"pub const SUPPORTED_PROTOCOL_VERSION: u32 = 3;"#;\n',
    ],
    [
      'a Rust cfg-disabled public decoy before a crate-visible declaration',
      'src-tauri/src/sidecar/events.rs',
      '#[cfg(any())]\npub const SUPPORTED_PROTOCOL_VERSION: u32 = 3;\n#[cfg(not(any()))]\npub(crate) const SUPPORTED_PROTOCOL_VERSION: u32 = 2;\n',
    ],
    [
      'a nested Rust public decoy before a crate-visible declaration',
      'src-tauri/src/sidecar/events.rs',
      'mod compatibility {\n    pub const SUPPORTED_PROTOCOL_VERSION: u32 = 3;\n}\npub(crate) const SUPPORTED_PROTOCOL_VERSION: u32 = 2;\n',
    ],
    [
      'a crate-visible Rust declaration',
      'src-tauri/src/sidecar/events.rs',
      'pub(crate) const SUPPORTED_PROTOCOL_VERSION: u32 = 2;\n',
    ],
    [
      'a Rust macro-token decoy',
      'src-tauri/src/sidecar/events.rs',
      'macro_rules! emit_protocol {\n    ($name:ident, $fake:item) => { pub const $name: u32 = 2; };\n}\nemit_protocol!(\n    SUPPORTED_PROTOCOL_VERSION,\n    pub const SUPPORTED_PROTOCOL_VERSION: u32 = 3;\n);\n',
    ],
  ])('rejects executable protocol 2 hidden behind %s', (_label, relativePath, source) => {
    const fixture = createSourceFixture();
    writeFileSync(join(fixture.root, relativePath), source);
    rewriteManifest(fixture.root, (manifest) => {
      const entry = manifest.entries.find((candidate: any) => candidate.path === relativePath);
      entry.sha256 = sha256(readFileSync(join(fixture.root, relativePath)));
    });

    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: fixture.root }))).toContain(
      'protocol-boundary-invalid',
    );
  });

  it.each([
    ['extra const export', 'export const extra = true;'],
    ['default export', 'export default Object.freeze({});'],
    [
      'star re-export',
      "export * from '../../dormant-sidecar/active-database-publication-core.mjs';",
    ],
    [
      'named re-export',
      "export { createActiveDatabasePublicationController as extra } from '../../dormant-sidecar/active-database-publication-core.mjs';",
    ],
  ] as const)('rejects %s from the exact raw-authority surface', (_label, extraExport) => {
    const { root } = createSourceFixture();
    const rawPath = join(root, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[0].path);
    writeFileSync(rawPath, `${readFileSync(rawPath, 'utf8')}\n${extraExport}\n`);
    rewriteManifest(root, (manifest) => {
      manifest.entries[0].sha256 = sha256(readFileSync(rawPath));
    });

    expect(violationKinds(attestActiveDatabaseDormancy({ repoRoot: root }))).toContain(
      'raw-authority-surface-invalid',
    );
  });
});

describe('synthetic packaged-tree absence attestation', () => {
  function createArtifactFixture() {
    const source = createSourceFixture();
    const artifactRoot = mkdtempSync(join(tmpdir(), 'orion-active-db-artifact-'));
    roots.push(artifactRoot);
    const core = readFileSync(
      join(source.root, 'src-tauri/sidecar/lib/active-database-publication-core.mjs'),
    );
    write(artifactRoot, 'sidecar/lib/active-database-authority.mjs', 'export const raw = true;\n');
    write(artifactRoot, 'sidecar/lib/active-database-publication-core.mjs', core);
    write(
      artifactRoot,
      'sidecar/lib/active-database-publication-runtime.mjs',
      cleanBoundaryContents['src-tauri/sidecar/lib/active-database-publication-runtime.mjs'],
    );
    write(
      artifactRoot,
      'sidecar/scripts/verify-active-db-authority-dormancy.mjs',
      '// synthetic verifier anchor\n',
    );
    write(artifactRoot, 'sidecar/sdk-runner.mjs', 'export const PROTOCOL_VERSION = 3;\n');
    write(artifactRoot, 'node/bin/node', 'synthetic node binary\n');
    return { artifactRoot, core };
  }

  it('passes a clean packaged resource tree', () => {
    const { artifactRoot } = createArtifactFixture();
    const result = attestPackagedTree({ artifactRoot });
    expect(result.ok, JSON.stringify(result.violations, null, 2)).toBe(true);
    expect(result.violations).toEqual([]);
  });

  it('rejects a caller-supplied artifact hash that differs from the frozen core', () => {
    const { artifactRoot } = createArtifactFixture();
    expect(() =>
      attestPackagedTree({ artifactRoot, dormantCoreSha256: '0'.repeat(64) }),
    ).toThrow(/must match the frozen dormant-core SHA-256/);
  });

  it.each(['empty', 'wrong', 'sidecar-as-root'] as const)(
    'rejects an existing %s path that is not the packaged Resources root',
    (mode) => {
      let artifactRoot;
      if (mode === 'sidecar-as-root') {
        const fixture = createArtifactFixture();
        artifactRoot = join(fixture.artifactRoot, 'sidecar');
      } else {
        artifactRoot = mkdtempSync(join(tmpdir(), 'orion-active-db-wrong-artifact-'));
        roots.push(artifactRoot);
        if (mode === 'wrong') write(artifactRoot, 'unrelated.txt', 'not resources\n');
      }

      const result = attestPackagedTree({ artifactRoot });
      expect(result.ok).toBe(false);
      expect(result.violations.map((violation) => violation.kind)).toContain(
        'artifact_root_layout_invalid',
      );
    },
  );

  it.each([
    ['forbidden basename', 'sidecar/generated/active-database-publication-core.mjs', (core: Buffer) => core, 'packaged-core-basename'],
    ['renamed byte copy', 'sidecar/generated/renamed.mjs', (core: Buffer) => core, 'packaged-core-copy'],
    ['factory source reference', 'sidecar/engine/live.mjs', () => Buffer.from('createActiveDatabasePublicationController();\n'), 'packaged-factory-reference'],
    [
      'dormant path reference',
      'sidecar/engine/path-only-reference.mjs',
      () => Buffer.from("import '../../dormant-sidecar/active-database-publication-core.mjs';\n"),
      'packaged-dormant-core-reference',
    ],
  ] as const)('rejects %s', (_label, path, contents, kind) => {
    const { artifactRoot, core } = createArtifactFixture();
    write(artifactRoot, path, contents(core));
    expect(
      attestPackagedTree({ artifactRoot, dormantCoreSha256: sha256(core) }).violations.map(
        (violation) => violation.kind,
      ),
    ).toContain(kind);
  });

  it('scans explicitly packaged node_modules and rejects a hidden renamed core copy', () => {
    const { artifactRoot, core } = createArtifactFixture();
    write(artifactRoot, 'sidecar/node_modules/hidden/renamed.mjs', core);

    const result = attestPackagedTree({ artifactRoot, dormantCoreSha256: sha256(core) });
    expect(result.scannedFiles).toBeGreaterThan(1);
    expect(result.violations.map((violation) => violation.kind)).toContain(
      'packaged-core-copy',
    );
  });

  it('follows a renamed in-root file symlink and scans the linked bytes', () => {
    const { artifactRoot, core } = createArtifactFixture();
    const target = write(artifactRoot, 'z-real/core.bin', core);
    const link = join(artifactRoot, 'sidecar/generated/linked.mjs');
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link, 'file');

    const result = attestPackagedTree({ artifactRoot, dormantCoreSha256: sha256(core) });
    expect(result.violations).toContainEqual(
      expect.objectContaining({
        kind: 'packaged-core-copy',
        path: 'sidecar/generated/linked.mjs',
      }),
    );
  });

  it('permits benign in-root file and directory aliases without following a directory twice', () => {
    const { artifactRoot, core } = createArtifactFixture();
    const targetFile = write(artifactRoot, 'z-real/clean.txt', 'clean\n');
    const fileLink = join(artifactRoot, 'sidecar/clean-link.txt');
    symlinkSync(targetFile, fileLink, 'file');
    const directoryLink = join(artifactRoot, 'a-alias');
    symlinkSync(
      join(artifactRoot, 'z-real'),
      directoryLink,
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const result = attestPackagedTree({ artifactRoot, dormantCoreSha256: sha256(core) });
    expect(result.ok, JSON.stringify(result.violations, null, 2)).toBe(true);
  });

  it.each([
    ['broken', 'symlink-broken'],
    ['escaping', 'symlink-outside-root'],
    ['cyclic', 'symlink-cycle'],
  ] as const)('rejects a %s packaged symlink', (mode, kind) => {
    const { artifactRoot, core } = createArtifactFixture();
    const link = join(artifactRoot, 'sidecar', `${mode}-link`);
    if (mode === 'broken') {
      symlinkSync(join(artifactRoot, 'missing-target'), link, 'file');
    } else if (mode === 'escaping') {
      const outside = mkdtempSync(join(tmpdir(), 'orion-active-db-outside-'));
      roots.push(outside);
      const outsideFile = write(outside, 'clean.txt', 'outside\n');
      symlinkSync(outsideFile, link, 'file');
    } else {
      const cycle = join(artifactRoot, 'cycle');
      mkdirSync(cycle);
      symlinkSync(
        cycle,
        join(cycle, 'back'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
    }

    const result = attestPackagedTree({ artifactRoot, dormantCoreSha256: sha256(core) });
    expect(result.violations.map((violation) => violation.kind)).toContain(kind);
  });

  it.each(['empty-directory', 'symlink'] as const)(
    'rejects a packaged dormant-sidecar %s even when it contains no scanned file',
    (mode) => {
      const { artifactRoot, core } = createArtifactFixture();
      const dormantPath = join(artifactRoot, 'generated', 'dormant-sidecar');
      mkdirSync(dirname(dormantPath), { recursive: true });
      if (mode === 'empty-directory') {
        mkdirSync(dormantPath);
      } else {
        const target = write(artifactRoot, 'clean-target.txt', 'clean\n');
        symlinkSync(target, dormantPath, 'file');
      }

      const result = attestPackagedTree({ artifactRoot, dormantCoreSha256: sha256(core) });
      expect(result.violations.map((violation) => violation.kind)).toContain(
        'packaged-dormant-directory',
      );
    },
  );

  it('supports both repo and artifact JSON CLI modes', () => {
    const { root } = createSourceFixture();
    const repo = spawnSync(
      process.execPath,
      [SCRIPT, '--repo-root', root, '--json'],
      { encoding: 'utf8' },
    );
    expect(repo.status, repo.stderr).toBe(0);
    expect(JSON.parse(repo.stdout).ok).toBe(true);

    const { artifactRoot, core } = createArtifactFixture();
    const artifact = spawnSync(
      process.execPath,
      [
        SCRIPT,
        '--artifact-root',
        artifactRoot,
        '--dormant-core-sha256',
        sha256(core),
        '--json',
      ],
      { encoding: 'utf8' },
    );
    expect(artifact.status, artifact.stderr).toBe(0);
    expect(JSON.parse(artifact.stdout).ok).toBe(true);
  });

  it('fails closed when artifact-root has no value and keeps the npm artifact gate honest', () => {
    for (const args of [
      ['--artifact-root'],
      ['--artifact-root', ''],
      ['--artifact-root', '--json'],
    ]) {
      const missing = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain('--artifact-root requires a value');
      expect(missing.stdout).not.toContain('"mode":"source"');
    }

    const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const bare = spawnSync(npmCommand, ['run', 'check:active-db-authority-artifact'], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(bare.status, `${bare.stdout}\n${bare.stderr}`).not.toBe(0);

    const { artifactRoot } = createArtifactFixture();
    const explicit = spawnSync(
      npmCommand,
      ['run', 'check:active-db-authority-artifact', '--', artifactRoot],
      { cwd: ROOT, encoding: 'utf8', timeout: 30_000 },
    );
    expect(explicit.status, `${explicit.stdout}\n${explicit.stderr}`).toBe(0);
    expect(explicit.stdout).toContain('"mode":"artifact"');
  });
});

describe('real repository freeze', () => {
  it('passes the committed boundary manifest and uses byte-order sorting', () => {
    const result = attestActiveDatabaseDormancy({ repoRoot: ROOT });
    expect(result.ok, JSON.stringify(result.violations, null, 2)).toBe(true);
    const verifierSource = readFileSync(SCRIPT, 'utf8');
    expect(verifierSource).not.toContain('localeCompare');
    expect(verifierSource).toContain('Buffer.compare');
    const corePath = join(ROOT, EXPECTED_ACTIVE_DATABASE_BOUNDARIES[1].path);
    expect(sha256(readFileSync(corePath))).toBe(FROZEN_DORMANT_CORE_SHA256);
    expect(statSync(corePath).size).toBe(FROZEN_DORMANT_CORE_SIZE_BYTES);
  });

  it('documents the atomic Ticket 3B adapter, protocol, birth, Q, manifest, and artifact transition', () => {
    const transition = readFileSync(TICKET_3B_TRANSITION, 'utf8');
    for (const required of [
      'exactly one runtime adapter',
      'active-database-publication-runtime.mjs',
      'Move, rather than copy',
      'protocol 3',
      'at sidecar birth before',
      'returned Q',
      'raw boundary manifest',
      'Verify packaged Pi runtime contract',
      'NSIS silent-install',
    ]) {
      expect(transition).toContain(required);
    }
  });
});
