/**
 * VAL-006a — Node sidecar extraction helper (PDF + HTML)
 *
 * Verifies the standalone, subprocess-invocable extraction helper at
 * src-tauri/sidecar/memory/extract.mjs:
 *   - PDF -> text via unpdf (pure-JS pdf.js build, no JVM, no native deps)
 *   - HTML -> markdown via readdown (pure-JS: cmd-ts + linkedom)
 *   - Accepts N file paths (batched), emits a JSON array on stdout:
 *       [{ path, text, error }]
 *   - Per-file failure isolated (text:null, error:"...") — one bad file
 *     never kills the batch; exit code 0 even with per-file errors.
 *   - Nothing but JSON on stdout (logs go to stderr).
 *   - Also accepts a JSON array of paths on stdin.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..', '..', '..');
const HELPER = join(REPO_ROOT, 'src-tauri', 'sidecar', 'memory', 'extract.mjs');
const FIXTURES = join(REPO_ROOT, 'tests', 'unit', 'sidecar', 'fixtures', 'extract');
const SAMPLE_PDF = join(FIXTURES, 'sample.pdf');
const SAMPLE_HTML = join(FIXTURES, 'sample.html');

function runHelper(args: string[], input?: string): unknown {
  const stdout = execFileSync(process.execPath, [HELPER, ...args], {
    encoding: 'utf8',
    input,
    // stderr inherited so helper logs don't pollute parsed stdout
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return JSON.parse(stdout);
}

describe('VAL-006a extract.mjs helper', () => {
  it('extracts PDF text and HTML markdown in one batched call (argv)', () => {
    const result = runHelper([SAMPLE_PDF, SAMPLE_HTML]) as Array<{
      path: string;
      text: string | null;
      error: string | null;
    }>;

    expect(Array.isArray(result)).toBe(true);
    expect(result).toHaveLength(2);

    const pdf = result.find((r) => r.path === SAMPLE_PDF)!;
    expect(pdf.error).toBeNull();
    expect(pdf.text).toBeTruthy();
    // Known words baked into the fixture PDF text object
    expect(pdf.text).toContain('Orion');
    expect(pdf.text).toContain('Knowledge');
    expect(pdf.text).toContain('Substrate');

    const html = result.find((r) => r.path === SAMPLE_HTML)!;
    expect(html.error).toBeNull();
    expect(html.text).toBeTruthy();
    // readdown emits markdown of the main content
    expect(html.text).toContain('Knowledge Substrate');
    expect(html.text).toContain('readdown');
    // script/style chrome must be stripped, not passed through as markup
    expect(html.text).not.toContain('<script');
    expect(html.text).not.toContain('console.log');
  });

  it('isolates a per-file failure without killing the batch (exit 0)', () => {
    const missing = join(FIXTURES, 'does-not-exist.pdf');
    const result = runHelper([missing, SAMPLE_HTML]) as Array<{
      path: string;
      text: string | null;
      error: string | null;
    }>;

    expect(result).toHaveLength(2);
    const bad = result.find((r) => r.path === missing)!;
    expect(bad.text).toBeNull();
    expect(bad.error).toBeTruthy();

    const good = result.find((r) => r.path === SAMPLE_HTML)!;
    expect(good.error).toBeNull();
    expect(good.text).toContain('Knowledge Substrate');
  });

  it('rejects stdin path injection — argv is the only input surface', () => {
    // Hardened in fix(runtime) 163451b98: stdin input was deliberately
    // removed; the helper must exit nonzero without extracting anything.
    let failed = false;
    let stderr = '';
    try {
      runHelper([], JSON.stringify([SAMPLE_HTML]));
    } catch (err: any) {
      failed = true;
      stderr = String(err?.stderr ?? err?.message ?? err);
    }
    expect(failed).toBe(true);
    expect(stderr).toContain('no input paths');
  });
});
