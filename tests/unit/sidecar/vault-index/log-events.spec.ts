import { describe, expect, it } from 'vitest';
import { buildLogEventsFromSnapshotDiff } from '../../../../src-tauri/sidecar/vault-index/log-events.mjs';

describe('vault-index log events', () => {
  it('creates facts from snapshot changes but skips generated index/log changes', () => {
    const events = buildLogEventsFromSnapshotDiff({
      added: [
        { path: 'Resources/research/new.md', hash: 'sha256:a' },
        { path: 'Resources/research/log.md', hash: 'sha256:b' },
      ],
      removed: [],
      updated: [{ after: { path: 'Resources/research/index.md', hash: 'sha256:c' } }],
      moved: [],
    }, { date: '2026-07-07' });
    expect(events).toHaveLength(1);
    expect(events[0].kind).toBe('Added');
    expect(events[0].affectedPaths).toEqual(['Resources/research/new.md']);
  });
});
