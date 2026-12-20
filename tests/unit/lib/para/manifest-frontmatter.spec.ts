/**
 * Tests for the both-format-tolerant PARA manifest reader (VAL-P1-JS).
 *
 * Migration window: `_meta.yaml` (whole-file YAML) -> `index.md` (frontmatter
 * + markdown body). `readManifest` prefers `index.md` (block-aware frontmatter
 * via the existing `splitFrontmatter`) and falls back to legacy whole-file
 * `_meta.yaml` YAML. This spec is ADDITIVE — nothing routes through the helper
 * yet; it locks the primitive's contract.
 */

import { describe, it, expect } from 'vitest';
import { readManifest } from '@/lib/para/manifest-frontmatter';
import { splitFrontmatter } from '@/components/markdown/frontmatter';

describe('readManifest (PARA both-format manifest reader)', () => {
  describe('(a) corruption guard — body id never surfaced (block-aware)', () => {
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

    it('surfaces ONLY the frontmatter id, never the body id', () => {
      const result = readManifest(indexMd);
      expect(result.format).toBe('index.md');
      expect(result.data).not.toBeNull();
      expect(result.data?.id).toBe('real');
      // The body `id:` must never leak into the surfaced data.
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
      // Frontmatter fence must NOT appear in the body.
      expect(result.body).not.toContain('name: Demo');
    });
  });

  describe('(c) legacy fenceless _meta.yaml — whole-file YAML', () => {
    const metaYaml = 'id: x\nname: y\ntype: project\n';

    it('parses the whole file as YAML with format "_meta.yaml" and empty body', () => {
      const result = readManifest(metaYaml);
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
  });
});
