/**
 * PARA `readParaEntity` `_meta.yaml` -> `index.md` migration tests (VAL-1B-FE).
 *
 * Proves the core entity read routes through `readManifest`:
 *  (a) a full index.md reads + validates the right fields,
 *  (b) a body line `id:` is NEVER surfaced (block-aware fence parse),
 *  (c) a legacy _meta.yaml still validates identically.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { stringify } from 'yaml';

vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn(),
  exists: vi.fn(),
}));

import { readTextFile, exists } from '@tauri-apps/plugin-fs';
import { readParaEntity } from '@/lib/para/read';
import { ProjectMetaSchema } from '@/lib/para/schemas/project';

const validProjectMeta = {
  id: 'proj_abc123456789',
  name: 'Test Project',
  description: 'A test project',
  status: 'active' as const,
  priority: 'high' as const,
  created_at: '2026-06-17T00:00:00Z',
  updated_at: '2026-06-17T00:00:00Z',
};

describe('readParaEntity manifest migration (VAL-1B-FE)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exists).mockResolvedValue(true);
  });

  // ---------------------------------------------------------------------------
  // (a) full index.md reads + validates
  // ---------------------------------------------------------------------------
  it('(a) reads a full index.md manifest (frontmatter fence + body)', async () => {
    const indexMd = `---\n${stringify(validProjectMeta)}---\n## Notes\n\nProject details here.`;
    vi.mocked(readTextFile).mockResolvedValue(indexMd);

    const result = await readParaEntity('Orion/Projects/test/index.md', ProjectMetaSchema);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.id).toBe('proj_abc123456789');
      expect(result.value.name).toBe('Test Project');
      expect(result.value.status).toBe('active');
    }
  });

  // ---------------------------------------------------------------------------
  // (b) a body line `id:` is never surfaced
  // ---------------------------------------------------------------------------
  it('(b) never surfaces a body `id:`/`name:` line from an index.md', async () => {
    const indexMd = [
      '---',
      ...stringify(validProjectMeta).trimEnd().split('\n'),
      '---',
      '## Body',
      '',
      'id: proj_NOT_THIS',
      'name: Fake Name From Body',
    ].join('\n');
    vi.mocked(readTextFile).mockResolvedValue(indexMd);

    const result = await readParaEntity('Orion/Projects/test/index.md', ProjectMetaSchema);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.id).toBe('proj_abc123456789');
      expect(result.value.id).not.toBe('proj_NOT_THIS');
      expect(result.value.name).toBe('Test Project');
      expect(result.value.name).not.toBe('Fake Name From Body');
    }
  });

  // ---------------------------------------------------------------------------
  // (c) legacy _meta.yaml still validates identically
  // ---------------------------------------------------------------------------
  it('(c) reads a legacy whole-file _meta.yaml identically', async () => {
    vi.mocked(readTextFile).mockResolvedValue(stringify(validProjectMeta));

    const result = await readParaEntity('Orion/Projects/test/_meta.yaml', ProjectMetaSchema);
    expect(result.isOk()).toBe(true);
    if (result.isOk()) {
      expect(result.value.id).toBe('proj_abc123456789');
      expect(result.value.name).toBe('Test Project');
      expect(result.value.priority).toBe('high');
    }
  });
});
