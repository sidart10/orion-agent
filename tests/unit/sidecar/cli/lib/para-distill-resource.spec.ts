/**
 * Tests for cli/lib/para-capture.mjs :: distillResource (Phase 8 R8).
 *
 * The deterministic distill write: merges essence/key-points/tags into a resource
 * file (frontmatter summary/tags/distilled_at + a sentinel-delimited ## Distilled
 * body section), idempotently. Real temp dirs, dynamic .mjs import.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomBytes } from 'crypto';

let mod: any;
beforeAll(async () => {
  mod = await import('../../../../../src-tauri/sidecar/cli/lib/para-capture.mjs');
});

let vaultRoot: string;
let filePath: string;

beforeEach(() => {
  vaultRoot = join(tmpdir(), `distill-test-${randomBytes(6).toString('hex')}`);
  mkdirSync(join(vaultRoot, 'Resources', 'bookmark'), { recursive: true });
  filePath = join(vaultRoot, 'Resources', 'bookmark', 'widget.md');
  writeFileSync(
    filePath,
    `---\ntype: resource\nresource_type: bookmark\ntitle: Widget Guide\nsource_url: https://example.com/widget\ntags: a,b\n---\n\n# Widget Guide\n\nOriginal body.\n`,
    'utf8',
  );
});

afterEach(() => { rmSync(vaultRoot, { recursive: true, force: true }); });

function fm(path: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---/.exec(readFileSync(path, 'utf8'));
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split('\n')) {
    const km = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (km) out[km[1]] = km[2].trim();
  }
  return out;
}

describe('distillResource', () => {
  it('merges summary + tags + distilled_at into frontmatter and writes a ## Distilled section', () => {
    const res = mod.distillResource({
      vaultRoot,
      path: filePath,
      summary: 'A small guide to widgets.',
      keyPoints: 'point one|point two',
      tags: 'b,c',
      now: () => new Date('2026-06-20T00:00:00.000Z'),
    });

    expect(res.path).toBe(filePath);
    expect(res.distilledAt).toBe('2026-06-20T00:00:00.000Z');
    expect(res.keyPointCount).toBe(2);

    const f = fm(filePath);
    expect(f.summary).toBe('A small guide to widgets.');
    expect(f.distilled_at).toBe('2026-06-20T00:00:00.000Z');
    // tags merged + deduped (a,b existing + b,c new -> a,b,c)
    expect(f.tags).toBe('a,b,c');

    const content = readFileSync(filePath, 'utf8');
    expect(content).toContain('<!-- orion:distilled -->');
    expect(content).toContain('## Distilled');
    expect(content).toContain('A small guide to widgets.');
    expect(content).toContain('- point one');
    expect(content).toContain('- point two');
    expect(content).toContain('Original body.'); // original body preserved
  });

  it('is idempotent — re-distilling replaces the block, never appends a second', () => {
    mod.distillResource({ vaultRoot, path: filePath, summary: 'First essence.', keyPoints: 'p1' });
    mod.distillResource({ vaultRoot, path: filePath, summary: 'Second essence.', keyPoints: 'p2' });

    const content = readFileSync(filePath, 'utf8');
    expect(content.match(/<!-- orion:distilled -->/g)?.length).toBe(1);
    expect(content).toContain('Second essence.');
    expect(content).not.toContain('First essence.');
    expect(content).toContain('- p2');
    expect(content).not.toContain('- p1');
    expect(fm(filePath).summary).toBe('Second essence.');
  });

  it('rejects a path outside Resources/ (traversal guard)', () => {
    const outside = join(vaultRoot, 'Projects', 'x', 'index.md');
    mkdirSync(join(vaultRoot, 'Projects', 'x'), { recursive: true });
    writeFileSync(outside, '---\ntype: project\n---\n\nbody\n', 'utf8');
    expect(() => mod.distillResource({ vaultRoot, path: outside, summary: 's' })).toThrow(/under Resources/);
  });

  it('requires a non-empty summary', () => {
    expect(() => mod.distillResource({ vaultRoot, path: filePath, summary: '  ' })).toThrow(/summary/);
  });

  it('errors on a missing file', () => {
    expect(() => mod.distillResource({ vaultRoot, path: join(vaultRoot, 'Resources', 'bookmark', 'nope.md'), summary: 's' })).toThrow(/not found/);
  });
});
