import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ONBOARDING_PROJECT_ID } from '@/lib/onboarding/constants';

const mocks = vi.hoisted(() => ({
  dbSelect: vi.fn(),
}));

vi.mock('@/db', () => ({
  db: {
    select: mocks.dbSelect,
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
  },
}));

import { hasUserCreatedData } from '@/lib/para/queries/home-stats';

describe('home-stats queries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('checks user projects using the para_projects status archive schema', async () => {
    mocks.dbSelect.mockResolvedValueOnce([{ count: 1 }]);

    await expect(hasUserCreatedData()).resolves.toBe(true);

    const [sql, params] = mocks.dbSelect.mock.calls[0];
    expect(sql).toContain('para_projects');
    expect(sql).toContain('status != ?');
    expect(sql).not.toContain('is_archived');
    expect(params).toEqual([ONBOARDING_PROJECT_ID, 'archived']);
  });

  it('does not count seeded-only project data as user-created data', async () => {
    mocks.dbSelect
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([{ count: 0 }])
      .mockResolvedValueOnce([{ sessions: 0 }]);

    await expect(hasUserCreatedData()).resolves.toBe(false);

    expect(mocks.dbSelect).toHaveBeenCalledTimes(4);
  });
});
