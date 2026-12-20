/**
 * Spec 9, Task 11 — the EXACT definition of Claude Agent SDK runtime absence.
 *
 * src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs is the single shared
 * definition consumed by the bundle verifier (installed sidecar) and, from
 * Task 14, by the macOS/Windows release jobs (staged + installed roots). This
 * suite pins BOTH directions:
 *
 *   - it FIRES on real presence: direct manifest ownership, lock entries
 *     (v1 + v2/v3 shapes, platform packages, nested copies), installed package
 *     directories/bytes, Claude-only runtime modules still on disk, and live
 *     runtime imports of either;
 *   - it stays SILENT on everything legitimate: `claude` prose, model IDs,
 *     `orion-anthropic`, the generic `@anthropic-ai/sdk` (Pi's own transport
 *     dependency), generic OpenInference packages, historical docs, and —
 *     the one that bites — COMMENTS naming the SDK. Several surviving modules
 *     document that they never import it; those docblocks must stay legal.
 *
 * Hermetic: every fixture is a mkdtemp tree. The tests that touch the real
 * repo assert its TERMINAL state — Task 11 defined absence (32 violations),
 * Task 12 deleted the runtime modules, Task 13 removed the packages, and the
 * scan is now clean. One of them deliberately re-proves the gate can still
 * fire, so a broken scanner and a clean repo cannot look identical.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import {
  ABSENCE_SCANNER_VERSION,
  ALLOWED_ANTHROPIC_PACKAGES,
  DELETED_RUNTIME_FILES,
  extractImportSpecifiers,
  isForbiddenPackageName,
  main,
  packageNameFromLockKey,
  packageNameFromSpecifier,
  scanClaudeRuntimeAbsence,
} from '../../../src-tauri/sidecar/scripts/verify-claude-sdk-absence.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..');

const AGENT_SDK = '@anthropic-ai/claude-agent-sdk';
const COMPOSIO_AGENT_SDK = '@composio/claude-agent-sdk';
const CLAUDE_INSTRUMENTATION = '@arizeai/openinference-instrumentation-claude-agent-sdk';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function write(abs: string, content: string) {
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
}

/** A clean sidecar root: Pi-only manifest/lock, no Claude runtime modules. */
function makeCleanSidecar(root: string) {
  write(
    join(root, 'package.json'),
    `${JSON.stringify(
      {
        name: 'orion-sidecar-fixture',
        dependencies: {
          '@anthropic-ai/sdk': '^0.110.0',
          '@arizeai/openinference-core': '^2.4.0',
          '@earendil-works/pi-ai': '0.80.6',
        },
      },
      null,
      2,
    )}\n`,
  );
  write(
    join(root, 'package-lock.json'),
    `${JSON.stringify(
      {
        lockfileVersion: 3,
        packages: {
          '': { name: 'orion-sidecar-fixture' },
          'node_modules/@anthropic-ai/sdk': { version: '0.110.0' },
          'node_modules/@earendil-works/pi-ai': { version: '0.80.6' },
          'node_modules/@earendil-works/pi-ai/node_modules/@anthropic-ai/sdk': {
            version: '0.91.1',
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  write(join(root, 'node_modules', '@anthropic-ai', 'sdk', 'package.json'), '{"version":"0.110.0"}');
  // Live runtime source that TALKS about the SDK without importing it.
  write(
    join(root, 'query', 'neutral-mcp-catalog.mjs'),
    [
      '/**',
      ` * This module NEVER imports \`${AGENT_SDK}\` and never`,
      ' * touches a claude-* model id.',
      ' */',
      "import { something } from './helper.mjs';",
      `// require('${AGENT_SDK}') would be illegal here`,
      'export const catalog = { model: "claude-haiku-4-5-20251001", provider: "orion-anthropic" };',
      `export const doc = "see ${AGENT_SDK} history";`,
      'export { something };',
      '',
    ].join('\n'),
  );
  write(join(root, 'query', 'helper.mjs'), 'export const something = 1;\n');
  return root;
}

// ---------------------------------------------------------------------------

describe('verify-claude-sdk-absence — package name matching', () => {
  it('forbids the Agent SDK, every platform sibling, and the Claude instrumentation', () => {
    expect(isForbiddenPackageName(AGENT_SDK)).toBe(true);
    expect(isForbiddenPackageName(COMPOSIO_AGENT_SDK)).toBe(true);
    for (const platform of [
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64',
      'linux-arm64-musl',
      'linux-x64',
      'linux-x64-musl',
      'win32-arm64',
      'win32-x64',
    ]) {
      expect(isForbiddenPackageName(`${AGENT_SDK}-${platform}`)).toBe(true);
    }
    // Prefix-matched: a platform triple published tomorrow is forbidden today.
    expect(isForbiddenPackageName(`${AGENT_SDK}-freebsd-riscv64`)).toBe(true);
    expect(isForbiddenPackageName(CLAUDE_INSTRUMENTATION)).toBe(true);
  });

  it('ALLOWS the generic Anthropic SDK and generic OpenInference packages', () => {
    for (const allowed of ALLOWED_ANTHROPIC_PACKAGES) {
      expect(isForbiddenPackageName(allowed)).toBe(false);
    }
    expect(isForbiddenPackageName('@anthropic-ai/sdk')).toBe(false);
    expect(isForbiddenPackageName('@earendil-works/pi-ai')).toBe(false);
    expect(isForbiddenPackageName('claude-agent-sdk-lookalike')).toBe(false);
    expect(isForbiddenPackageName('')).toBe(false);
    expect(isForbiddenPackageName(null)).toBe(false);
  });

  it('derives the owning package from deep specifiers and lock keys', () => {
    expect(packageNameFromSpecifier(`${AGENT_SDK}/dist/index.js`)).toBe(AGENT_SDK);
    expect(packageNameFromSpecifier('pkg/sub/path')).toBe('pkg');
    expect(packageNameFromSpecifier('./relative.mjs')).toBeNull();
    expect(packageNameFromSpecifier('node:fs')).toBeNull();
    expect(packageNameFromLockKey(`node_modules/a/node_modules/${AGENT_SDK}`)).toBe(AGENT_SDK);
    expect(packageNameFromLockKey(AGENT_SDK)).toBe(AGENT_SDK);
    expect(packageNameFromLockKey('')).toBeNull();
  });
});

describe('verify-claude-sdk-absence — import extraction (allowlist safety)', () => {
  it('ignores line and block comments naming the SDK', () => {
    const source = [
      '/**',
      ` * This module never imports ${AGENT_SDK}.`,
      ` * Historically: import { query } from "${AGENT_SDK}";`,
      ' */',
      `// import x from '${AGENT_SDK}'`,
      `/* await import('${AGENT_SDK}') */`,
      "import { real } from './real.mjs';",
      '',
    ].join('\n');
    expect(extractImportSpecifiers(source)).toEqual(['./real.mjs']);
  });

  it('does not treat // or /* INSIDE a string as a comment opener', () => {
    const source = [
      'const url = "https://example.invalid/a";',
      "const glob = '/*.mjs';",
      `import { q } from '${AGENT_SDK}';`,
      '',
    ].join('\n');
    // The trailing import must survive — a swallowed remainder would hide it.
    expect(extractImportSpecifiers(source)).toContain(AGENT_SDK);
  });

  it('catches static, side-effect, re-export, dynamic, and require forms', () => {
    const source = [
      `import { query } from "${AGENT_SDK}";`,
      `import '${AGENT_SDK}-darwin-arm64';`,
      `export { tool } from '${AGENT_SDK}/dist/tools.js';`,
      `const m = await import('${CLAUDE_INSTRUMENTATION}');`,
      `const r = require("${AGENT_SDK}/legacy");`,
      '',
    ].join('\n');
    const specs = extractImportSpecifiers(source);
    expect(specs).toEqual(
      expect.arrayContaining([
        AGENT_SDK,
        `${AGENT_SDK}-darwin-arm64`,
        `${AGENT_SDK}/dist/tools.js`,
        CLAUDE_INSTRUMENTATION,
        `${AGENT_SDK}/legacy`,
      ]),
    );
  });

  it('catches createRequire alias forms and template-literal specifiers', () => {
    // `_require(…)` is this codebase's dominant CJS idiom (~10 sidecar
    // modules); a plain `\brequire` misses it because \b does not match
    // between `_` and `r`.
    expect(extractImportSpecifiers(`const a = _require('${AGENT_SDK}');`)).toContain(AGENT_SDK);
    expect(extractImportSpecifiers(`const b = require_("${AGENT_SDK}");`)).toContain(AGENT_SDK);
    expect(extractImportSpecifiers('const c = await import(`' + AGENT_SDK + '`);')).toContain(
      AGENT_SDK,
    );
    expect(extractImportSpecifiers('const d = _require(`' + AGENT_SDK + '`);')).toContain(
      AGENT_SDK,
    );
  });

  it('still sees a forbidden import after a valid regex literal containing /*', () => {
    const source = [
      'const matcher = /a\\/*b/;',
      `import { query } from "${AGENT_SDK}";`,
      '',
    ].join('\n');
    expect(extractImportSpecifiers(source)).toContain(AGENT_SDK);
  });

  it('distinguishes division from regex literals and still sees later imports', () => {
    const source = [
      'const ratio = total / count;',
      `import { query } from "${AGENT_SDK}";`,
      '',
    ].join('\n');
    expect(extractImportSpecifiers(source)).toContain(AGENT_SDK);
  });

  it('handles regex char classes and escapes without masking later imports', () => {
    const source = [
      String.raw`const matcher = /[\\/'"*-]+/g;`,
      `import { query } from "${AGENT_SDK}";`,
      '',
    ].join('\n');
    expect(extractImportSpecifiers(source)).toContain(AGENT_SDK);
  });

  it('ignores template literals with substitutions but keeps static template specifiers', () => {
    const source = [
      `const a = _require(\`${AGENT_SDK}\`);`,
      'const b = _require(`${base}/dynamic`);',
      '',
    ].join('\n');
    expect(extractImportSpecifiers(source)).toEqual([AGENT_SDK]);
  });

  it('parses scanned TypeScript syntax without suppressing imports', () => {
    const source = [
      `import { query } from "${AGENT_SDK}";`,
      'const label: string = "ok";',
      'const tuple = [1, 2] as const;',
      '',
    ].join('\n');
    expect(extractImportSpecifiers(source, 'fixture.ts')).toContain(AGENT_SDK);
  });

  it('fails closed on malformed scanned source', () => {
    expect(() => extractImportSpecifiers('const broken = ;\n', 'broken.ts')).toThrow(
      /could not be parsed/i,
    );
  });
});

describe('verify-claude-sdk-absence — scan', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'claude-absence-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('passes on a clean Pi-only sidecar (and records the scanner version)', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    const result = scanClaudeRuntimeAbsence({ sidecarRoot });
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.scannerVersion).toBe(ABSENCE_SCANNER_VERSION);
    expect(result.scannedRoots).toEqual([resolve(sidecarRoot)]);
  });

  it('requires at least one root', () => {
    expect(() => scanClaudeRuntimeAbsence({})).toThrow(/at least one/i);
  });

  it('throws on a root that does not exist', () => {
    expect(() => scanClaudeRuntimeAbsence({ sidecarRoot: join(workDir, 'nope') })).toThrow(
      /does not exist/i,
    );
  });

  it('REFUSES a root that exists but is not scannable (no vacuous green)', () => {
    // The release-job failure mode: a path that exists but holds no sidecar
    // (shifted bundle layout, unexpanded shell variable). Reporting "OK" there
    // would attest absence for a tree that was never scanned.
    const empty = join(workDir, 'empty');
    mkdirSync(empty, { recursive: true });
    expect(() => scanClaudeRuntimeAbsence({ sidecarRoot: empty })).toThrow(/vacuous/i);
    expect(() => scanClaudeRuntimeAbsence({ repoRoot: empty })).toThrow(/vacuous/i);
  });

  it('REFUSES to scan when a manifest or lockfile cannot be parsed', () => {
    // A silently-null parse would disable an entire violation class.
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(join(sidecarRoot, 'package-lock.json'), '{ this is not json');
    expect(() => scanClaudeRuntimeAbsence({ sidecarRoot })).toThrow(/could not be read as JSON/i);
  });

  it('fires on an npm-ALIASED dependency, lock entry, and installed directory', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'package.json'),
      `${JSON.stringify(
        { dependencies: { 'legacy-engine': `npm:${AGENT_SDK}@0.3.199` } },
        null,
        2,
      )}\n`,
    );
    write(
      join(sidecarRoot, 'package-lock.json'),
      `${JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            'node_modules/legacy-engine': { name: AGENT_SDK, version: '0.3.199' },
          },
        },
        null,
        2,
      )}\n`,
    );
    write(
      join(sidecarRoot, 'node_modules', 'legacy-engine', 'package.json'),
      `${JSON.stringify({ name: AGENT_SDK, version: '0.3.199' }, null, 2)}\n`,
    );
    const result = scanClaudeRuntimeAbsence({ sidecarRoot });
    expect(result.ok).toBe(false);
    // The alias defeats a naive key-only scan; the lock `name` and the
    // installed package's own manifest still name the truth.
    expect(new Set(result.violations.map((v) => v.kind))).toEqual(
      new Set(['lock-entry', 'installed-package']),
    );
    for (const violation of result.violations) expect(violation.package).toBe(AGENT_SDK);
  });

  it('fires on DIRECT manifest ownership in every dependency field', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'package.json'),
      `${JSON.stringify(
        {
          dependencies: { [AGENT_SDK]: '0.3.199', '@anthropic-ai/sdk': '^0.110.0' },
          devDependencies: { [CLAUDE_INSTRUMENTATION]: '^0.2.0' },
          optionalDependencies: { [`${AGENT_SDK}-win32-x64`]: '0.3.199' },
        },
        null,
        2,
      )}\n`,
    );
    const result = scanClaudeRuntimeAbsence({ sidecarRoot });
    const direct = result.violations.filter((v) => v.kind === 'direct-dependency');
    expect(direct.map((v) => v.package).sort()).toEqual(
      [AGENT_SDK, `${AGENT_SDK}-win32-x64`, CLAUDE_INSTRUMENTATION].sort(),
    );
    expect(result.ok).toBe(false);
  });

  it('fires on lockfileVersion 3 entries including nested copies', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'package-lock.json'),
      `${JSON.stringify(
        {
          lockfileVersion: 3,
          packages: {
            '': { name: 'fixture' },
            [`node_modules/${AGENT_SDK}`]: { version: '0.3.199' },
            [`node_modules/${AGENT_SDK}-linux-x64-musl`]: { version: '0.3.199', optional: true },
            [`node_modules/some-dep/node_modules/${CLAUDE_INSTRUMENTATION}`]: { version: '0.2.8' },
            'node_modules/@anthropic-ai/sdk': { version: '0.110.0' },
          },
        },
        null,
        2,
      )}\n`,
    );
    const packages = scanClaudeRuntimeAbsence({ sidecarRoot })
      .violations.filter((v) => v.kind === 'lock-entry')
      .map((v) => v.package)
      .sort();
    expect(packages).toEqual(
      [AGENT_SDK, `${AGENT_SDK}-linux-x64-musl`, CLAUDE_INSTRUMENTATION].sort(),
    );
  });

  it('fires on lockfileVersion 1 nested dependency trees', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'package-lock.json'),
      `${JSON.stringify(
        {
          lockfileVersion: 1,
          dependencies: {
            '@anthropic-ai/sdk': { version: '0.110.0' },
            'some-dep': {
              version: '1.0.0',
              dependencies: { [AGENT_SDK]: { version: '0.3.199' } },
            },
          },
        },
        null,
        2,
      )}\n`,
    );
    const lock = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'lock-entry',
    );
    expect(lock).toHaveLength(1);
    expect(lock[0].package).toBe(AGENT_SDK);
  });

  it('fires on installed package directories AND on installed bytes', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(join(sidecarRoot, 'node_modules', '@anthropic-ai', AGENT_SDK.split('/')[1], 'sdk.mjs'), '');
    // A bare file (not a directory) under the scope still counts as present.
    write(join(sidecarRoot, 'node_modules', '@arizeai', 'openinference-core', 'index.js'), '');
    writeFileSync(
      join(sidecarRoot, 'node_modules', '@arizeai', 'openinference-instrumentation-claude-agent-sdk'),
      'smuggled bytes',
    );
    const installed = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'installed-package',
    );
    expect(installed.map((v) => v.package).sort()).toEqual([AGENT_SDK, CLAUDE_INSTRUMENTATION].sort());
    expect(installed.find((v) => v.package === CLAUDE_INSTRUMENTATION)?.detail).toMatch(/file/);
  });

  it('fires on a NESTED installed copy under another package', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(
        sidecarRoot,
        'node_modules',
        'some-dep',
        'node_modules',
        '@anthropic-ai',
        'claude-agent-sdk',
        'sdk.mjs',
      ),
      '',
    );
    const installed = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'installed-package',
    );
    expect(installed).toHaveLength(1);
    expect(installed[0].package).toBe(AGENT_SDK);
  });

  it('fires on a package hidden in a non-hoisted pnpm store', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(
        sidecarRoot,
        'node_modules',
        '.pnpm',
        '@anthropic-ai+claude-agent-sdk@0.3.199',
        'node_modules',
        '@anthropic-ai',
        'claude-agent-sdk',
        'sdk.mjs',
      ),
      '',
    );
    const installed = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'installed-package',
    );
    expect(installed).toHaveLength(1);
    expect(installed[0].package).toBe(AGENT_SDK);
  });

  it('fires on every Claude-only runtime module still on disk', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    for (const rel of DELETED_RUNTIME_FILES) {
      write(join(sidecarRoot, ...rel.split('/')), '// still here\n');
    }
    const deleted = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'deleted-runtime-file',
    );
    expect(deleted).toHaveLength(DELETED_RUNTIME_FILES.length);
  });

  it('fires on live runtime imports of the SDK and of deleted runtime modules', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'observability', 'langfuse-init.mjs'),
      `const m = await import('${CLAUDE_INSTRUMENTATION}');\nexport default m;\n`,
    );
    write(
      join(sidecarRoot, 'query', 'handler.mjs'),
      "import { runClaudeEngine } from './run-claude-engine.mjs';\nexport { runClaudeEngine };\n",
    );
    const imports = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'runtime-import',
    );
    expect(imports).toHaveLength(2);
    expect(imports.some((v) => v.package === CLAUDE_INSTRUMENTATION)).toBe(true);
    expect(imports.some((v) => v.detail.includes('run-claude-engine.mjs'))).toBe(true);
  });

  it('fires on the Composio Claude wrapper as both a package and a live import', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'package.json'),
      `${JSON.stringify({ dependencies: { [COMPOSIO_AGENT_SDK]: '^0.0.1' } }, null, 2)}\n`,
    );
    write(
      join(sidecarRoot, 'query', 'composio-bridge.mjs'),
      `import composioClaude from '${COMPOSIO_AGENT_SDK}';\nexport default composioClaude;\n`,
    );
    const result = scanClaudeRuntimeAbsence({ sidecarRoot });
    expect(result.violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'direct-dependency',
          package: COMPOSIO_AGENT_SDK,
        }),
        expect.objectContaining({
          kind: 'runtime-import',
          package: COMPOSIO_AGENT_SDK,
        }),
      ]),
    );
  });

  it('does NOT scan node_modules or the staged generated/ payload for runtime imports', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    // A vendored dependency legitimately importing the legacy SDK, and a
    // staged payload file — neither is live Orion runtime source.
    write(
      join(sidecarRoot, 'node_modules', 'vendor-pkg', 'index.mjs'),
      `import x from '${AGENT_SDK}';\nexport default x;\n`,
    );
    write(
      join(sidecarRoot, 'orion-pi-runtime', 'generated', 'stale.mjs'),
      `import x from '${AGENT_SDK}';\nexport default x;\n`,
    );
    const imports = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'runtime-import',
    );
    expect(imports).toEqual([]);
  });

  it('DOES scan the rest of orion-pi-runtime/ — it is live source, not payload', () => {
    // Regression guard: skipping the whole orion-pi-runtime tree would hide
    // ~11 live modules (runtime-context.mjs, extensions/, adapters/) that
    // already import back into the sidecar.
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'orion-pi-runtime', 'adapters', 'billing-models.mjs'),
      `import x from '${AGENT_SDK}';\nexport default x;\n`,
    );
    write(
      join(sidecarRoot, 'orion-pi-runtime', 'extensions', 'orion-runtime.mjs'),
      "import { runClaudeEngine } from '../../query/run-claude-engine.mjs';\nexport { runClaudeEngine };\n",
    );
    const imports = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'runtime-import',
    );
    expect(imports).toHaveLength(2);
    expect(imports.some((v) => v.package === AGENT_SDK)).toBe(true);
    expect(imports.some((v) => v.detail.includes('run-claude-engine.mjs'))).toBe(true);
  });

  it('fires on npm-shrinkwrap.json, not just package-lock.json', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'npm-shrinkwrap.json'),
      `${JSON.stringify(
        { lockfileVersion: 3, packages: { [`node_modules/${AGENT_SDK}`]: { version: '0.3.199' } } },
        null,
        2,
      )}\n`,
    );
    const lock = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'lock-entry',
    );
    expect(lock).toHaveLength(1);
    expect(lock[0].path).toMatch(/npm-shrinkwrap\.json$/);
  });

  it('walks the v1 tree when `packages` is present but EMPTY', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'package-lock.json'),
      `${JSON.stringify(
        { lockfileVersion: 2, packages: {}, dependencies: { [AGENT_SDK]: { version: '0.3.199' } } },
        null,
        2,
      )}\n`,
    );
    expect(
      scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter((v) => v.kind === 'lock-entry'),
    ).toHaveLength(1);
  });

  it('fires on a NESTED override key, not just a top-level dependency', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'package.json'),
      `${JSON.stringify({ overrides: { 'some-dep': { [AGENT_SDK]: '0.3.199' } } }, null, 2)}\n`,
    );
    const direct = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'direct-dependency',
    );
    expect(direct).toHaveLength(1);
    expect(direct[0].detail).toContain('overrides.some-dep');
  });

  it('scans a repo root for manifest/lock ownership without needing a sidecar', () => {
    const repoRoot = join(workDir, 'repo');
    write(
      join(repoRoot, 'package.json'),
      `${JSON.stringify({ dependencies: { [AGENT_SDK]: '0.3.199' } }, null, 2)}\n`,
    );
    const result = scanClaudeRuntimeAbsence({ repoRoot });
    expect(result.ok).toBe(false);
    expect(result.violations.map((v) => v.kind)).toEqual(['direct-dependency']);
  });

  it('fires on a forbidden dependency declared in a nested shipped manifest', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'orion-pi-runtime', 'package.json'),
      `${JSON.stringify({ dependencies: { [AGENT_SDK]: '0.3.199' } }, null, 2)}\n`,
    );
    const direct = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'direct-dependency',
    );
    expect(direct).toHaveLength(1);
    expect(direct[0].path).toMatch(/orion-pi-runtime\/package\.json$/);
    expect(direct[0].package).toBe(AGENT_SDK);
  });

  it('fires on a forbidden package installed through a GENERIC scoped alias', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'node_modules', '@vendor', 'legacy-engine', 'package.json'),
      `${JSON.stringify({ name: AGENT_SDK, version: '0.3.199' }, null, 2)}\n`,
    );
    const installed = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'installed-package',
    );
    expect(installed).toHaveLength(1);
    expect(installed[0].package).toBe(AGENT_SDK);
    expect(installed[0].detail).toContain('@vendor/legacy-engine');
  });

  it('fires on a vendored forbidden runtime copy outside node_modules', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(
      join(sidecarRoot, 'vendor', 'claude-agent-sdk-copy', 'package.json'),
      `${JSON.stringify({ name: AGENT_SDK, version: '0.3.199' }, null, 2)}\n`,
    );
    write(
      join(sidecarRoot, 'vendor', 'claude-agent-sdk-copy', 'sdk.mjs'),
      'export const shipped = true;\n',
    );
    const installed = scanClaudeRuntimeAbsence({ sidecarRoot }).violations.filter(
      (v) => v.kind === 'installed-package',
    );
    expect(installed).toHaveLength(1);
    expect(installed[0].package).toBe(AGENT_SDK);
    expect(installed[0].path).toMatch(/vendor\/claude-agent-sdk-copy$/);
  });
});

describe('verify-claude-sdk-absence — CLI', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'claude-absence-cli-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('exits 0 and reports OK on a clean root', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    const out: string[] = [];
    const code = main(['--sidecar-root', sidecarRoot], { log: (m) => out.push(m), error: () => {} });
    expect(code).toBe(0);
    expect(out.join('\n')).toMatch(/OK/);
  });

  it('exits 1 and prints each violation', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    write(join(sidecarRoot, 'query', 'run-claude-engine.mjs'), '// still here\n');
    const err: string[] = [];
    const code = main(['--sidecar-root', sidecarRoot], { log: () => {}, error: (m) => err.push(m) });
    expect(code).toBe(1);
    expect(err.join('\n')).toMatch(/deleted-runtime-file.*run-claude-engine\.mjs/s);
  });

  it('emits machine-readable JSON with --json', () => {
    const sidecarRoot = makeCleanSidecar(join(workDir, 'sidecar'));
    const out: string[] = [];
    const code = main(['--sidecar-root', sidecarRoot, '--json'], {
      log: (m) => out.push(m),
      error: () => {},
    });
    expect(code).toBe(0);
    expect(JSON.parse(out[0])).toMatchObject({ ok: true, violations: [] });
  });

  it('exits 1 on an unknown argument instead of throwing', () => {
    const err: string[] = [];
    const code = main(['--nope'], { log: () => {}, error: (m) => err.push(m) });
    expect(code).toBe(1);
    expect(err.join('\n')).toMatch(/unknown argument/);
  });

  it('exits 1 rather than silently scanning cwd when an option value is missing', () => {
    for (const argv of [['--sidecar-root'], ['--sidecar-root', '--json']]) {
      const err: string[] = [];
      const code = main(argv, { log: () => {}, error: (m) => err.push(m) });
      expect(code).toBe(1);
      expect(err.join('\n')).toMatch(/requires a directory argument/);
    }
  });

  it('prints usage and returns 0 for --help without killing the process', () => {
    const out: string[] = [];
    const code = main(['--help'], { log: (m) => out.push(m), error: () => {} });
    expect(code).toBe(0);
    expect(out.join('\n')).toMatch(/Usage:/);
  });
});

describe('verify-claude-sdk-absence — the real repo (Spec 9 COMPLETE)', () => {
  it('reports NO Claude Agent SDK runtime anywhere in the sidecar', () => {
    const result = scanClaudeRuntimeAbsence({
      sidecarRoot: join(REPO_ROOT, 'src-tauri', 'sidecar'),
    });
    // The terminal state of the Task 11 -> 12 -> 13 chain. Task 11 defined
    // absence (this was red with 32 violations), Task 12 deleted the runtime
    // modules (emptying `deleted-runtime-file`), and Task 13 removed the
    // packages. A regression in ANY of the five classes turns this red.
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('does NOT flag the Pi-owned generic Anthropic SDK or generic OpenInference', () => {
    // Allowlist safety on the REAL tree, asserted independently of the scan
    // result so it keeps its meaning now that the scan is clean:
    // @anthropic-ai/sdk is still physically installed as a pi-ai /
    // pi-coding-agent transitive and must never be flagged.
    for (const allowed of ALLOWED_ANTHROPIC_PACKAGES) {
      expect(isForbiddenPackageName(allowed)).toBe(false);
    }
    const piOwnedSdk = join(
      REPO_ROOT,
      'src-tauri/sidecar/node_modules/@earendil-works/pi-ai/node_modules/@anthropic-ai/sdk',
    );
    expect(existsSync(piOwnedSdk)).toBe(true);
    expect(
      scanClaudeRuntimeAbsence({ sidecarRoot: join(REPO_ROOT, 'src-tauri', 'sidecar') }).ok,
    ).toBe(true);
  });

  it('still fires if a Claude runtime module were reintroduced (gate is not vacuous)', () => {
    // The real tree is clean, so prove the gate can still SEE a violation by
    // pointing it at a fixture that carries one — otherwise a broken scanner
    // and a clean repo look identical.
    const probe = mkdtempSync(join(tmpdir(), 'claude-absence-live-'));
    try {
      write(
        join(probe, 'package.json'),
        `${JSON.stringify({ dependencies: { [AGENT_SDK]: '0.3.199' } }, null, 2)}\n`,
      );
      const result = scanClaudeRuntimeAbsence({ sidecarRoot: probe });
      expect(result.ok).toBe(false);
      expect(result.violations[0].kind).toBe('direct-dependency');
    } finally {
      rmSync(probe, { recursive: true, force: true });
    }
  });
});

// ─────────────────────── Spec 9 Task 16 ───────────────────────
// The CLI describe above calls `main()` directly, which BYPASSES the module's
// `isMain` entry guard — which is exactly why a fail-open in that guard
// survived every prior test pass. These spawn the real process, because the
// defect only exists in how Node decides whether the script IS the entry.
describe('verify-claude-sdk-absence — entry guard (fail-closed through symlinks)', () => {
  let workDir: string;
  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'claude-absence-entry-'));
  });
  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  /** Builds a sidecar tree with the verifier copied INSIDE it, exactly as both
   *  release gates run it, plus a symlink pointing at that same tree. */
  const stage = (withSdk: boolean) => {
    const real = join(workDir, 'real');
    const sidecar = join(real, 'sidecar');
    mkdirSync(join(sidecar, 'scripts'), { recursive: true });
    const parserRoot = join(sidecar, 'node_modules', '@babel');
    mkdirSync(parserRoot, { recursive: true });
    cpSync(
      join(REPO_ROOT, 'src-tauri', 'sidecar', 'node_modules', '@babel', 'parser'),
      join(parserRoot, 'parser'),
      { recursive: true },
    );
    cpSync(
      join(REPO_ROOT, 'src-tauri', 'sidecar', 'node_modules', '@babel', 'types'),
      join(parserRoot, 'types'),
      { recursive: true },
    );
    writeFileSync(join(sidecar, 'package.json'), '{"name":"s","version":"1.0.0"}');
    if (withSdk) {
      const sdk = join(sidecar, 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
      mkdirSync(sdk, { recursive: true });
      writeFileSync(
        join(sdk, 'package.json'),
        '{"name":"@anthropic-ai/claude-agent-sdk","version":"0.2.76"}',
      );
    }
    copyFileSync(
      join(REPO_ROOT, 'src-tauri', 'sidecar', 'scripts', 'verify-claude-sdk-absence.mjs'),
      join(sidecar, 'scripts', 'verify-claude-sdk-absence.mjs'),
    );
    const link = join(workDir, 'link');
    symlinkSync(real, link);
    return { real, link };
  };

  const runVia = (root: string, args: string[]) =>
    spawnSync(
      process.execPath,
      [join(root, 'sidecar', 'scripts', 'verify-claude-sdk-absence.mjs'), ...args],
      { encoding: 'utf8' },
    );

  it('exits 1 on an SDK-bearing tree reached through a SYMLINKED script path', () => {
    // The regression: Node's ESM loader realpaths the main entry before
    // deriving `import.meta.url`, but `resolve()` does not resolve symlinks.
    // A symlink therefore made `isMain` false, `main()` never run, and the
    // process exit 0 SILENTLY — a pass, on a tree that still carried the SDK.
    // macOS makes this reachable by hand: /tmp and /var are both symlinks.
    const { real, link } = stage(true);
    const viaReal = runVia(real, ['--sidecar-root', join(real, 'sidecar')]);
    const viaLink = runVia(link, ['--sidecar-root', join(link, 'sidecar')]);
    expect(viaReal.status).toBe(1);
    expect(viaLink.status, 'symlinked invocation must not silently pass').toBe(1);
    expect(viaLink.stderr).toMatch(/installed-package/);
  });

  it('still exits 0 on a CLEAN tree through a symlink (no false red)', () => {
    const { link } = stage(false);
    expect(runVia(link, ['--sidecar-root', join(link, 'sidecar')]).status).toBe(0);
  });

  it('exits 1 on a bad argument instead of silently succeeding', () => {
    const { link } = stage(false);
    const res = runVia(link, ['--bogus-flag']);
    expect(res.status).toBe(1);
    expect(res.stderr).toMatch(/unknown argument/);
  });
});
