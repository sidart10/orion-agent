import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mockStartDesignTemplateInChat = vi.fn();

vi.mock('@/lib/studio/studioActions', () => ({
  startDesignTemplateInChat: (...args: unknown[]) => mockStartDesignTemplateInChat(...args),
}));

import { ResourcesTab } from '@/components/studio/ResourcesTab';
import { useStudioStore } from '@/stores/studioStore';

describe('ResourcesTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStartDesignTemplateInChat.mockResolvedValue(undefined);
    useStudioStore.getState().reset();
    useStudioStore.getState().setActiveTab('resources');
  });

  it('owns the renderable template catalog outside Skills', async () => {
    render(<ResourcesTab />);

    expect(screen.getByTestId('studio-tab-resources')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('93 resources')).toBeInTheDocument();
    expect(screen.getByTestId('section-bundled-resources')).toHaveTextContent('Built-in resources');
    expect(screen.getByTestId('design-template-row-dashboard')).toHaveTextContent('Dashboard');
    expect(screen.queryByText('Templates')).not.toBeInTheDocument();
    expect(screen.queryByText('On')).not.toBeInTheDocument();
  });

  it('provides one resource directly to the query without a skill command', async () => {
    const user = userEvent.setup();
    render(<ResourcesTab />);

    await user.click(screen.getByTestId('design-template-row-dashboard'));
    await user.click(screen.getByTestId('use-design-template'));

    await waitFor(() => {
      expect(mockStartDesignTemplateInChat).toHaveBeenCalledWith(
        expect.objectContaining({
          slug: 'dashboard',
          artifactKind: 'live-artifact',
        }),
      );
    });

    const resource = mockStartDesignTemplateInChat.mock.calls[0][0];
    expect(resource).not.toHaveProperty('useCommand');
    expect(resource).not.toHaveProperty('legacySkillName');
    expect(resource).not.toHaveProperty('enabled');
  });
});
