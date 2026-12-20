import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { SettingsLayout } from '@/components/settings/SettingsLayout';

describe('SettingsLayout', () => {
  const defaultProps = {
    activeSection: 'account',
    onNavigate: vi.fn(),
  };

  it('renders sidebar and content', () => {
    render(
      <SettingsLayout {...defaultProps}>
        <div data-testid="test-content">Hello</div>
      </SettingsLayout>,
    );

    expect(screen.getByTestId('settings-page')).toBeInTheDocument();
    expect(screen.getByTestId('test-content')).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();
  });

  it('passes activeSection to nav', () => {
    render(
      <SettingsLayout {...defaultProps} activeSection="connections">
        <div>Content</div>
      </SettingsLayout>,
    );

    const navItem = screen.getByTestId('settings-nav-connections');
    expect(navItem).toHaveAttribute('aria-current', 'page');
  });

  it('calls onNavigate when nav clicked', () => {
    const onNavigate = vi.fn();
    render(
      <SettingsLayout {...defaultProps} onNavigate={onNavigate}>
        <div>Content</div>
      </SettingsLayout>,
    );

    fireEvent.click(screen.getByTestId('settings-nav-appearance'));
    expect(onNavigate).toHaveBeenCalledWith('appearance');
  });
});
