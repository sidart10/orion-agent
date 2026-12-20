import { describe, expect, it } from 'vitest';
import { diffSnapshots } from '../../../../src-tauri/sidecar/vault-index/snapshot-store.mjs';

describe('vault-index snapshot diff', () => {
  it('detects added, removed, updated, and moved files', () => {
    const previous = {
      files: [
        { path: 'Resources/a/old.md', hash: 'sha256:1', size: 1 },
        { path: 'Resources/a/edit.md', hash: 'sha256:2', size: 2 },
        { path: 'Resources/a/delete.md', hash: 'sha256:3', size: 3 },
      ],
    };
    const next = {
      files: [
        { path: 'Resources/a/new.md', hash: 'sha256:4', size: 4 },
        { path: 'Resources/a/edit.md', hash: 'sha256:5', size: 2 },
        { path: 'Resources/a/moved.md', hash: 'sha256:1', size: 1 },
      ],
    };
    const diff = diffSnapshots(previous, next);
    expect(diff.added.map((f: any) => f.path)).toEqual(['Resources/a/new.md']);
    expect(diff.removed.map((f: any) => f.path)).toEqual(['Resources/a/delete.md']);
    expect(diff.updated[0].after.path).toBe('Resources/a/edit.md');
    expect(diff.moved[0].from.path).toBe('Resources/a/old.md');
  });
});
