/**
 * VAL-012 — Entity TRUE-DELETE prunes memory_edges.
 *
 * `deleteEntityWithCleanup` (the frontend hard-delete surface) must prune ALL
 * memory_edges referencing the entity in BOTH directions
 * (`DELETE FROM memory_edges WHERE from_id = ? OR to_id = ?`) after the entity
 * row is removed.
 *
 * Test ID Convention: VAL-012-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock @/db before importing module under test
vi.mock('@/db', () => ({
  db: {
    select: vi.fn(),
    execute: vi.fn(),
  },
}));

// Mock @/lib/logger
vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { deleteEntityWithCleanup } from '@/lib/para/queries/mutations';
import { db } from '@/db';

const mockSelect = vi.mocked(db.select);
const mockExecute = vi.mocked(db.execute);

/** All execute() SQL strings (whitespace-normalized) issued during a call. */
function executeCalls(): { sql: string; params: unknown[] }[] {
  return mockExecute.mock.calls.map((c) => ({
    sql: String(c[0]).replace(/\s+/g, ' ').trim(),
    params: (c[1] as unknown[]) ?? [],
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  // canDeleteEntity issues COUNT(*) SELECTs — return zero blockers so delete proceeds.
  mockSelect.mockResolvedValue([{ count: 0 }] as never);
  mockExecute.mockResolvedValue(undefined as never);
});

describe('VAL-012 — deleteEntityWithCleanup prunes memory_edges', () => {
  it('VAL-012-1: true-deleting a project prunes ALL edges referencing it (both directions)', async () => {
    await deleteEntityWithCleanup('project', 'proj_abc123');

    const calls = executeCalls();
    const prune = calls.find((c) =>
      /DELETE FROM memory_edges WHERE from_id = \? OR to_id = \?/i.test(c.sql)
    );
    expect(prune, 'an edge-prune DELETE must be issued on true-delete').toBeTruthy();
    // Both bind slots get the SAME entity id so both endpoints are pruned.
    expect(prune!.params).toEqual(['proj_abc123', 'proj_abc123']);

    // Zero edges referencing it afterward: the prune covers from_id OR to_id.
    expect(prune!.sql).toMatch(/from_id = \? OR to_id = \?/i);
  });

  it('VAL-012-2: true-deleting an area prunes its edges', async () => {
    await deleteEntityWithCleanup('area', 'area_business');
    const prune = executeCalls().find((c) =>
      /DELETE FROM memory_edges WHERE from_id = \? OR to_id = \?/i.test(c.sql)
    );
    expect(prune).toBeTruthy();
    expect(prune!.params).toEqual(['area_business', 'area_business']);
  });

  it('VAL-012-3: true-deleting a resource prunes its edges', async () => {
    await deleteEntityWithCleanup('resource', 'res_1c72d839');
    const prune = executeCalls().find((c) =>
      /DELETE FROM memory_edges WHERE from_id = \? OR to_id = \?/i.test(c.sql)
    );
    expect(prune).toBeTruthy();
    expect(prune!.params).toEqual(['res_1c72d839', 'res_1c72d839']);
  });

  it('VAL-012-4: the entity row is still actually deleted (prune does not replace the row delete)', async () => {
    await deleteEntityWithCleanup('project', 'proj_xyz');
    const rowDelete = executeCalls().find((c) =>
      /DELETE FROM para_projects WHERE id = \?/i.test(c.sql)
    );
    expect(rowDelete, 'the entity row delete must still run').toBeTruthy();
    expect(rowDelete!.params).toEqual(['proj_xyz']);
  });

  it('VAL-012-5: when delete is blocked (user links exist) NO edge prune fires', async () => {
    // First COUNT(*) returns a blocker -> canDeleteEntity throws before any delete.
    mockSelect.mockResolvedValueOnce([{ count: 3 }] as never);
    await expect(deleteEntityWithCleanup('project', 'proj_blocked')).rejects.toThrow();
    const prune = executeCalls().find((c) =>
      /DELETE FROM memory_edges/i.test(c.sql)
    );
    expect(prune, 'a blocked delete must not prune edges').toBeFalsy();
  });
});
