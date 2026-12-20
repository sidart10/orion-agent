/**
 * ContentViewer Component Tests
 *
 * Tests the inline content viewer used in Commands/Skills/Agents sections.
 * Reads viewer state from the marketplace store.
 *
 * Test cases:
 * - Loading state shows spinner + "Loading content..."
 * - Content not found shows "File not found"
 * - Rendered mode uses ReactMarkdown with prose classes
 * - Source mode shows <pre> with raw text
 * - Copy button writes to clipboard
 * - File path shown in toolbar
 * - Mode toggle buttons call setViewerMode
 *
 * @see src/components/marketplace/ContentViewer.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

// =============================================================================
// Mock Setup
// =============================================================================

vi.mock('@/lib/plugins/plugin-manager', () => ({
  listPlugins: vi.fn(),
  setPluginEnabled: vi.fn(),
  getPluginDetail: vi.fn(),
  readPluginFileContent: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), debug: vi.fn(), info: vi.fn() },
}))

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}))

// Mock ReactMarkdown to avoid parsing overhead in tests
vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => (
    <div data-testid="react-markdown">{children}</div>
  ),
}))

vi.mock('remark-gfm', () => ({
  default: () => {},
}))

import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { ContentViewer } from '@/components/marketplace/ContentViewer'

// =============================================================================
// Helpers
// =============================================================================

function setViewerState(overrides: Partial<ReturnType<typeof useMarketplaceStore.getState>>) {
  useMarketplaceStore.setState(overrides)
}

// =============================================================================
// Tests
// =============================================================================

describe('ContentViewer', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    useMarketplaceStore.setState({
      viewerContent: null,
      viewerFilePath: null,
      viewerLoading: false,
      viewerMode: 'rendered',
      expandedItem: null,
    })

    // Mock clipboard
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    })
  })

  // ---------------------------------------------------------------------------
  // Loading State
  // ---------------------------------------------------------------------------

  describe('Loading state', () => {
    it('shows spinner and "Loading content..." when viewerLoading is true', () => {
      setViewerState({ viewerLoading: true })
      render(<ContentViewer />)

      expect(screen.getByText('Loading content...')).toBeInTheDocument()
    })

    it('does not show content area when loading', () => {
      setViewerState({ viewerLoading: true })
      render(<ContentViewer />)

      expect(screen.queryByTestId('content-viewer')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Content Not Found
  // ---------------------------------------------------------------------------

  describe('Content not found', () => {
    it('shows "File not found" when viewerContent is null and not loading', () => {
      setViewerState({ viewerContent: null, viewerLoading: false })
      render(<ContentViewer />)

      expect(screen.getByText('File not found')).toBeInTheDocument()
    })

    it('does not show content-viewer testid when no content', () => {
      setViewerState({ viewerContent: null, viewerLoading: false })
      render(<ContentViewer />)

      expect(screen.queryByTestId('content-viewer')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Rendered Mode
  // ---------------------------------------------------------------------------

  describe('Rendered mode', () => {
    it('renders ReactMarkdown with content when viewerMode is rendered', () => {
      setViewerState({
        viewerContent: '# Hello World\n\nSome text.',
        viewerFilePath: '/path/to/file.md',
        viewerMode: 'rendered',
      })
      render(<ContentViewer />)

      expect(screen.getByTestId('content-viewer')).toBeInTheDocument()
      expect(screen.getByTestId('react-markdown')).toBeInTheDocument()
      // Mock ReactMarkdown renders children as text; content includes newlines
      expect(screen.getByTestId('react-markdown').textContent).toContain('# Hello World')
      expect(screen.getByTestId('react-markdown').textContent).toContain('Some text.')
    })

    it('has prose classes on rendered container', () => {
      setViewerState({
        viewerContent: 'Test content',
        viewerFilePath: '/path/to/file.md',
        viewerMode: 'rendered',
      })
      const { container } = render(<ContentViewer />)

      const proseDiv = container.querySelector('.prose')
      expect(proseDiv).not.toBeNull()
      expect(proseDiv?.className).toContain('prose-sm')
      expect(proseDiv?.className).toContain('prose-invert')
    })
  })

  // ---------------------------------------------------------------------------
  // Source Mode
  // ---------------------------------------------------------------------------

  describe('Source mode', () => {
    it('shows raw content in <pre> when viewerMode is source', () => {
      setViewerState({
        viewerContent: '# Raw markdown\n\n- bullet',
        viewerFilePath: '/path/to/file.md',
        viewerMode: 'source',
      })
      render(<ContentViewer />)

      const pre = screen.getByTestId('content-viewer').querySelector('pre')
      expect(pre).not.toBeNull()
      expect(pre!.textContent).toContain('# Raw markdown')
    })

    it('does not render ReactMarkdown in source mode', () => {
      setViewerState({
        viewerContent: 'Some text',
        viewerFilePath: '/path/to/file.md',
        viewerMode: 'source',
      })
      render(<ContentViewer />)

      expect(screen.queryByTestId('react-markdown')).not.toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Copy Button
  // ---------------------------------------------------------------------------

  describe('Copy button', () => {
    it('writes content to clipboard on click', async () => {
      setViewerState({
        viewerContent: 'Copy this text',
        viewerFilePath: '/path/to/file.md',
        viewerMode: 'rendered',
      })
      render(<ContentViewer />)

      const copyBtn = screen.getByLabelText('Copy to clipboard')
      fireEvent.click(copyBtn)

      await waitFor(() => {
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith('Copy this text')
      })
    })
  })

  // ---------------------------------------------------------------------------
  // File Path
  // ---------------------------------------------------------------------------

  describe('File path', () => {
    it('displays viewerFilePath in toolbar', () => {
      setViewerState({
        viewerContent: 'Some content',
        viewerFilePath: '/Users/test/Orion/.orion/plugins/prod/commands/triage.md',
        viewerMode: 'rendered',
      })
      render(<ContentViewer />)

      expect(screen.getByText('/Users/test/Orion/.orion/plugins/prod/commands/triage.md')).toBeInTheDocument()
    })
  })

  // ---------------------------------------------------------------------------
  // Mode Toggle
  // ---------------------------------------------------------------------------

  describe('Mode toggle', () => {
    it('calls setViewerMode("rendered") when Eye button clicked', () => {
      const setViewerMode = vi.fn()
      setViewerState({
        viewerContent: 'Some content',
        viewerFilePath: '/path/to/file.md',
        viewerMode: 'source',
        setViewerMode,
      })
      render(<ContentViewer />)

      fireEvent.click(screen.getByLabelText('Rendered view'))
      expect(setViewerMode).toHaveBeenCalledWith('rendered')
    })

    it('calls setViewerMode("source") when Code button clicked', () => {
      const setViewerMode = vi.fn()
      setViewerState({
        viewerContent: 'Some content',
        viewerFilePath: '/path/to/file.md',
        viewerMode: 'rendered',
        setViewerMode,
      })
      render(<ContentViewer />)

      fireEvent.click(screen.getByLabelText('Source view'))
      expect(setViewerMode).toHaveBeenCalledWith('source')
    })
  })
})
