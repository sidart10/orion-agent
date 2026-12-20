/**
 * archiveStore unit tests — F-005 (PARA's 4th Cornerstone), IMPL-016.
 *
 * Verifies the Archive data-layer Zustand store (`src/stores/archiveStore.ts`,
 * shipped by IMPL-007). The store holds SERVER-TRUTH only; every action is an
 * IPC call + a state update. These tests exercise that contract with the IPC
 * layer fully mocked.
 *
 * The AI-WITH-YOU regression coverage in this file:
 *   - `acceptCandidate` IS the user-owned accept seam — it MUST call `archiveItem`.
 *   - `dismissCandidate` MUST NEVER call `archiveItem` — it only drops the row
 *     from the suggestions list.
 *   - `toggleRuleMode` flipping a rule TO `'auto'` MUST forward
 *     `explicitUserOptIn` — the explicit per-rule opt-in the Rust layer requires.
 *
 * Test ID convention: AST-{SEQ}.
 *
 * @see src/stores/archiveStore.ts
 * @see src/types/archive.ts
 * @see tests/integration/sidecar/auto-archive-aiwithyou.spec.ts (the cron-side gate)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from '@testing-library/react';

// =============================================================================
// Mock the IPC layer — the store's only side-effect surface.
//
// Every wrapper from `@/lib/ipc/archive` is a vi.fn(); each test sets return
// values per case. Mocking here means the store is tested in isolation from
// Tauri / the Rust backend.
// =============================================================================

vi.mock('@/lib/ipc/archive', () => ({
  listArchivedItems: vi.fn(),
  getStaleCandidates: vi.fn(),
  getAutoArchiveRules: vi.fn(),
  archiveItem: vi.fn(),
  restoreFromArchive: vi.fn(),
  saveAutoArchiveRule: vi.fn(),
}));

import {
  listArchivedItems,
  getStaleCandidates,
  getAutoArchiveRules,
  archiveItem,
  restoreFromArchive,
  saveAutoArchiveRule,
} from '@/lib/ipc/archive';

import { useArchiveStore } from '@/stores/archiveStore';
import type { ArchivedItem, ArchiveRule, StaleCandidate } from '@/types/archive';

// =============================================================================
// Fixtures
// =============================================================================

function makeItem(overrides: Partial<ArchivedItem> = {}): ArchivedItem {
  return {
    id: 'q1-launch-planning',
    category: 'project',
    name: 'Q1 launch planning',
    path: '/vault/Archive/Projects/2026-03/q1-launch-planning',
    archivedAt: '2026-03-28T10:00:00.000Z',
    sessionType: null,
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<StaleCandidate> = {}): StaleCandidate {
  return {
    autopilotRunId: 'arun_001',
    autopilotId: 'ap_archive_projects',
    archiveEntityId: 'hiring-senior-designer',
    archiveEntityType: 'project',
    archiveReason: 'No activity in 34 days — closed roles ready for archive',
    suggestedAt: '2026-05-21T03:00:00.000Z',
    ...overrides,
  };
}

function makeRule(overrides: Partial<ArchiveRule> = {}): ArchiveRule {
  return {
    id: 'ap_archive_projects',
    name: 'Archive stale projects',
    archiveCategory: 'project',
    archiveDaysIdle: 90,
    mode: 'suggest',
    enabled: true,
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    ...overrides,
  };
}

// Typed handles to the mocked IPC fns.
const listArchivedItemsMock = vi.mocked(listArchivedItems);
const getStaleCandidatesMock = vi.mocked(getStaleCandidates);
const getAutoArchiveRulesMock = vi.mocked(getAutoArchiveRules);
const archiveItemMock = vi.mocked(archiveItem);
const restoreFromArchiveMock = vi.mocked(restoreFromArchive);
const saveAutoArchiveRuleMock = vi.mocked(saveAutoArchiveRule);

beforeEach(() => {
  vi.clearAllMocks();
  // Reset the singleton store to a clean slate between tests.
  act(() => {
    useArchiveStore.getState().reset();
  });
  // Sensible defaults — individual tests override.
  listArchivedItemsMock.mockResolvedValue([]);
  getStaleCandidatesMock.mockResolvedValue([]);
  getAutoArchiveRulesMock.mockResolvedValue([]);
  // The open-tasks seam outcome: default = archived with no blocking tasks.
  archiveItemMock.mockResolvedValue({ status: 'archived', openTasks: [] });
  restoreFromArchiveMock.mockResolvedValue(undefined);
  saveAutoArchiveRuleMock.mockResolvedValue(makeRule());
});

// =============================================================================
// Initial state
// =============================================================================

describe('archiveStore — initial state', () => {
  it('AST-01: starts with the four categories, empty lists, loading=false', () => {
    const s = useArchiveStore.getState();
    expect(s.categories).toEqual(['project', 'area', 'resource', 'session']);
    expect(s.selectedCategory).toBeNull();
    expect(s.items).toEqual([]);
    expect(s.staleCandidates).toEqual([]);
    expect(s.rules).toEqual([]);
    expect(s.loading).toBe(false);
  });
});

// =============================================================================
// loadCategoryItems
// =============================================================================

describe('archiveStore — loadCategoryItems', () => {
  it('AST-02: loads a category, selects it, and populates items', async () => {
    const items = [makeItem(), makeItem({ id: 'oss-program', name: 'OSS program' })];
    listArchivedItemsMock.mockResolvedValue(items);

    await act(async () => {
      await useArchiveStore.getState().loadCategoryItems('project');
    });

    const s = useArchiveStore.getState();
    expect(listArchivedItemsMock).toHaveBeenCalledWith('project');
    expect(s.selectedCategory).toBe('project');
    expect(s.items).toEqual(items);
    expect(s.loading).toBe(false);
  });

  it('AST-03: a failed load resets loading and rethrows', async () => {
    listArchivedItemsMock.mockRejectedValue(new Error('ipc down'));

    await expect(
      act(async () => {
        await useArchiveStore.getState().loadCategoryItems('area');
      }),
    ).rejects.toThrow('ipc down');

    expect(useArchiveStore.getState().loading).toBe(false);
  });
});

// =============================================================================
// archiveItem — "archive adds to the list"
// =============================================================================

describe('archiveStore — archiveItem', () => {
  it('AST-04: archive calls the IPC and refreshes the loaded category (item appears)', async () => {
    // The on-screen category starts empty.
    listArchivedItemsMock.mockResolvedValueOnce([]);
    await act(async () => {
      await useArchiveStore.getState().loadCategoryItems('project');
    });
    expect(useArchiveStore.getState().items).toEqual([]);

    // After archiving, the refresh returns the newly-archived row.
    const archived = makeItem({ id: 'side-projects', name: 'Side Projects' });
    listArchivedItemsMock.mockResolvedValueOnce([archived]);

    await act(async () => {
      await useArchiveStore
        .getState()
        .archiveItem('side-projects', 'project', '/vault/Projects/side-projects');
    });

    expect(archiveItemMock).toHaveBeenCalledWith({
      id: 'side-projects',
      category: 'project',
      sourcePath: '/vault/Projects/side-projects',
    });
    // The archived item is now in the list — "archive adds to the list".
    expect(useArchiveStore.getState().items).toEqual([archived]);
  });

  it('AST-11: a needsDecision outcome sets pendingTaskDecision and archives nothing', async () => {
    const openTasks = [{ id: 'task_1', title: 'Finish the brief', status: 'todo' }];
    archiveItemMock.mockResolvedValueOnce({ status: 'needsDecision', openTasks });
    listArchivedItemsMock.mockClear();

    let archived: boolean | undefined;
    await act(async () => {
      archived = await useArchiveStore
        .getState()
        .archiveItem('busy-project', 'project', '/vault/Projects/busy-project', 'Busy Project');
    });

    expect(archived).toBe(false);
    const pending = useArchiveStore.getState().pendingTaskDecision;
    expect(pending).not.toBeNull();
    expect(pending?.request).toEqual({
      id: 'busy-project',
      category: 'project',
      sourcePath: '/vault/Projects/busy-project',
    });
    expect(pending?.displayName).toBe('Busy Project');
    expect(pending?.openTasks).toEqual(openTasks);
    // No refresh — nothing was archived.
    expect(listArchivedItemsMock).not.toHaveBeenCalled();
  });

  it('AST-12: resolvePendingArchive re-submits with the decision and clears the pending state', async () => {
    archiveItemMock.mockResolvedValueOnce({
      status: 'needsDecision',
      openTasks: [{ id: 'task_1', title: 'Open work', status: 'in_progress' }],
    });
    await act(async () => {
      await useArchiveStore
        .getState()
        .archiveItem('busy-project', 'project', '/vault/Projects/busy-project');
    });
    expect(useArchiveStore.getState().pendingTaskDecision).not.toBeNull();

    await act(async () => {
      await useArchiveStore.getState().resolvePendingArchive('move', 'proj_successor');
    });

    expect(archiveItemMock).toHaveBeenLastCalledWith({
      id: 'busy-project',
      category: 'project',
      sourcePath: '/vault/Projects/busy-project',
      openTaskAction: 'move',
      moveToProjectId: 'proj_successor',
    });
    expect(useArchiveStore.getState().pendingTaskDecision).toBeNull();
  });

  it('AST-15: a repeat needsDecision on resolve keeps the decision pending with fresh tasks', async () => {
    archiveItemMock.mockResolvedValueOnce({
      status: 'needsDecision',
      openTasks: [{ id: 'task_1', title: 'Open work', status: 'todo' }],
    });
    await act(async () => {
      await useArchiveStore.getState().archiveItem('busy-project', 'project', '/x');
    });

    // The re-submit ALSO returns needsDecision (a task appeared mid-dialog).
    const freshTasks = [
      { id: 'task_1', title: 'Open work', status: 'todo' },
      { id: 'task_2', title: 'Just created', status: 'in_progress' },
    ];
    archiveItemMock.mockResolvedValueOnce({ status: 'needsDecision', openTasks: freshTasks });

    let archived: boolean | undefined;
    await act(async () => {
      archived = await useArchiveStore.getState().resolvePendingArchive('archive');
    });

    // NOT archived — the pending decision survives with the refreshed list.
    expect(archived).toBe(false);
    const pending = useArchiveStore.getState().pendingTaskDecision;
    expect(pending?.openTasks).toEqual(freshTasks);
    expect(pending?.request.id).toBe('busy-project');
  });

  it('AST-13: cancelPendingArchive clears the pending decision without archiving', async () => {
    archiveItemMock.mockResolvedValueOnce({
      status: 'needsDecision',
      openTasks: [{ id: 'task_1', title: 'Open work', status: 'todo' }],
    });
    await act(async () => {
      await useArchiveStore.getState().archiveItem('busy-project', 'project', '/x');
    });
    archiveItemMock.mockClear();

    act(() => {
      useArchiveStore.getState().cancelPendingArchive();
    });

    expect(useArchiveStore.getState().pendingTaskDecision).toBeNull();
    expect(archiveItemMock).not.toHaveBeenCalled();
  });

  it('AST-05: archiving a category that is NOT on screen does not refresh', async () => {
    // 'project' is the loaded category.
    await act(async () => {
      await useArchiveStore.getState().loadCategoryItems('project');
    });
    listArchivedItemsMock.mockClear();

    // Archive an 'area' — a different category. No refresh should fire.
    await act(async () => {
      await useArchiveStore.getState().archiveItem('old-area', 'area');
    });

    expect(archiveItemMock).toHaveBeenCalledOnce();
    expect(listArchivedItemsMock).not.toHaveBeenCalled();
  });
});

// =============================================================================
// restoreItem — "restore removes from the list"
// =============================================================================

describe('archiveStore — restoreItem', () => {
  it('AST-06: restore calls the IPC and drops the item from the loaded list', async () => {
    const keep = makeItem({ id: 'keep-me', name: 'Keep me' });
    const restore = makeItem({ id: 'restore-me', name: 'Restore me' });
    listArchivedItemsMock.mockResolvedValue([keep, restore]);

    await act(async () => {
      await useArchiveStore.getState().loadCategoryItems('project');
    });
    expect(useArchiveStore.getState().items).toHaveLength(2);

    await act(async () => {
      await useArchiveStore.getState().restoreItem({
        id: 'restore-me',
        category: 'project',
        sourcePath: '/vault/Archive/Projects/2026-03/restore-me',
        destination: '/vault/Projects',
      });
    });

    expect(restoreFromArchiveMock).toHaveBeenCalledWith({
      id: 'restore-me',
      category: 'project',
      sourcePath: '/vault/Archive/Projects/2026-03/restore-me',
      destination: '/vault/Projects',
    });
    // "restore removes from the list" — only the untouched item remains.
    const s = useArchiveStore.getState();
    expect(s.items).toHaveLength(1);
    expect(s.items[0].id).toBe('keep-me');
  });
});

// =============================================================================
// loadStaleCandidates
// =============================================================================

describe('archiveStore — loadStaleCandidates', () => {
  it('AST-07: loads the proposed candidates into staleCandidates', async () => {
    const candidates = [makeCandidate(), makeCandidate({ autopilotRunId: 'arun_002' })];
    getStaleCandidatesMock.mockResolvedValue(candidates);

    await act(async () => {
      await useArchiveStore.getState().loadStaleCandidates();
    });

    expect(useArchiveStore.getState().staleCandidates).toEqual(candidates);
    expect(useArchiveStore.getState().loading).toBe(false);
  });
});

// =============================================================================
// acceptCandidate — the AI-WITH-YOU user-owned accept seam
// =============================================================================

describe('archiveStore — acceptCandidate (AI-WITH-YOU accept seam)', () => {
  it('AST-08: acceptCandidate calls archiveItem with the candidate entity', async () => {
    const candidate = makeCandidate({
      archiveEntityId: 'hiring-senior-designer',
      archiveEntityType: 'project',
    });

    await act(async () => {
      await useArchiveStore.getState().acceptCandidate(candidate);
    });

    // Accept = archive the proposed entity. This IS the user-owned accept.
    expect(archiveItemMock).toHaveBeenCalledOnce();
    expect(archiveItemMock).toHaveBeenCalledWith({
      id: 'hiring-senior-designer',
      category: 'project',
    });
  });

  it('AST-09: acceptCandidate drops the accepted candidate from the list', async () => {
    const accepted = makeCandidate({ autopilotRunId: 'arun_accept' });
    const other = makeCandidate({ autopilotRunId: 'arun_other' });
    getStaleCandidatesMock.mockResolvedValue([accepted, other]);

    await act(async () => {
      await useArchiveStore.getState().loadStaleCandidates();
    });
    expect(useArchiveStore.getState().staleCandidates).toHaveLength(2);

    await act(async () => {
      await useArchiveStore.getState().acceptCandidate(accepted);
    });

    const remaining = useArchiveStore.getState().staleCandidates;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].autopilotRunId).toBe('arun_other');
  });

  it('AST-14: accepting a candidate blocked on open tasks keeps it pending until resolved', async () => {
    const accepted = makeCandidate({
      autopilotRunId: 'arun_blocked',
      archiveEntityId: 'proj_busy',
      archiveEntityType: 'project',
    });
    getStaleCandidatesMock.mockResolvedValue([accepted]);
    await act(async () => {
      await useArchiveStore.getState().loadStaleCandidates();
    });

    archiveItemMock.mockResolvedValueOnce({
      status: 'needsDecision',
      openTasks: [{ id: 'task_1', title: 'Open work', status: 'todo' }],
    });
    await act(async () => {
      await useArchiveStore.getState().acceptCandidate(accepted);
    });

    // The candidate is NOT dropped yet — the accept is blocked on the decision.
    expect(useArchiveStore.getState().staleCandidates).toHaveLength(1);
    expect(useArchiveStore.getState().pendingTaskDecision?.fromCandidateRunId).toBe('arun_blocked');

    // Resolving completes the accept: archive + drop the candidate.
    await act(async () => {
      await useArchiveStore.getState().resolvePendingArchive('archive');
    });
    expect(useArchiveStore.getState().staleCandidates).toHaveLength(0);
    expect(useArchiveStore.getState().pendingTaskDecision).toBeNull();
  });

  it('AST-10: a candidate with a null entity type falls back to "resource"', async () => {
    const candidate = makeCandidate({
      archiveEntityId: 'orphan-entity',
      archiveEntityType: null,
    });

    await act(async () => {
      await useArchiveStore.getState().acceptCandidate(candidate);
    });

    expect(archiveItemMock).toHaveBeenCalledWith({
      id: 'orphan-entity',
      category: 'resource',
    });
  });
});

// =============================================================================
// dismissCandidate — MUST NEVER archive (the core AI-WITH-YOU invariant)
// =============================================================================

describe('archiveStore — dismissCandidate (AI-WITH-YOU: never archives)', () => {
  it('AST-11: dismissCandidate NEVER calls archiveItem', async () => {
    const candidate = makeCandidate();

    act(() => {
      useArchiveStore.getState().dismissCandidate(candidate);
    });

    // The regression gate: dismiss is a list-only operation. It must not
    // archive, must not move a file, must not call any write IPC.
    expect(archiveItemMock).not.toHaveBeenCalled();
    expect(restoreFromArchiveMock).not.toHaveBeenCalled();
    expect(saveAutoArchiveRuleMock).not.toHaveBeenCalled();
  });

  it('AST-12: dismissCandidate removes only the dismissed candidate from the list', async () => {
    const dismissed = makeCandidate({ autopilotRunId: 'arun_dismiss' });
    const keep = makeCandidate({ autopilotRunId: 'arun_keep' });
    getStaleCandidatesMock.mockResolvedValue([dismissed, keep]);

    await act(async () => {
      await useArchiveStore.getState().loadStaleCandidates();
    });

    act(() => {
      useArchiveStore.getState().dismissCandidate(dismissed);
    });

    const remaining = useArchiveStore.getState().staleCandidates;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].autopilotRunId).toBe('arun_keep');
    // Still zero archive calls after the dismiss.
    expect(archiveItemMock).not.toHaveBeenCalled();
  });
});

// =============================================================================
// loadRules / saveRule
// =============================================================================

describe('archiveStore — loadRules / saveRule', () => {
  it('AST-13: loadRules populates the rules slice from autopilots (kind=archive)', async () => {
    const rules = [makeRule(), makeRule({ id: 'ap_archive_areas', archiveCategory: 'area' })];
    getAutoArchiveRulesMock.mockResolvedValue(rules);

    await act(async () => {
      await useArchiveStore.getState().loadRules();
    });

    expect(useArchiveStore.getState().rules).toEqual(rules);
  });

  it('AST-14: saveRule writes the rule then refreshes the rule list', async () => {
    getAutoArchiveRulesMock.mockResolvedValue([makeRule()]);

    await act(async () => {
      await useArchiveStore.getState().saveRule({
        name: 'Archive stale resources',
        archiveCategory: 'resource',
        archiveDaysIdle: 60,
      });
    });

    expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith({
      name: 'Archive stale resources',
      archiveCategory: 'resource',
      archiveDaysIdle: 60,
    });
    // saveRule re-reads — the rule list reflects server truth afterwards.
    expect(getAutoArchiveRulesMock).toHaveBeenCalledOnce();
    expect(useArchiveStore.getState().rules).toHaveLength(1);
  });
});

// =============================================================================
// toggleRuleMode — the explicit per-rule Auto opt-in (AI-WITH-YOU)
// =============================================================================

describe('archiveStore — toggleRuleMode (AI-WITH-YOU: explicit Auto opt-in)', () => {
  it('AST-15: flipping suggest -> auto forwards explicitUserOptIn=true', async () => {
    const suggestRule = makeRule({ mode: 'suggest' });

    await act(async () => {
      await useArchiveStore.getState().toggleRuleMode(suggestRule, true);
    });

    // The save must carry acceptanceMode='auto' AND the explicit opt-in flag.
    expect(saveAutoArchiveRuleMock).toHaveBeenCalledOnce();
    expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        id: suggestRule.id,
        acceptanceMode: 'auto',
        explicitUserOptIn: true,
      }),
    );
  });

  it('AST-16: flipping suggest -> auto WITHOUT consent forwards explicitUserOptIn=false', async () => {
    // The caller did not collect explicit consent — the store must NOT
    // silently grant it. The Rust layer then rejects the 'auto' save.
    const suggestRule = makeRule({ mode: 'suggest' });

    await act(async () => {
      await useArchiveStore.getState().toggleRuleMode(suggestRule);
    });

    expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        acceptanceMode: 'auto',
        explicitUserOptIn: false,
      }),
    );
  });

  it('AST-17: flipping auto -> suggest needs no opt-in (explicitUserOptIn=false)', async () => {
    const autoRule = makeRule({ mode: 'auto' });

    await act(async () => {
      await useArchiveStore.getState().toggleRuleMode(autoRule, true);
    });

    // Flipping back to the safe default never carries the opt-in flag.
    expect(saveAutoArchiveRuleMock).toHaveBeenCalledWith(
      expect.objectContaining({
        acceptanceMode: 'suggest',
        explicitUserOptIn: false,
      }),
    );
  });

  it('AST-18: toggling a rule missing its category throws and does not save', async () => {
    const incompleteRule = makeRule({ archiveCategory: null, archiveDaysIdle: null });

    await expect(
      act(async () => {
        await useArchiveStore.getState().toggleRuleMode(incompleteRule, true);
      }),
    ).rejects.toThrow(/missing category or idle threshold/);

    expect(saveAutoArchiveRuleMock).not.toHaveBeenCalled();
  });
});

// =============================================================================
// reset
// =============================================================================

describe('archiveStore — reset', () => {
  it('AST-19: reset restores the initial state (sign-out)', async () => {
    listArchivedItemsMock.mockResolvedValue([makeItem()]);
    getStaleCandidatesMock.mockResolvedValue([makeCandidate()]);
    getAutoArchiveRulesMock.mockResolvedValue([makeRule()]);

    await act(async () => {
      await useArchiveStore.getState().loadCategoryItems('project');
      await useArchiveStore.getState().loadStaleCandidates();
      await useArchiveStore.getState().loadRules();
    });
    expect(useArchiveStore.getState().items.length).toBeGreaterThan(0);

    act(() => {
      useArchiveStore.getState().reset();
    });

    const s = useArchiveStore.getState();
    expect(s.selectedCategory).toBeNull();
    expect(s.items).toEqual([]);
    expect(s.staleCandidates).toEqual([]);
    expect(s.rules).toEqual([]);
    expect(s.loading).toBe(false);
  });
});
