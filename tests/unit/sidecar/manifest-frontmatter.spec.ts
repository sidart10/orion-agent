/**
 * Tests for the SIDECAR-side both-format PARA manifest reader (VAL-1B-PRIM).
 *
 * Migration window: `_meta.yaml` (whole-file YAML) -> `index.md` (frontmatter
 * + markdown body). This is the third sibling of the existing frontend
 * (`src/lib/para/manifest-frontmatter.ts`) and Rust
 * (`src-tauri/src/para/frontmatter.rs`) both-format readers — the sidecar
 * cannot import the frontend file (it lives under `src/` with `@/` aliases and
 * is part of the Next.js build), so this is a net-new `.mjs` port.
 *
 * `readManifest` prefers `index.md` (block-aware frontmatter via the local
 * `splitFrontmatter`) and falls back to legacy whole-file `_meta.yaml` YAML.
 * This spec mirrors the frontend reader's cases and is ADDITIVE — nothing
 * routes through the helper yet; it locks the primitive's contract.
 */

import { describe, it, expect } from 'vitest';
import {
  readManifest,
  splitFrontmatter,
} from '../../../src-tauri/sidecar/para/manifest-frontmatter.mjs';

describe('sidecar readManifest (PARA both-format manifest reader)', () => {
  describe('(a) corruption guard — body id never surfaced (block-aware)', () => {
    // The literal input the assertion calls out as the single most important case.
    const sentinel = '---\nid: real\n---\n\nbody with a line\nid: NOT-this\n';

    it('surfaces ONLY the frontmatter id, never the body id (sentinel input)', () => {
      const result = readManifest(sentinel);
      expect(result.format).toBe('index.md');
      expect(result.data).not.toBeNull();
      expect(result.data?.id).toBe('real');
      // The body `id:` must never leak into the surfaced data.
      expect(result.data?.id).not.toBe('NOT-this');
    });

    const indexMd = [
      '---',
      'id: real',
      'name: My Project',
      'type: project',
      '---',
      '## Notes',
      '',
      'A line that happens to look like frontmatter:',
      'id: not-this',
    ].join('\n');

    it('surfaces ONLY the frontmatter id in a multi-key fence', () => {
      const result = readManifest(indexMd);
      expect(result.format).toBe('index.md');
      expect(result.data).not.toBeNull();
      expect(result.data?.id).toBe('real');
      expect(result.data?.id).not.toBe('not-this');
    });

    it('confirms splitFrontmatter itself is block-aware (parses fence block only)', () => {
      const split = splitFrontmatter(indexMd);
      expect(split.frontmatter).not.toBeNull();
      expect(split.frontmatter?.id).toBe('real');
      expect(split.frontmatter?.id).not.toBe('not-this');
      // The body retains the misleading line — it was never parsed as YAML.
      expect(split.body).toContain('id: not-this');
    });
  });

  describe('(b) full index.md — frontmatter object + markdown body', () => {
    const indexMd = [
      '---',
      'id: proj_abc',
      'name: Demo',
      'type: project',
      'status: active',
      '---',
      '## Heading',
      '',
      'Some prose with a code fence:',
      '',
      '```ts',
      'id: fake',
      'const id = 1;',
      '```',
      '',
      'Done.',
    ].join('\n');

    it('returns the frontmatter object as data and the markdown as body', () => {
      const result = readManifest(indexMd);
      expect(result.format).toBe('index.md');
      expect(result.data).toEqual({
        id: 'proj_abc',
        name: 'Demo',
        type: 'project',
        status: 'active',
      });
      expect(result.body).toContain('## Heading');
      expect(result.body).toContain('```ts');
      expect(result.body).toContain('const id = 1;');
      // The code-fence `id: fake` is preserved in the body, never parsed.
      expect(result.body).toContain('id: fake');
      // And it never leaked into the surfaced data.
      expect(result.data?.id).toBe('proj_abc');
      expect(result.data?.id).not.toBe('fake');
      // Frontmatter fence must NOT appear in the body.
      expect(result.body).not.toContain('name: Demo');
    });
  });

  describe('(c) legacy fenceless _meta.yaml — whole-file YAML', () => {
    const metaYaml = 'id: x\nname: y\ntags:\n  - a\n';

    it('parses the whole file as YAML with format "_meta.yaml" and empty body', () => {
      const result = readManifest(metaYaml);
      expect(result.format).toBe('_meta.yaml');
      expect(result.data).toEqual({ id: 'x', name: 'y', tags: ['a'] });
      expect(result.body).toBe('');
    });

    it('parses a simple fenceless key/value document', () => {
      const result = readManifest('id: x\nname: y\ntype: project\n');
      expect(result.format).toBe('_meta.yaml');
      expect(result.data).toEqual({ id: 'x', name: 'y', type: 'project' });
      expect(result.body).toBe('');
    });
  });

  describe('(d) tolerance — plain markdown / empty / malformed', () => {
    it('plain markdown (no fence, not a YAML object) -> data null, format "none"', () => {
      const text = '# Just a heading\n\nSome plain text body.';
      const result = readManifest(text);
      expect(result.data).toBeNull();
      expect(result.format).toBe('none');
      expect(result.body).toBe(text);
    });

    it('empty string is safe', () => {
      const result = readManifest('');
      expect(result.data).toBeNull();
      expect(result.format).toBe('none');
      expect(result.body).toBe('');
    });

    it('whitespace-only string is safe', () => {
      const result = readManifest('   \n  \n');
      expect(result.data).toBeNull();
      expect(result.format).toBe('none');
    });

    it('malformed YAML never throws — returns data null', () => {
      // Unterminated flow mapping is invalid YAML.
      const text = 'id: [unterminated\n  : : :';
      expect(() => readManifest(text)).not.toThrow();
      const result = readManifest(text);
      expect(result.data).toBeNull();
      expect(result.format).toBe('none');
    });

    it('malformed frontmatter inside a fence falls through to format "none"', () => {
      const text = ['---', 'id: [unterminated', '---', 'body here'].join('\n');
      expect(() => readManifest(text)).not.toThrow();
      const result = readManifest(text);
      // splitFrontmatter returns null on a malformed fence block.
      expect(result.data).toBeNull();
      expect(result.format).toBe('none');
    });

    it('a scalar-only document (not an object) is not a manifest', () => {
      const result = readManifest('just-a-scalar');
      expect(result.data).toBeNull();
      expect(result.format).toBe('none');
    });

    it('a top-level YAML array (not an object) is not a manifest', () => {
      const result = readManifest('- a\n- b\n');
      expect(result.data).toBeNull();
      expect(result.format).toBe('none');
    });
  });

  describe('(e) CRLF — parses identically to LF', () => {
    it('CRLF index.md splits and parses identically to LF', () => {
      const lf = [
        '---',
        'id: proj_abc',
        'name: Demo',
        '---',
        '## Heading',
        '',
        'Body line.',
      ].join('\n');
      const crlf = lf.replace(/\n/g, '\r\n');

      const lfResult = readManifest(lf);
      const crlfResult = readManifest(crlf);

      expect(crlfResult.format).toBe('index.md');
      expect(crlfResult.data).toEqual(lfResult.data);
      expect(crlfResult.data).toEqual({ id: 'proj_abc', name: 'Demo' });
      expect(crlfResult.body).toContain('## Heading');
      expect(crlfResult.body).not.toContain('name: Demo');
    });

    it('CRLF corruption-guard sentinel surfaces only the frontmatter id', () => {
      const crlf = '---\r\nid: real\r\n---\r\n\r\nbody with a line\r\nid: NOT-this\r\n';
      const result = readManifest(crlf);
      expect(result.format).toBe('index.md');
      expect(result.data?.id).toBe('real');
      expect(result.data?.id).not.toBe('NOT-this');
    });
  });

  describe('(f) splitFrontmatter direct — body never leaks into frontmatter', () => {
    it('returns the fence block parsed and the body verbatim', () => {
      const text = [
        '---',
        'id: real',
        '---',
        'first body line',
        'id: leak-attempt',
      ].join('\n');
      const split = splitFrontmatter(text);
      expect(split.frontmatter).not.toBeNull();
      expect(split.frontmatter?.id).toBe('real');
      // The body's `id: leak-attempt` line must not appear in the frontmatter object.
      expect(split.frontmatter).not.toHaveProperty('leak-attempt');
      expect(Object.values(split.frontmatter ?? {})).not.toContain('leak-attempt');
      expect(split.body).toContain('id: leak-attempt');
    });

    it('returns null frontmatter and the whole text as body when no fence', () => {
      const text = 'id: x\nname: y\n';
      const split = splitFrontmatter(text);
      expect(split.frontmatter).toBeNull();
      expect(split.body).toBe(text);
    });

    it('closing fence without trailing newline still splits', () => {
      const text = '---\nid: real\n---';
      const split = splitFrontmatter(text);
      expect(split.frontmatter?.id).toBe('real');
      expect(split.body).toBe('');
    });
  });
});
