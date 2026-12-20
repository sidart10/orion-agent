/**
 * Tests for cli/lib/para-capture.mjs :: captureResource (Phase 8 R2 sink).
 *
 * Validates the one new capture primitive:
 *  - fetch + normalize (text + HTML->markdown via readdown)
 *  - typed-subdir write under Resources/<type>/<slug>.md
 *  - provenance frontmatter (type:resource, resource_type, source_url, captured_at, content_hash, tags)
 *  - DEDUP on source_url AND content-hash
 *  - type inference from the URL when --type is omitted
 *  - path containment (traversal guard)
 *
 * Offline + deterministic via an injected fake fetchImpl (no network). Real temp
 * dirs, no vi.mock() for .mjs (ESM mocking is unreliable on .mjs imports).
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll } from 'vitest';
import { mkdirSync, readFileSync, existsSync, rmSync, readdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomBytes } from 'crypto';

let mod: any;
beforeAll(async () => {
  mod = await import('../../../../../src-tauri/sidecar/cli/lib/para-capture.mjs');
});

function createTempVault(): string {
  const id = randomBytes(8).toString('hex');
  const vaultRoot = join(tmpdir(), `capture-resource-test-${id}`);
  mkdirSync(join(vaultRoot, 'Resources'), { recursive: true });
  return vaultRoot;
}

/** Build a fake fetch returning a Response-like for known URLs. */
function fakeFetch(map: Record<string, { contentType: string; body: string }>) {
  return async (url: string) => {
    const entry = map[url];
    if (!entry) {
      return { ok: false, status: 404, headers: { get: () => null }, text: async () => '', arrayBuffer: async () => new ArrayBuffer(0) };
    }
    return {
      ok: true,
      status: 200,
      headers: { get: (n: string) => (n.toLowerCase() === 'content-type' ? entry.contentType : null) },
      text: async () => entry.body,
      arrayBuffer: async () => new TextEncoder().encode(entry.body).buffer,
    };
  };
}

/** Parse the leading YAML fence of a captured file (flat key: value). */
function frontmatterOf(path: string): Record<string, string> {
  const m = /^---\n([\s\S]*?)\n---/.exec(readFileSync(path, 'utf8'));
  const out: Record<string, string> = {};
  if (!m) return out;
  for (const line of m[1].split('\n')) {
    const km = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (km) out[km[1]] = km[2].trim();
  }
  return out;
}

describe('captureResource', () => {
  let vaultRoot: string;
  beforeEach(() => { vaultRoot = createTempVault(); });
  afterEach(() => { rmSync(vaultRoot, { recursive: true, force: true }); });

  it('writes a typed resource file with provenance frontmatter (text path)', async () => {
    const url = 'https://example.com/articles/widget-guide';
    const res = await mod.captureResource({
      vaultRoot,
      url,
      type: 'bookmark',
      tags: 'a,b',
      title: 'Widget Guide',
      fetchImpl: fakeFetch({ [url]: { contentType: 'text/plain', body: 'the body text' } }),
      now: () => new Date('2026-06-20T00:00:00.000Z'),
    });

    expect(res.deduped).toBe(false);
    expect(res.resourceType).toBe('bookmark');
    expect(res.needsReindex).toBe(true);
    expect(res.path).toBe(join(vaultRoot, 'Resources', 'bookmark', 'widget-guide.md'));
    expect(existsSync(res.path)).toBe(true);

    const fm = frontmatterOf(res.path);
    expect(fm.type).toBe('resource');
    expect(fm.resource_type).toBe('bookmark');
    expect(fm.source_url).toBe(url);
    expect(fm.captured_at).toBe('2026-06-20T00:00:00.000Z');
    expect(fm.tags).toBe('a,b');
    expect(fm.content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(res.path, 'utf8')).toContain('the body text');
  });

  it('dedups by source_url (re-capturing the same URL writes nothing new)', async () => {
    const url = 'https://example.com/dup';
    const first = await mod.captureResource({
      vaultRoot, url, type: 'bookmark', title: 'Dup One',
      fetchImpl: fakeFetch({ [url]: { contentType: 'text/plain', body: 'v1' } }),
    });
    // Second call: SAME url, DIFFERENT body — still deduped on source_url.
    const second = await mod.captureResource({
      vaultRoot, url, type: 'bookmark', title: 'Dup One Changed',
      fetchImpl: fakeFetch({ [url]: { contentType: 'text/plain', body: 'v2-different' } }),
    });

    expect(second.deduped).toBe(true);
    expect(second.reason).toBe('source_url');
    expect(second.path).toBe(first.path);
    expect(readdirSync(join(vaultRoot, 'Resources', 'bookmark')).length).toBe(1);
  });

  it('dedups by content-hash (different URL, identical content)', async () => {
    const body = 'byte-identical content';
    const a = await mod.captureResource({
      vaultRoot, url: 'https://a.example/x', type: 'bookmark', title: 'A',
      fetchImpl: fakeFetch({ 'https://a.example/x': { contentType: 'text/plain', body } }),
    });
    const b = await mod.captureResource({
      vaultRoot, url: 'https://b.example/y', type: 'bookmark', title: 'B',
      fetchImpl: fakeFetch({ 'https://b.example/y': { contentType: 'text/plain', body } }),
    });

    expect(a.deduped).toBe(false);
    expect(b.deduped).toBe(true);
    expect(b.reason).toBe('content_hash');
    expect(b.path).toBe(a.path);
  });

  it('infers the sub-type from the URL when --type is omitted', async () => {
    const arxiv = 'https://arxiv.org/abs/2310.06770';
    const yt = 'https://www.youtube.com/watch?v=abc';
    const paper = await mod.captureResource({
      vaultRoot, url: arxiv, title: 'Some Paper',
      fetchImpl: fakeFetch({ [arxiv]: { contentType: 'text/plain', body: 'paper body' } }),
    });
    const transcript = await mod.captureResource({
      vaultRoot, url: yt, title: 'Some Video',
      fetchImpl: fakeFetch({ [yt]: { contentType: 'text/plain', body: 'video body' } }),
    });

    expect(paper.resourceType).toBe('paper');
    expect(paper.path).toBe(join(vaultRoot, 'Resources', 'paper', 'some-paper.md'));
    expect(transcript.resourceType).toBe('transcript');
    expect(transcript.path).toBe(join(vaultRoot, 'Resources', 'transcript', 'some-video.md'));
  });

  it('contains the written file under Resources/<type>/ (traversal guard)', async () => {
    const url = 'https://example.com/evil';
    const res = await mod.captureResource({
      vaultRoot, url, type: 'note', title: '../../etc/passwd',
      fetchImpl: fakeFetch({ [url]: { contentType: 'text/plain', body: 'x' } }),
    });
    const noteDir = join(vaultRoot, 'Resources', 'note');
    expect(res.path.startsWith(noteDir + '/')).toBe(true);
    expect(res.path).not.toContain('..');
  });

  it('normalizes HTML to markdown via readdown', async () => {
    const url = 'https://example.com/page';
    const html = '<html><head><title>HTML Title</title></head><body><h1>Heading</h1><p>Paragraph body here.</p></body></html>';
    const res = await mod.captureResource({
      vaultRoot, url, type: 'bookmark',
      fetchImpl: fakeFetch({ [url]: { contentType: 'text/html; charset=utf-8', body: html } }),
    });
    expect(res.deduped).toBe(false);
    const content = readFileSync(res.path, 'utf8');
    expect(content).toContain('Paragraph body here.');
    // title derived from <title> when --title omitted
    expect(res.title).toBe('HTML Title');
  });

  it('rejects a missing URL', async () => {
    await expect(
      mod.captureResource({ vaultRoot, url: '', fetchImpl: fakeFetch({}) }),
    ).rejects.toThrow(/requires --url/);
  });
});
