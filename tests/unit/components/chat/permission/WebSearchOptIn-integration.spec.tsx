import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PermissionExpanded } from '@/components/chat/permission';
import { createWebSearchRequest } from '../../../../utils/permission-mocks';

const setWebSearchEnabled = vi.fn();
vi.mock('@/lib/ipc/preferences', () => ({ setWebSearchEnabled: (...args: unknown[]) => setWebSearchEnabled(...args) }));

describe('WebSearch permission opt-in', () => {
  it('persists the web preference before Allow once without legacy tool memory', async () => {
    const onAllow = vi.fn();
    render(
      <PermissionExpanded
        request={createWebSearchRequest('orion')}
        onCollapse={vi.fn()}
        onAllow={onAllow}
        onDeny={vi.fn()}
        onAllowAlways={vi.fn()}
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByTestId('permission-allow-button'));
    expect(setWebSearchEnabled).toHaveBeenCalledWith('enabled');
    expect(onAllow).toHaveBeenCalled();
  });
});
