/**
 * Spec 2 boundary gates (mega-plan Task 5 Step 4 / roadmap Adaptation 3).
 *
 * Gate 1 — the rg gate, implemented in-process (same pattern, same scanned
 * dirs as the plan's verbatim command):
 *
 *   rg -n '@anthropic-ai/claude-agent-sdk|createSdkMcpServer' \
 *     src-tauri/sidecar/query src-tauri/sidecar/engine src-tauri/sidecar/memory \
 *     src-tauri/sidecar/canvas src-tauri/sidecar/ccw
 *
 *   Allowed hits (Spec 9 Task 12 removed case (a) — the importer allowlist is
 *   now EMPTY, since the Claude runtime is deleted):
 *     (b) comment-only lines anywhere (historical references, Task 16);
 *     (c) the four factories' temporary-compat DI seam (`createSdkMcpServer`
 *         as an INJECTED parameter — mega-plan Task 5 Step 2 explicitly
 *         permits "temporary compatibility exports"). Those files must not
 *         contain the SDK package specifier at all, which this spec also
 *         asserts — the load-bearing invariant is the IMPORT boundary.
 *
 * Gate 2 — SDK-unavailable module-load proof: in a child Node process whose
 * loader hook makes ANY import of the removed `@anthropic-ai/claude-agent-sdk` throw,
 * `query/handler.mjs`, `query/neutral-mcp-catalog.mjs`, and
 * `engine/pi-mcp-services.mjs` must all load, and the Pi route must still
 * resolve. Its negative control is a purpose-built temp module that DOES
 * import the SDK (it used to be query/run-claude-engine.mjs) — without one,
 * the positive case would also pass if the loader hook silently stopped
 * working.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'fs';
import { join, relative, resolve } from 'path';
import os from 'os';

const SIDECAR_ROOT = resolve(__dirname, '../../../../src-tauri/sidecar');
const SCANNED_DIRS = ['query', 'engine', 'memory', 'canvas', 'ccw'];
const PATTERN = /@anthropic-ai\/claude-agent-sdk|createSdkMcpServer/;
const SDK_SPECIFIER = /@anthropic-ai\/claude-agent-sdk/;

// Spec 9 Task 12 deleted the Claude runtime, so the allowlist is now EMPTY:
// NO module under the scanned dirs may import the SDK. (It was
// query/claude-mcp-adapter.mjs + query/run-claude-engine.mjs.)
const SDK_IMPORTER_ALLOWLIST = new Set<string>([]);

// Temporary-compat DI seam (mega-plan Task 5 Step 2): `createSdkMcpServer`
// appears ONLY as an injected dependency parameter in these factories; the
// files must NOT import the SDK. The seam dies with the Spec 9 deletion.
const DI_SEAM_ALLOWLIST = new Set([
  'memory/tools.mjs',
  'canvas/canvas-tools.mjs',
  'ccw/orion-tools-mcp-server.mjs',
]);

function walkMjs(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkMjs(full, out);
    else if (entry.endsWith('.mjs')) out.push(full);
  }
  return out;
}

function isCommentOnly(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

describe('Spec 2 gate — SDK construction/import boundary (rg gate)', () => {
  const files = SCANNED_DIRS.flatMap((d) => walkMjs(join(SIDECAR_ROOT, d)));

  it('scans a non-trivial module set (sanity)', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('every pattern hit is the adapter/engine pair, a comment, or the factories’ DI seam', () => {
    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(SIDECAR_ROOT, file);
      if (SDK_IMPORTER_ALLOWLIST.has(rel)) continue;
      const lines = readFileSync(file, 'utf-8').split('\n');
      lines.forEach((line, i) => {
        if (!PATTERN.test(line)) return;
        if (isCommentOnly(line)) return;
        if (DI_SEAM_ALLOWLIST.has(rel) && !SDK_SPECIFIER.test(line)) return;
        violations.push(`${rel}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(violations).toEqual([]);
  });

  it('NO module outside the two allowed importers references the SDK package specifier on a code line', () => {
    const violations: string[] = [];
    for (const file of files) {
      const rel = relative(SIDECAR_ROOT, file);
      if (SDK_IMPORTER_ALLOWLIST.has(rel)) continue;
      const lines = readFileSync(file, 'utf-8').split('\n');
      lines.forEach((line, i) => {
        if (SDK_SPECIFIER.test(line) && !isCommentOnly(line)) {
          violations.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });

  it('the DI-seam factories import no SDK at all (the compat wrapper is injection-only)', () => {
    for (const rel of DI_SEAM_ALLOWLIST) {
      const src = readFileSync(join(SIDECAR_ROOT, rel), 'utf-8');
      const codeLines = src.split('\n').filter((l) => SDK_SPECIFIER.test(l) && !isCommentOnly(l));
      expect(codeLines, rel).toEqual([]);
    }
  });
});

describe('Spec 2 gate — sidecar boots with the Claude SDK deliberately unavailable', () => {
  let hookRegister: string;

  beforeAll(() => {
    const dir = mkdtempSync(join(os.tmpdir(), 'orion-sdk-block-'));
    const hookPath = join(dir, 'block-sdk-hook.mjs');
    writeFileSync(
      hookPath,
      `export async function resolve(specifier, context, nextResolve) {
  if (
    specifier === '@anthropic-ai/claude-agent-sdk' ||
    specifier.startsWith('@anthropic-ai/claude-agent-sdk/')
  ) {
    throw new Error('SDK deliberately unavailable (Spec 2 module-load gate)');
  }
  return nextResolve(specifier, context);
}
`,
    );
    hookRegister = join(dir, 'register-block-sdk.mjs');
    writeFileSync(
      hookRegister,
      `import { register } from 'node:module';
register(${JSON.stringify('file://' + hookPath)});
`,
    );
  });

  function runNode(script: string): { status: number; output: string } {
    try {
      const output = execFileSync(
        process.execPath,
        ['--import', hookRegister, '--input-type=module', '-e', script],
        {
          cwd: SIDECAR_ROOT,
          env: {
            ...process.env,
            ORION_APP_DATA_DIR: mkdtempSync(join(os.tmpdir(), 'orion-boot-gate-')),
          },
          encoding: 'utf-8',
          timeout: 120_000,
        },
      );
      return { status: 0, output };
    } catch (err) {
      const e = err as { status?: number; stdout?: string; stderr?: string };
      return { status: e.status ?? 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
    }
  }

  it('handler.mjs + neutral-mcp-catalog.mjs + pi-mcp-services.mjs load, and the Pi route resolves', () => {
    const script = `
await import(${JSON.stringify(join(SIDECAR_ROOT, 'query/neutral-mcp-catalog.mjs'))});
await import(${JSON.stringify(join(SIDECAR_ROOT, 'engine/pi-mcp-services.mjs'))});
await import(${JSON.stringify(join(SIDECAR_ROOT, 'query/handler.mjs'))});
const { routeModel } = await import(${JSON.stringify(join(SIDECAR_ROOT, 'engine/model-router.mjs'))});
const route = routeModel('google/gemini-3-pro-preview');
if (route.engine !== 'pi') throw new Error('Pi route not constructible: ' + JSON.stringify(route));
console.log('BOOT-OK');
// Handler import starts fire-and-forget services (usage reporter) that keep
// the event loop alive — exit explicitly once the load proof is done.
process.exit(0);
`;
    const result = runNode(script);
    expect(result.output).toContain('BOOT-OK');
    expect(result.status).toBe(0);
  }, 150_000);

  it('a module that DOES import the SDK still fails under the same hook (the block is real)', () => {
    // Negative control. Until Spec 9 Task 12 this imported
    // query/run-claude-engine.mjs — the last module that imported the SDK.
    // That module is deleted, so the control is now a purpose-built temp
    // module: without it, Gate 2's positive case could pass simply because
    // the loader hook stopped working.
    const probeDir = mkdtempSync(join(os.tmpdir(), 'orion-sdk-probe-'));
    try {
      const probe = join(probeDir, 'imports-the-sdk.mjs');
      writeFileSync(probe, "import '@anthropic-ai/claude-agent-sdk';\nexport const loaded = true;\n");
      const script = `
await import(${JSON.stringify(probe)});
console.log('SHOULD-NOT-REACH');
`;
      const result = runNode(script);
      expect(result.status).not.toBe(0);
      expect(result.output).not.toContain('SHOULD-NOT-REACH');
      expect(result.output).toContain('SDK deliberately unavailable');
    } finally {
      rmSync(probeDir, { recursive: true, force: true });
    }
  }, 150_000);
});
