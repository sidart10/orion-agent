import { describe, expect, it } from 'vitest';
import { buildLogEventsFromSnapshotDiff } from '../../../../src-tauri/sidecar/vault-index/log-events.mjs';
import { diffSnapshots } from '../../../../src-tauri/sidecar/vault-index/snapshot-store.mjs';

describe('vault-index snapshot log events', () => {
  it('creates deterministic added, updated, moved, and removed event facts', () => {
    const previous = {
      capturedAt: '2026-07-07T00:00:00Z',
      files: [
        { path: 'old.md', hash: 'sha256:move', evidenceId: 'file:old' },
        { path: 'stale.md', hash: 'sha256:stale', evidenceId: 'file:stale' },
        { path: 'change.md', hash: 'sha256:before', evidenceId: 'file:change-before' },
      ],
    };
    const next = {
      capturedAt: '2026-07-07T01:00:00Z',
      files: [
        { path: 'new.md', hash: 'sha256:new', evidenceId: 'file:new' },
        { path: 'renamed.md', hash: 'sha256:move', evidenceId: 'file:renamed' },
        { path: 'change.md', hash: 'sha256:after', evidenceId: 'file:change-after' },
      ],
    };

    const events = buildLogEventsFromSnapshotDiff(diffSnapshots(previous, next), { date: '2026-07-07' });
    expect(events.map((event) => event.kind)).toEqual(
      expect.arrayContaining(['Added', 'Moved', 'Updated', 'Removed']),
    );
    expect(new Set(events.map((event) => event.eventId)).size).toBe(events.length);
  });
});
