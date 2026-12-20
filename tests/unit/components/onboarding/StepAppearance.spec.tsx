import { type ButtonHTMLAttributes, type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StepAppearance } from '@/components/onboarding/wizard/StepAppearance';
import { defaultOnboardingState } from '@/lib/onboarding/state-schema';

const { setTheme } = vi.hoisted(() => ({ setTheme: vi.fn() }));

vi.mock('@/components/ui', () => ({
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode; variant?: string; size?: string }) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock('@/stores/themeStore', () => ({
  useThemeStore: (selector: (s: { setTheme: typeof setTheme }) => unknown) => selector({ setTheme }),
}));

describe('StepAppearance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('offers exactly Parchment and Obsidian with Obsidian pre-selected by default', () => {
    render(<StepAppearance state={defaultOnboardingState()} onAdvance={vi.fn()} />);

    const tiles = screen.getAllByRole('radio');
    expect(tiles).toHaveLength(2);
    expect(screen.getByRole('radio', { name: /Parchment/ })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: /Obsidian/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('pre-selects a previously persisted theme_chosen on resume', () => {
    render(
      <StepAppearance
        state={{ ...defaultOnboardingState(), theme_chosen: 'parchment' }}
        onAdvance={vi.fn()}
      />,
    );

    expect(screen.getByRole('radio', { name: /Parchment/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /Obsidian/ })).toHaveAttribute('aria-checked', 'false');
  });

  it('applies a tile click live through the persisted theme store', () => {
    render(<StepAppearance state={defaultOnboardingState()} onAdvance={vi.fn()} />);

    fireEvent.click(screen.getByRole('radio', { name: /Parchment/ }));

    expect(setTheme).toHaveBeenCalledWith('parchment');
    expect(screen.getByRole('radio', { name: /Parchment/ })).toHaveAttribute('aria-checked', 'true');
  });

  it('Continue commits the selection via setTheme and advances with theme_chosen', async () => {
    const onAdvance = vi.fn().mockResolvedValue(undefined);
    render(<StepAppearance state={defaultOnboardingState()} onAdvance={onAdvance} />);

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(onAdvance).toHaveBeenCalledWith({ theme_chosen: 'obsidian' }));
    expect(setTheme).toHaveBeenCalledWith('obsidian');
  });
});
