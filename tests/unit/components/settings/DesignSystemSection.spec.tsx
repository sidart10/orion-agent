/**
 * DesignSystemSection tests — guards two correctness fixes:
 *  - FIX 2: the empty-state copy must not point the shipped app at the dev-tree
 *    path `prompts/design-systems/` (which is absent from the .app).
 *  - FIX 3: the available-systems list and the saved-selection read are
 *    decoupled — a corrupt project override / vault default file must NOT blank
 *    the picker with the error box.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'

vi.mock('@/lib/ipc/design-systems', () => ({
  listDesignSystems: vi.fn(),
  getDesignSystemDefault: vi.fn(),
  setDesignSystemDefault: vi.fn(),
  getProjectDesignSystem: vi.fn(),
  setProjectDesignSystem: vi.fn(),
  listPendingDesignSystems: vi.fn(),
  acceptDesignSystem: vi.fn(),
  rejectDesignSystem: vi.fn(),
}))

import {
  listDesignSystems,
  getDesignSystemDefault,
  getProjectDesignSystem,
  listPendingDesignSystems,
  acceptDesignSystem,
  rejectDesignSystem,
  type DesignSystemSummary,
  type PendingDesignSystem,
} from '@/lib/ipc/design-systems'
import { DesignSystemSection } from '@/components/settings/DesignSystemSection'

const mockList = vi.mocked(listDesignSystems)
const mockDefault = vi.mocked(getDesignSystemDefault)
const mockProject = vi.mocked(getProjectDesignSystem)
const mockPending = vi.mocked(listPendingDesignSystems)
const mockAccept = vi.mocked(acceptDesignSystem)
const mockReject = vi.mocked(rejectDesignSystem)

function sys(slug: string, name: string): DesignSystemSummary {
  return {
    slug,
    name,
    category: null,
    source: 'bundled',
    preview: {
      bg: '#ffffff',
      surface: '#ffffff',
      fg: '#111111',
      muted: '#888888',
      border: '#dddddd',
      accent: '#D4AF37',
      fontDisplay: null,
      fontBody: null,
    },
  }
}

function pendingSys(
  slug: string,
  name: string,
  over: Partial<PendingDesignSystem> = {},
): PendingDesignSystem {
  return {
    slug,
    name,
    category: 'Imported',
    source: { type: 'shadcn', origin: 'shadcn:tweakcn.com' },
    grade: 'excellent',
    score: 83,
    coreSourceBacked: 8,
    coreTokens: 8,
    selfCheckOk: true,
    selfCheckErrorCount: 0,
    selfCheckWarnCount: 0,
    preview: {
      bg: '#ffffff',
      surface: '#ffffff',
      fg: '#111111',
      muted: '#888888',
      border: '#dddddd',
      accent: '#5b8cff',
      fontDisplay: null,
      fontBody: null,
    },
    ...over,
  }
}

describe('DesignSystemSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Default: no pending candidates (the review section renders nothing).
    mockPending.mockResolvedValue([])
  })

  it('keeps the systems list usable when the saved-selection read fails (FIX 3 — decoupled fetch)', async () => {
    mockList.mockResolvedValue([sys('editorial', 'Editorial'), sys('notion', 'Notion')])
    // A corrupt <projectDir>/.orion/design-system.json (or vault default) makes
    // the Rust serde_json parse propagate an Err.
    mockDefault.mockRejectedValue(new Error('invalid design-system.json'))

    render(<DesignSystemSection />)

    await waitFor(() => expect(screen.getByText('Editorial')).toBeInTheDocument())
    expect(screen.getByText('Notion')).toBeInTheDocument()
    // The saved-selection failure must NOT blank the picker with the error box.
    expect(screen.queryByText(/Couldn.t load design systems/i)).not.toBeInTheDocument()
  })

  it('shows the corrected empty-state copy without the dev-tree path (FIX 2)', async () => {
    mockList.mockResolvedValue([])
    mockDefault.mockResolvedValue(null)

    render(<DesignSystemSection />)

    await waitFor(() =>
      expect(screen.getByText(/No design systems available yet/i)).toBeInTheDocument(),
    )
    expect(screen.getByText(/reinstall to restore the bundled set/i)).toBeInTheDocument()
    // Must NOT point the shipped app at the dev source-tree path it cannot see.
    expect(screen.queryByText(/prompts\/design-systems\//)).not.toBeInTheDocument()
  })

  it('still surfaces the error box when the systems list itself fails to load', async () => {
    mockList.mockRejectedValue(new Error('ipc unavailable'))
    mockDefault.mockResolvedValue(null)

    render(<DesignSystemSection />)

    await waitFor(() =>
      expect(screen.getByText(/Couldn.t load design systems/i)).toBeInTheDocument(),
    )
  })

  it('reads the per-project override when projectDir is provided', async () => {
    mockList.mockResolvedValue([sys('editorial', 'Editorial')])
    mockProject.mockResolvedValue('editorial')

    render(<DesignSystemSection projectDir="/vault/Projects/foo" />)

    await waitFor(() => expect(screen.getByText('Editorial')).toBeInTheDocument())
    expect(mockProject).toHaveBeenCalledWith('/vault/Projects/foo')
    expect(mockDefault).not.toHaveBeenCalled()
  })

  // ── D.4 review-gated authoring seam ──────────────────────────────────────
  describe('Pending review section (D.4)', () => {
    it('renders a staged candidate with its provenance + self-check', async () => {
      mockList.mockResolvedValue([])
      mockDefault.mockResolvedValue(null)
      mockPending.mockResolvedValue([pendingSys('modern-minimal', 'Modern Minimal')])

      render(<DesignSystemSection />)

      await waitFor(() =>
        expect(screen.getByText('Modern Minimal')).toBeInTheDocument(),
      )
      expect(screen.getByText('Pending review')).toBeInTheDocument()
      // Provenance + self-check are surfaced (AI-with-you).
      expect(screen.getByText(/from shadcn:tweakcn\.com/i)).toBeInTheDocument()
      expect(screen.getByText(/self-check/i)).toBeInTheDocument()
    })

    it('Accept promotes the candidate (acceptDesignSystem slug, false)', async () => {
      const user = userEvent.setup()
      mockList.mockResolvedValue([])
      mockDefault.mockResolvedValue(null)
      mockPending
        .mockResolvedValueOnce([pendingSys('modern-minimal', 'Modern Minimal')])
        .mockResolvedValue([])
      mockAccept.mockResolvedValue(undefined)

      render(<DesignSystemSection />)
      await waitFor(() =>
        expect(screen.getByText('Modern Minimal')).toBeInTheDocument(),
      )

      await user.click(screen.getByRole('button', { name: 'Accept' }))
      await waitFor(() =>
        expect(mockAccept).toHaveBeenCalledWith('modern-minimal', false),
      )
    })

    it('an "already exists" conflict surfaces + offers Replace (force=true)', async () => {
      const user = userEvent.setup()
      mockList.mockResolvedValue([])
      mockDefault.mockResolvedValue(null)
      mockPending.mockResolvedValue([pendingSys('modern-minimal', 'Modern Minimal')])
      mockAccept
        .mockRejectedValueOnce(
          new Error(
            'A design system "modern-minimal" already exists. Accept with force to replace it.',
          ),
        )
        .mockResolvedValueOnce(undefined)

      render(<DesignSystemSection />)
      await waitFor(() =>
        expect(screen.getByText('Modern Minimal')).toBeInTheDocument(),
      )

      await user.click(screen.getByRole('button', { name: 'Accept' }))
      await waitFor(() =>
        expect(screen.getByText(/already exists/i)).toBeInTheDocument(),
      )
      await user.click(await screen.findByRole('button', { name: 'Replace' }))
      await waitFor(() =>
        expect(mockAccept).toHaveBeenLastCalledWith('modern-minimal', true),
      )
    })

    it('Reject discards the candidate (rejectDesignSystem slug)', async () => {
      const user = userEvent.setup()
      mockList.mockResolvedValue([])
      mockDefault.mockResolvedValue(null)
      mockPending
        .mockResolvedValueOnce([pendingSys('modern-minimal', 'Modern Minimal')])
        .mockResolvedValue([])
      mockReject.mockResolvedValue(undefined)

      render(<DesignSystemSection />)
      await waitFor(() =>
        expect(screen.getByText('Modern Minimal')).toBeInTheDocument(),
      )

      await user.click(screen.getByRole('button', { name: 'Reject' }))
      await waitFor(() =>
        expect(mockReject).toHaveBeenCalledWith('modern-minimal'),
      )
    })

    it('is vault-scoped — not shown in the per-project override view', async () => {
      mockList.mockResolvedValue([sys('editorial', 'Editorial')])
      mockProject.mockResolvedValue(null)
      mockPending.mockResolvedValue([pendingSys('modern-minimal', 'Modern Minimal')])

      render(<DesignSystemSection projectDir="/vault/Projects/foo" />)
      await waitFor(() =>
        expect(screen.getByText('Editorial')).toBeInTheDocument(),
      )
      expect(screen.queryByText('Pending review')).not.toBeInTheDocument()
      expect(mockPending).not.toHaveBeenCalled()
    })
  })
})
