/**
 * FallbackPreview Unit Tests
 * Story 3.4: Fallback Preview for Unsupported File Types
 *
 * Tests for the fallback preview component that shows file metadata
 * and an "Open in default app" button for unsupported file types.
 * RED phase: Components do NOT exist yet — all tests should fail.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Mock Tauri filesystem plugin — use vi.hoisted so variables are available inside hoisted vi.mock factory
const { mockStat } = vi.hoisted(() => ({
  mockStat: vi.fn().mockResolvedValue({
    size: 1024 * 50, // 50KB
    mtime: new Date('2026-02-10T12:00:00Z'),
    isFile: true,
  }),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  stat: mockStat,
}));

// Mock Tauri shell plugin — use vi.hoisted
const { mockOpen } = vi.hoisted(() => ({
  mockOpen: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: mockOpen,
}));

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}));

import FallbackPreview from '@/components/canvas/editors/FallbackPreview';

describe('FallbackPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStat.mockResolvedValue({
      size: 1024 * 50, // 50KB
      mtime: new Date('2026-02-10T12:00:00Z'),
      isFile: true,
    });
  });

  test('3.4-UNIT-004: FallbackPreview shows "file type not supported" message', async () => {
    render(<FallbackPreview filePath="/path/to/data.xyz" fileName="data.xyz" extension="xyz" />);

    await waitFor(() => {
      const text = screen.getByText(/not supported|cannot be previewed/i);
      expect(text).toBeInTheDocument();
    });
  });

  test('3.4-UNIT-005: FallbackPreview shows file metadata (name, size, modified date)', async () => {
    render(<FallbackPreview filePath="/path/to/data.xyz" fileName="data.xyz" extension="xyz" />);

    // Wait for stat() to resolve and metadata to render
    await waitFor(() => {
      // File name
      expect(screen.getByText(/data\.xyz/)).toBeInTheDocument();
    });

    // File size — 50KB
    await waitFor(() => {
      expect(screen.getByText(/50\s?KB/i)).toBeInTheDocument();
    });

    // Modified date — some formatted form of 2026-02-10
    await waitFor(() => {
      expect(screen.getByText(/2026|Feb(ruary)?\s*10|02[/-]10/)).toBeInTheDocument();
    });
  });

  test('3.4-UNIT-006: FallbackPreview shows file extension description', async () => {
    render(<FallbackPreview filePath="/path/to/data.xyz" fileName="data.xyz" extension="xyz" />);

    await waitFor(() => {
      // The extension description should be displayed (e.g. ".xyz file — cannot be previewed")
      expect(screen.getByText(/\.xyz file/)).toBeInTheDocument();
    });
  });

  test('3.4-UNIT-007: FallbackPreview has "Open in default app" button', async () => {
    render(<FallbackPreview filePath="/path/to/data.xyz" fileName="data.xyz" extension="xyz" />);

    await waitFor(() => {
      const openButton = screen.getByRole('button', { name: /open/i });
      expect(openButton).toBeInTheDocument();
    });
  });

  test('3.4-UNIT-008: "Open in default app" button calls Tauri shell.open', async () => {
    const user = userEvent.setup();

    render(<FallbackPreview filePath="/path/to/data.xyz" fileName="data.xyz" extension="xyz" />);

    // Click the Open button
    const openButton = await screen.findByRole('button', { name: /open/i });
    await user.click(openButton);

    // openPath should have been called with the file path
    expect(mockOpen).toHaveBeenCalledWith(expect.stringContaining('/path/to/data.xyz'));
  });

  test('3.4-UNIT-009: FallbackPreview handles stat errors gracefully', async () => {
    // Make stat reject
    mockStat.mockRejectedValue(new Error('File not found'));

    render(
      <FallbackPreview filePath="/path/to/missing.xyz" fileName="missing.xyz" extension="xyz" />,
    );

    // Should not crash — component should still render
    await waitFor(() => {
      // The "Open" button should still be present even if stat fails
      const openButton = screen.getByRole('button', { name: /open/i });
      expect(openButton).toBeInTheDocument();
    });

    // Metadata should show "Unknown" or be hidden gracefully
    // Size should not show "NaN" or throw
    expect(screen.queryByText(/NaN/)).toBeNull();
  });

  test('3.4-UNIT-010: FallbackPreview shows an icon for unknown file type', async () => {
    render(<FallbackPreview filePath="/path/to/data.xyz" fileName="data.xyz" extension="xyz" />);

    await waitFor(() => {
      // An SVG icon element should be present (lucide-react renders as SVG)
      const svgIcon = document.querySelector('svg');
      expect(svgIcon).not.toBeNull();
    });
  });
});
