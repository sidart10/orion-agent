import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GettingStartedPill } from '@/components/sidebar/GettingStartedPill';

const mocks = vi.hoisted(() => ({
  dismiss: vi.fn(),
  hookValue: {
    items: [
      { id: 'meet_orion', label: 'Meet Orion', completed: true },
      { id: 'first_project', label: 'Start a project', completed: false },
      { id: 'first_automation', label: 'Set up an automation', completed: false },
    ],
    completedCount: 1,
    dismissed: false,
    isComplete: false,
    dismiss: vi.fn(),
    userName: 'Sid Dani' as string | null,
  },
}));

vi.mock('@/hooks/useGettingStarted', () => ({
  useGettingStarted: () => mocks.hookValue,
}));

describe('GettingStartedPill', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hookValue.items = [
      { id: 'meet_orion', label: 'Meet Orion', completed: true },
      { id: 'first_project', label: 'Start a project', completed: false },
      { id: 'first_automation', label: 'Set up an automation', completed: false },
    ];
    mocks.hookValue.completedCount = 1;
    mocks.hookValue.dismissed = false;
    mocks.hookValue.isComplete = false;
    mocks.hookValue.dismiss = mocks.dismiss;
    mocks.hookValue.userName = 'Sid Dani';
  });

  it('hides after dismissal or completion', () => {
    mocks.hookValue.dismissed = true;
    const { rerender } = render(<GettingStartedPill />);
    expect(screen.queryByText('Next steps')).not.toBeInTheDocument();

    mocks.hookValue.dismissed = false;
    mocks.hookValue.isComplete = true;
    rerender(<GettingStartedPill />);
    expect(screen.queryByText('Next steps')).not.toBeInTheDocument();
  });

  it('shows progress and routes checklist actions to the caller', () => {
    const onStartPrompt = vi.fn();
    render(<GettingStartedPill onStartPrompt={onStartPrompt} />);

    expect(screen.getByRole('button', { name: 'Next steps 1 of 3' })).toBeInTheDocument();
    expect(screen.getAllByText('1/3')).toHaveLength(2);
    expect(screen.queryByText(/pair/i)).not.toBeInTheDocument();

    const wrapper = screen.getByTestId('getting-started-wrapper');
    const panel = screen.getByTestId('getting-started-panel');
    expect(panel).toHaveClass('opacity-0');

    fireEvent.mouseEnter(wrapper);
    expect(panel).toHaveClass('opacity-100');

    fireEvent.click(screen.getByRole('button', { name: /Start a project/ }));
    expect(onStartPrompt).toHaveBeenCalledWith(
      expect.stringContaining('Help me start a new project'),
    );
    expect(panel).toHaveClass('opacity-0');

    fireEvent.mouseEnter(wrapper);

    fireEvent.click(screen.getByRole('button', { name: /Set up an automation/ }));
    expect(onStartPrompt).toHaveBeenCalledWith(
      expect.stringContaining('Help me set up one useful automation'),
    );

    fireEvent.mouseEnter(wrapper);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss getting started' }));
    expect(mocks.dismiss).toHaveBeenCalledTimes(1);
  });

  it('routes Meet Orion through a named onboarding command', () => {
    mocks.hookValue.items = [
      { id: 'meet_orion', label: 'Meet Orion', completed: false },
      { id: 'first_project', label: 'Start a project', completed: false },
      { id: 'first_automation', label: 'Set up an automation', completed: false },
    ];
    mocks.hookValue.completedCount = 0;

    const onStartPrompt = vi.fn();
    render(<GettingStartedPill onStartPrompt={onStartPrompt} />);

    fireEvent.mouseEnter(screen.getByTestId('getting-started-wrapper'));
    fireEvent.click(screen.getByRole('button', { name: 'Meet Orion' }));

    expect(onStartPrompt).toHaveBeenCalledWith('/onboarding Sid Dani');
  });

  it('uses the wizard fallback name for Meet Orion when no name is available', () => {
    mocks.hookValue.items = [
      { id: 'meet_orion', label: 'Meet Orion', completed: false },
      { id: 'first_project', label: 'Start a project', completed: false },
      { id: 'first_automation', label: 'Set up an automation', completed: false },
    ];
    mocks.hookValue.completedCount = 0;
    mocks.hookValue.userName = null;

    const onStartPrompt = vi.fn();
    render(<GettingStartedPill onStartPrompt={onStartPrompt} />);

    fireEvent.mouseEnter(screen.getByTestId('getting-started-wrapper'));
    fireEvent.click(screen.getByRole('button', { name: 'Meet Orion' }));

    expect(onStartPrompt).toHaveBeenCalledWith('/onboarding there');
  });
});
