import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useGettingStarted } from '@/hooks/useGettingStarted';

const mocks = vi.hoisted(() => ({
  projectCount: 0,
  automationCount: 0,
  state: {
    completed_steps: [] as string[],
    user_name: null as string | null,
    checklist: { dismissed: false, completed: [] as string[] },
  },
  loadJobs: vi.fn(async () => undefined),
  mergeOnboardingState: vi.fn(async () => ({})),
  readOnboardingState: vi.fn(),
  dbSelect: vi.fn(),
  sessionSubscribe: vi.fn(() => vi.fn()),
}));

vi.mock('@/db', () => ({
  db: {
    select: mocks.dbSelect,
  },
}));

vi.mock('@/lib/onboarding/state-api', () => ({
  readOnboardingState: mocks.readOnboardingState,
  mergeOnboardingState: mocks.mergeOnboardingState,
}));

vi.mock('@/stores/cronStore', () => ({
  useCronStore: Object.assign(
    (selector: (state: { jobs: unknown[] }) => unknown) => selector({ jobs: [] }),
    { getState: () => ({ jobs: [], loadJobs: mocks.loadJobs }) },
  ),
}));

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (state: { recentSessions: unknown[] }) => unknown) => selector({ recentSessions: [] }),
    { subscribe: mocks.sessionSubscribe },
  ),
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn() },
}));

describe('useGettingStarted', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.projectCount = 0;
    mocks.automationCount = 0;
    mocks.state = {
      completed_steps: [],
      user_name: null,
      checklist: { dismissed: false, completed: [] },
    };
    mocks.readOnboardingState.mockImplementation(async () => mocks.state);
    mocks.dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('para_projects')) return [{ count: mocks.projectCount }];
      if (sql.includes('cron_jobs')) return [{ count: mocks.automationCount }];
      return [{ count: 0 }];
    });
  });

  it('does not complete items for seeded-only data', async () => {
    const { result } = renderHook(() => useGettingStarted());

    await waitFor(() => expect(result.current.completedCount).toBe(0));

    expect(result.current.items.map((item) => [item.id, item.completed])).toEqual([
      ['meet_orion', false],
      ['first_project', false],
      ['first_automation', false],
    ]);
    expect(mocks.mergeOnboardingState).not.toHaveBeenCalled();
  });

  it('latches observed completions into onboarding state', async () => {
    mocks.state.completed_steps = ['done'];
    mocks.state.user_name = ' Sid Dani ';
    mocks.projectCount = 1;
    mocks.automationCount = 1;

    const { result } = renderHook(() => useGettingStarted());

    await waitFor(() => expect(result.current.completedCount).toBe(3));
    expect(result.current.userName).toBe('Sid Dani');
    expect(mocks.mergeOnboardingState).toHaveBeenCalledWith({
      checklist: {
        dismissed: false,
        completed: expect.arrayContaining(['meet_orion', 'first_project', 'first_automation']),
      },
    });
    const projectQuery = mocks.dbSelect.mock.calls.find(([sql]) => sql.includes('para_projects'));
    expect(projectQuery?.[0]).toContain('status != ?');
    expect(projectQuery?.[0]).not.toContain('is_archived');
  });

  it('latches Meet Orion when metric probes fail', async () => {
    mocks.state.completed_steps = ['done'];
    mocks.loadJobs.mockRejectedValueOnce(new Error('cron unavailable'));
    mocks.dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('para_projects')) throw new Error('project probe failed');
      if (sql.includes('cron_jobs')) throw new Error('automation probe failed');
      return [{ count: 0 }];
    });

    const { result } = renderHook(() => useGettingStarted());

    await waitFor(() => expect(result.current.completedCount).toBe(1));
    expect(mocks.mergeOnboardingState).toHaveBeenCalledWith({
      checklist: { dismissed: false, completed: ['meet_orion'] },
    });
  });

  it('persists dismissal without clearing completed items', async () => {
    mocks.state.checklist.completed = ['meet_orion'];
    const { result } = renderHook(() => useGettingStarted());

    await waitFor(() => expect(result.current.completedCount).toBe(1));
    mocks.mergeOnboardingState.mockClear();

    await act(async () => {
      await result.current.dismiss();
    });

    expect(result.current.dismissed).toBe(true);
    expect(mocks.mergeOnboardingState).toHaveBeenCalledWith({
      checklist: { dismissed: true, completed: ['meet_orion'] },
    });
  });
});
