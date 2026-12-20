/**
 * VAL-1F: readYamlIdFromPath both-format read contract.
 *
 * Phase-1 retargeted `readYamlIdFromPath` (src/db/migrations/yaml-id-migration.ts)
 * to route through `readManifest` (src/lib/para/manifest-frontmatter.ts), so the
 * one-time YAML-id migration reads BOTH the legacy `_meta.yaml` AND the new
 * `index.md` (frontmatter fence only).
 *
 * These tests exercise the REAL function end-to-end. Only the Tauri fs layer is
 * mocked (per-path content); the `yaml` parser and the `readManifest` ->
 * `splitFrontmatter` chain run for real — that is what proves the index.md body
 * line `id: NOT-this` is never mis-parsed as the entity id (block-aware split).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Per-path in-memory filesystem the mock serves from. Keyed by the path string
// passed to exists/readTextFile (which is the home-relative manifest path).
const fsContent = new Map<string, string>();

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn(async (path: string) => fsContent.has(path)),
  readTextFile: vi.fn(async (path: string) => {
    const content = fsContent.get(path);
    if (content === undefined) throw new Error(`ENOENT: ${path}`);
    return content;
  }),
  BaseDirectory: { Home: 1 },
}));

vi.mock('@tauri-apps/api/path', () => ({
  BaseDirectory: { Home: 1 },
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// NOTE: deliberately do NOT mock `yaml` or `@/lib/para/manifest-frontmatter` —
// the real readManifest/splitFrontmatter/yaml chain must run to prove the
// block-aware (body-line-safe) behavior.
import { readYamlIdFromPath } from '@/db/migrations/yaml-id-migration';

describe('VAL-1F: readYamlIdFromPath both-format read', () => {
  beforeEach(() => {
    fsContent.clear();
  });

  // (a) legacy _meta.yaml — whole-file YAML, no fences.
  it('reads the id from a legacy _meta.yaml', async () => {
    fsContent.set('Orion/Areas/business/_meta.yaml', 'id: area_business\nname: Business\nstatus: active\n');
    // index.md does not exist -> falls back to _meta.yaml.
    const id = await readYamlIdFromPath('Orion/Areas/business');
    expect(id).toBe('area_business');
  });

  it('reads a legacy _meta.yaml when the path already names the file', async () => {
    fsContent.set('Orion/Projects/vcp/_meta.yaml', 'id: proj_vcp2026\nname: VCP\n');
    const id = await readYamlIdFromPath('Orion/Projects/vcp/_meta.yaml');
    expect(id).toBe('proj_vcp2026');
  });

  // (b) new index.md — frontmatter fence only.
  it('reads the id from an index.md (frontmatter fence only)', async () => {
    fsContent.set(
      'Orion/Areas/business/index.md',
      '---\nid: area_business\nname: Business\n---\n\n## Notes\n\nSome body content here.\n',
    );
    const id = await readYamlIdFromPath('Orion/Areas/business');
    expect(id).toBe('area_business');
  });

  it('prefers index.md over a sibling _meta.yaml', async () => {
    fsContent.set('Orion/Areas/business/index.md', '---\nid: area_business\n---\n# body\n');
    fsContent.set('Orion/Areas/business/_meta.yaml', 'id: area_STALE\n');
    const id = await readYamlIdFromPath('Orion/Areas/business');
    expect(id).toBe('area_business');
  });

  // (c) a markdown body line `id:` is never returned (block-aware split).
  it('never returns a body-line id from an index.md', async () => {
    fsContent.set(
      'Orion/Projects/demo/index.md',
      '---\nid: proj_real_id\nname: Demo\n---\n\n## Migration notes\n\nid: proj_not_this\n\nThe line above must never win.\n',
    );
    const id = await readYamlIdFromPath('Orion/Projects/demo');
    expect(id).toBe('proj_real_id');
    expect(id).not.toBe('proj_not_this');
  });

  it('uses ONLY the fence id even when the body also defines a valid id', async () => {
    // Block-aware split: the fence id wins; the body `id:` (also a *valid* PARA
    // id) must be ignored. A naive whole-file/line-scan reader would return one
    // of these non-deterministically — readManifest must return the fence id.
    fsContent.set(
      'Orion/Projects/demo/index.md',
      '---\nid: proj_fence_wins\n---\n\nid: proj_body_loses\n',
    );
    const id = await readYamlIdFromPath('Orion/Projects/demo');
    expect(id).toBe('proj_fence_wins');
    expect(id).not.toBe('proj_body_loses');
  });

  // (d) missing / malformed -> null (no throw).
  it('returns null when no manifest exists (no throw)', async () => {
    await expect(readYamlIdFromPath('Orion/Areas/nonexistent')).resolves.toBeNull();
  });

  it('returns null for malformed YAML frontmatter (no throw)', async () => {
    // Unparseable YAML inside the fence — readManifest degrades to data:null.
    fsContent.set('Orion/Areas/broken/index.md', '---\nid: : : not valid yaml : :\n---\nbody\n');
    await expect(readYamlIdFromPath('Orion/Areas/broken')).resolves.toBeNull();
  });

  it('returns null when readTextFile throws (no throw escapes)', async () => {
    // exists() reports true but readTextFile rejects -> the catch swallows to null.
    const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
    vi.mocked(exists).mockResolvedValueOnce(true);
    vi.mocked(readTextFile).mockRejectedValueOnce(new Error('boom'));
    await expect(readYamlIdFromPath('Orion/Areas/x/index.md')).resolves.toBeNull();
  });

  it('returns null for a manifest whose id is not a valid PARA id', async () => {
    fsContent.set('Orion/Areas/business/_meta.yaml', 'id: NOT_A_VALID_ID\nname: Business\n');
    const id = await readYamlIdFromPath('Orion/Areas/business');
    expect(id).toBeNull();
  });

  it('returns null when a manifest exists but carries no id', async () => {
    fsContent.set('Orion/Areas/business/_meta.yaml', 'name: Business\nstatus: active\n');
    const id = await readYamlIdFromPath('Orion/Areas/business');
    expect(id).toBeNull();
  });
});
