/**
 * updateProject manifest writeback migration tests (VAL-1B-FE).
 *
 * Proves the best-effort manifest writeback routes through `readManifest` and
 * preserves the markdown body when the manifest is an `index.md`:
 *  (e) writeback to an index.md merges frontmatter updates and RE-ATTACHES the
 *      markdown body UNCHANGED (never clobbered),
 *      and the legacy _meta.yaml path stays whole-file YAML.
 *
 * Uses the REAL `yaml` library (not mocked) so `readManifest`'s block-aware
 * frontmatter split runs for real.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { parse } from 'yaml';

const mockExecute = vi.fn();
vi.mock('@/db', () => ({
  db: {
    execute: (...args: unknown[]) => mockExecute(...args),
    select: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const mockGetProjectById = vi.fn();
vi.mock('@/lib/para/queries/projects', () => ({
  getProjectById: (...args: unknown[]) => mockGetProjectById(...args),
}));

const mockReadTextFile = vi.fn();
const mockWriteTextFile = vi.fn();
const mockExists = vi.fn();
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: (...args: unknown[]) => mockReadTextFile(...args),
  writeTextFile: (...args: unknown[]) => mockWriteTextFile(...args),
  exists: (...args: unknown[]) => mockExists(...args),
}));

import { updateProject } from '@/lib/para/queries/updateProject';

const ENTITY_DIR = '/Users/test/Orion/vaults/uid/Projects/my-project';

describe('updateProject manifest writeback migration (VAL-1B-FE)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockExecute.mockResolvedValue(undefined);
    mockWriteTextFile.mockResolvedValue(undefined);
  });

  // ---------------------------------------------------------------------------
  // (e) index.md writeback preserves the markdown body
  // ---------------------------------------------------------------------------
  it('(e) merges updates into the index.md frontmatter and PRESERVES the body', async () => {
    const BODY = '## Goals\n\nThe original markdown body.\n\n- a body line: id: not-this\n';
    const indexMd = ['---', 'id: proj_x', 'name: Old Name', 'status: active', '---', BODY].join('\n');

    // project.path points at the legacy _meta.yaml file by convention; the
    // entity dir carries an index.md (exists=true) so writeback prefers it.
    mockGetProjectById.mockResolvedValue({ id: 'proj_x', path: `${ENTITY_DIR}/_meta.yaml` });
    mockExists.mockImplementation(async (p: string) => p.endsWith('/index.md'));
    mockReadTextFile.mockResolvedValue(indexMd);

    await updateProject('proj_x', { name: 'New Name', status: 'paused' });

    expect(mockWriteTextFile).toHaveBeenCalledTimes(1);
    const [writtenPath, writtenContent] = mockWriteTextFile.mock.calls[0] as [string, string];
    expect(writtenPath).toBe(`${ENTITY_DIR}/index.md`);

    // The written file is still an index.md: a frontmatter fence + the body.
    expect(writtenContent.startsWith('---\n')).toBe(true);
    // Body re-attached UNCHANGED.
    expect(writtenContent).toContain('## Goals');
    expect(writtenContent).toContain('The original markdown body.');
    expect(writtenContent).toContain('a body line: id: not-this');

    // Frontmatter merged correctly (parse only the fence block).
    const fmMatch = writtenContent.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    expect(fmMatch).not.toBeNull();
    const fm = parse(fmMatch![1]) as Record<string, unknown>;
    expect(fm.name).toBe('New Name');
    expect(fm.status).toBe('paused');
    expect(fm.id).toBe('proj_x');
  });

  // ---------------------------------------------------------------------------
  // legacy _meta.yaml stays whole-file YAML (no body)
  // ---------------------------------------------------------------------------
  it('writes a legacy _meta.yaml as whole-file YAML (no frontmatter fence)', async () => {
    const metaYaml = 'id: proj_y\nname: Old\nstatus: active\n';
    mockGetProjectById.mockResolvedValue({ id: 'proj_y', path: `${ENTITY_DIR}/_meta.yaml` });
    // No index.md present -> falls back to the legacy _meta.yaml path.
    mockExists.mockResolvedValue(false);
    mockReadTextFile.mockResolvedValue(metaYaml);

    await updateProject('proj_y', { name: 'Renamed' });

    expect(mockWriteTextFile).toHaveBeenCalledTimes(1);
    const [writtenPath, writtenContent] = mockWriteTextFile.mock.calls[0] as [string, string];
    expect(writtenPath).toBe(`${ENTITY_DIR}/_meta.yaml`);
    // Whole-file YAML: NO frontmatter fence.
    expect(writtenContent.startsWith('---')).toBe(false);
    const parsed = parse(writtenContent) as Record<string, unknown>;
    expect(parsed.name).toBe('Renamed');
    expect(parsed.id).toBe('proj_y');
  });

  it('does not throw when writeback fails (best-effort)', async () => {
    mockGetProjectById.mockResolvedValue({ id: 'proj_z', path: `${ENTITY_DIR}/_meta.yaml` });
    mockExists.mockResolvedValue(false);
    mockReadTextFile.mockRejectedValue(new Error('File not found'));

    await expect(updateProject('proj_z', { name: 'Still works' })).resolves.toBeUndefined();
    expect(mockExecute).toHaveBeenCalledTimes(1);
  });
});
