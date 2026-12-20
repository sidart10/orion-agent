/**
 * DeviceSection Component Tests
 * Epic A1 Story A1.6 - Settings UI
 *
 * Tests the settings UI component that displays:
 * - Friendly "This Mac" identity row (raw ID hidden by default —
 *   Sid 2026-07-04: the pairing ID is plumbing, not identity)
 * - Advanced disclosure: masked device ID (first 8 + last 4 chars),
 *   copy to clipboard, reset with confirmation
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// Mock Setup
// =============================================================================

vi.mock('@/lib/ipc/device', () => ({
  getDeviceId: vi.fn(),
  resetDeviceId: vi.fn(),
}));

import { getDeviceId, resetDeviceId } from '@/lib/ipc/device';

import { DeviceSection } from '@/components/settings/DeviceSection';

// =============================================================================
// Test Constants
// =============================================================================

const MOCK_DEVICE_ID = '550e8400-e29b-41d4-a716-446655440000';
const MASKED_DEVICE_ID = '550e8400...0000';

/** Expand the Advanced disclosure (waits for the async device-id load). */
async function expandAdvanced() {
  await waitFor(() => screen.getByTestId('device-advanced-toggle'));
  fireEvent.click(screen.getByTestId('device-advanced-toggle'));
}

// =============================================================================
// DeviceSection Tests
// =============================================================================

describe('DeviceSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getDeviceId).mockResolvedValue(MOCK_DEVICE_ID);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // Rendering Tests
  // ===========================================================================

  describe('rendering', () => {
    // DS1: Renders friendly heading
    it('renders the "This Mac" heading', async () => {
      render(<DeviceSection />);

      expect(screen.getByText('This Mac')).toBeInTheDocument();
    });

    // DS2: Raw ID is NOT visible by default
    it('hides the device ID until Advanced is expanded', async () => {
      render(<DeviceSection />);

      await waitFor(() => screen.getByTestId('device-advanced-toggle'));
      expect(screen.queryByText(MASKED_DEVICE_ID)).not.toBeInTheDocument();
    });

    // DS3: Shows masked device ID inside Advanced
    it('displays masked device ID (first 8 + last 4 chars) in Advanced', async () => {
      render(<DeviceSection />);

      await expandAdvanced();
      expect(screen.getByText(MASKED_DEVICE_ID)).toBeInTheDocument();
    });

    // DS4: Shows loading state
    it('shows loading while fetching device ID', () => {
      vi.mocked(getDeviceId).mockImplementation(
        () => new Promise(() => {}), // Never resolves
      );

      render(<DeviceSection />);

      expect(screen.getByText('Loading…')).toBeInTheDocument();
    });

    // DS5: Has copy button inside Advanced
    it('renders copy button in Advanced', async () => {
      render(<DeviceSection />);

      await expandAdvanced();
      expect(screen.getByLabelText('Copy device ID')).toBeInTheDocument();
    });
  });

  // ===========================================================================
  // Copy Functionality Tests
  // ===========================================================================

  describe('copy functionality', () => {
    // DS6: Copies to clipboard
    it('copies full device ID to clipboard on click', async () => {
      const mockClipboard = { writeText: vi.fn().mockResolvedValue(undefined) };
      Object.assign(navigator, { clipboard: mockClipboard });

      render(<DeviceSection />);

      await expandAdvanced();
      fireEvent.click(screen.getByLabelText('Copy device ID'));

      expect(mockClipboard.writeText).toHaveBeenCalledWith(MOCK_DEVICE_ID);
    });
  });

  // ===========================================================================
  // Advanced Section Tests
  // ===========================================================================

  describe('advanced section', () => {
    // DS7: Hidden by default
    it('hides reset button by default', () => {
      render(<DeviceSection />);

      expect(screen.queryByText('Reset device ID')).not.toBeInTheDocument();
    });

    // DS8: Shows on toggle
    it('shows reset button after clicking the Advanced toggle', async () => {
      render(<DeviceSection />);

      await expandAdvanced();
      expect(screen.getByText('Reset device ID')).toBeInTheDocument();
    });

    // DS9: Toggle text changes
    it('changes toggle text to "Hide advanced" when expanded', async () => {
      render(<DeviceSection />);

      await expandAdvanced();
      expect(screen.getByText('Hide advanced')).toBeInTheDocument();
    });
  });

  // ===========================================================================
  // Reset Functionality Tests
  // ===========================================================================

  describe('reset functionality', () => {
    // DS10: Confirms before reset
    it('shows confirmation dialog before reset', async () => {
      const mockConfirm = vi.spyOn(window, 'confirm').mockReturnValue(false);

      render(<DeviceSection />);

      await expandAdvanced();
      fireEvent.click(screen.getByText('Reset device ID'));

      expect(mockConfirm).toHaveBeenCalledWith(expect.stringContaining('Reset device ID'));
    });

    // DS11: Calls resetDeviceId on confirm
    it('calls resetDeviceId when confirmed', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      vi.mocked(resetDeviceId).mockResolvedValue('new-device-id-123');

      render(<DeviceSection />);

      await expandAdvanced();
      fireEvent.click(screen.getByText('Reset device ID'));

      expect(resetDeviceId).toHaveBeenCalled();
    });

    // DS12: Updates display after reset
    it('updates displayed ID after reset', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      vi.mocked(resetDeviceId).mockResolvedValue('99999999-aaaa-4bbb-8ccc-dddddddddddd');

      render(<DeviceSection />);

      await expandAdvanced();
      fireEvent.click(screen.getByText('Reset device ID'));

      await waitFor(() => {
        expect(screen.getByText('99999999...dddd')).toBeInTheDocument();
      });
    });

    // DS13: Does not reset if cancelled
    it('does not call resetDeviceId when cancelled', async () => {
      vi.spyOn(window, 'confirm').mockReturnValue(false);

      render(<DeviceSection />);

      await expandAdvanced();
      fireEvent.click(screen.getByText('Reset device ID'));

      expect(resetDeviceId).not.toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // Accessibility Tests
  // ===========================================================================

  describe('accessibility', () => {
    // DS14: Has proper heading hierarchy
    it('uses h2 for section heading', async () => {
      render(<DeviceSection />);

      const heading = screen.getByRole('heading', { name: 'This Mac' });
      expect(heading.tagName).toBe('H2');
    });

    // DS15: Section has labelledby
    it('has aria-labelledby on section', async () => {
      render(<DeviceSection />);

      const section = screen.getByRole('region', { name: 'This Mac' });
      expect(section).toBeInTheDocument();
    });
  });
});
