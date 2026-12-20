/**
 * WebSearchOptIn Component Tests
 * Smart Permission System - Phase 1
 *
 * Tests the "Enable web search by default" checkbox that appears
 * when granting permission to WebSearch or WebFetch tools.
 *
 * Test IDs: WEB-OPT-001 through WEB-OPT-010
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WebSearchOptIn } from '@/components/chat/permission/WebSearchOptIn';

describe('WebSearchOptIn Component', () => {
  describe('Conditional Rendering', () => {
    it('WEB-OPT-001: renders checkbox when isWebSearchTool=true', () => {
      render(<WebSearchOptIn isWebSearchTool={true} />);

      expect(screen.getByRole('checkbox')).toBeInTheDocument();
    });

    it('WEB-OPT-002: renders nothing when isWebSearchTool=false', () => {
      const { container } = render(<WebSearchOptIn isWebSearchTool={false} />);

      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(container.firstChild).toBeNull();
    });

    it('WEB-OPT-003: shows "Enable web search by default" label', () => {
      render(<WebSearchOptIn isWebSearchTool={true} />);

      expect(
        screen.getByText(/enable web search by default/i)
      ).toBeInTheDocument();
    });

    it('WEB-OPT-004: shows "won\'t ask again" clarification text', () => {
      render(<WebSearchOptIn isWebSearchTool={true} />);

      expect(screen.getByText(/won't ask again/i)).toBeInTheDocument();
    });
  });

  describe('Initial State', () => {
    it('WEB-OPT-005: checkbox is unchecked by default', () => {
      render(<WebSearchOptIn isWebSearchTool={true} />);

      const checkbox = screen.getByRole('checkbox');
      expect(checkbox).not.toBeChecked();
    });
  });

  describe('User Interaction', () => {
    it('WEB-OPT-006: toggles checkbox on click', async () => {
      const user = userEvent.setup();
      render(<WebSearchOptIn isWebSearchTool={true} />);

      const checkbox = screen.getByRole('checkbox');
      expect(checkbox).not.toBeChecked();

      await user.click(checkbox);
      expect(checkbox).toBeChecked();

      await user.click(checkbox);
      expect(checkbox).not.toBeChecked();
    });

    it('WEB-OPT-007: calls onOptInChange with true when checked', async () => {
      const user = userEvent.setup();
      const onOptInChange = vi.fn();
      render(
        <WebSearchOptIn isWebSearchTool={true} onOptInChange={onOptInChange} />
      );

      const checkbox = screen.getByRole('checkbox');
      await user.click(checkbox);

      expect(onOptInChange).toHaveBeenCalledWith(true);
    });

    it('WEB-OPT-008: calls onOptInChange with false when unchecked', async () => {
      const user = userEvent.setup();
      const onOptInChange = vi.fn();
      render(
        <WebSearchOptIn isWebSearchTool={true} onOptInChange={onOptInChange} />
      );

      const checkbox = screen.getByRole('checkbox');

      // Check it first
      await user.click(checkbox);
      onOptInChange.mockClear();

      // Then uncheck it
      await user.click(checkbox);
      expect(onOptInChange).toHaveBeenCalledWith(false);
    });

    it('WEB-OPT-009: clicking label also toggles checkbox', async () => {
      const user = userEvent.setup();
      const onOptInChange = vi.fn();
      render(
        <WebSearchOptIn isWebSearchTool={true} onOptInChange={onOptInChange} />
      );

      const label = screen.getByText(/enable web search by default/i);
      await user.click(label);

      expect(screen.getByRole('checkbox')).toBeChecked();
      expect(onOptInChange).toHaveBeenCalledWith(true);
    });
  });

  describe('Accessibility', () => {
    it('WEB-OPT-010: checkbox has accessible label', () => {
      render(<WebSearchOptIn isWebSearchTool={true} />);

      const checkbox = screen.getByRole('checkbox');
      // The label should be associated with the checkbox via the label element
      expect(checkbox).toHaveAccessibleName(/enable web search by default/i);
    });
  });
});
