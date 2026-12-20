import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

import { SettingsNav } from '@/components/settings/SettingsNav';
import { SETTINGS_SECTIONS, SETTINGS_GROUP_ORDER } from '@/components/settings/settings-sections';

describe('SettingsNav', () => {
  const defaultProps = {
    activeSection: 'account',
    onNavigate: vi.fn(),
  };

  it('renders every registry row (sections AND redirect rows)', () => {
    render(<SettingsNav {...defaultProps} />);

    for (const section of SETTINGS_SECTIONS) {
      expect(
        screen.getByTestId(`settings-nav-${section.id}`),
        `nav row missing for ${section.id}`,
      ).toBeInTheDocument();
    }
  });

  it('renders the four v3 group headings in order', () => {
    render(<SettingsNav {...defaultProps} />);

    const headings = SETTINGS_GROUP_ORDER.map((g) => screen.getByTestId(`settings-group-${g}`));
    expect(headings).toHaveLength(4);
    // DOM order matches SETTINGS_GROUP_ORDER
    for (let i = 1; i < headings.length; i++) {
      expect(
        headings[i - 1].compareDocumentPosition(headings[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  it('active section has aria-current="page"', () => {
    render(<SettingsNav {...defaultProps} activeSection="connections" />);

    const activeBtn = screen.getByTestId('settings-nav-connections');
    expect(activeBtn).toHaveAttribute('aria-current', 'page');

    const inactiveBtn = screen.getByTestId('settings-nav-appearance');
    expect(inactiveBtn).not.toHaveAttribute('aria-current');
  });

  it('clicking a nav item calls onNavigate with its id', () => {
    const onNavigate = vi.fn();
    render(<SettingsNav {...defaultProps} onNavigate={onNavigate} />);

    fireEvent.click(screen.getByTestId('settings-nav-appearance'));
    expect(onNavigate).toHaveBeenCalledWith('appearance');
  });

  it('clicking a redirect row calls onNavigate with the redirect id', () => {
    const onNavigate = vi.fn();
    render(<SettingsNav {...defaultProps} onNavigate={onNavigate} />);

    fireEvent.click(screen.getByTestId('settings-nav-agents'));
    expect(onNavigate).toHaveBeenCalledWith('agents');
  });

  it('search filters rows by label', () => {
    render(<SettingsNav {...defaultProps} />);

    fireEvent.change(screen.getByTestId('settings-search'), {
      target: { value: 'billing' },
    });

    expect(screen.getByTestId('settings-nav-billing')).toBeInTheDocument();
    expect(screen.queryByTestId('settings-nav-shortcuts')).not.toBeInTheDocument();
  });

  it('"← Orion" back link present with href="/"', () => {
    render(<SettingsNav {...defaultProps} />);

    const link = screen.getByText('Orion', { selector: 'a' });
    expect(link).toBeInTheDocument();
    expect(link.closest('a')).toHaveAttribute('href', '/');
  });

  it('version footer visible', () => {
    render(<SettingsNav {...defaultProps} />);

    expect(screen.getByText(/Orion v/)).toBeInTheDocument();
  });
});
