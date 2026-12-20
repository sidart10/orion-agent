import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KillSwitchOverlay } from '@/components/modals/KillSwitchOverlay'
import {
  INITIAL_UPDATE_STATE,
  type UpdateController,
} from '@/components/providers/UpdateProvider'
import { UpdateRequiredOverlay } from '@/components/modals/UpdateRequiredOverlay'

const mockCheck = vi.fn()
const mockInstall = vi.fn()
const mockRetry = vi.fn()
let mockUpdateController: UpdateController

vi.mock('@/components/providers/UpdateProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/providers/UpdateProvider')>()
  return {
    ...actual,
    useUpdateController: () => mockUpdateController,
  }
})

beforeEach(() => {
  vi.clearAllMocks()
  mockUpdateController = {
    state: INITIAL_UPDATE_STATE,
    check: mockCheck,
    install: mockInstall,
    retry: mockRetry,
    clearError: vi.fn(),
  } as unknown as UpdateController
})

describe('release blocker overlays', () => {
  it('renders the kill-switch blocker on the standard modal layer', () => {
    const { container } = render(<KillSwitchOverlay />)
    const root = container.firstElementChild

    expect(screen.getByText('Orion is temporarily unavailable')).toBeInTheDocument()
    expect(root).toHaveClass('fixed', 'inset-0', 'z-50', 'bg-orion-bg')
    expect(container.innerHTML).not.toContain('z-[9999]')
  })

  it('renders the forced-update blocker on the standard modal layer', () => {
    const { container } = render(
      <UpdateRequiredOverlay currentVersion="1.0.0" minVersion="2.0.0" />
    )
    const root = container.firstElementChild

    expect(screen.getByText('Update required')).toBeInTheDocument()
    expect(screen.getByText('1.0.0 → 2.0.0')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /check for update/i })).toHaveClass('bg-orion-gold')
    expect(root).toHaveClass('fixed', 'inset-0', 'z-50', 'bg-orion-bg')
    expect(container.innerHTML).not.toContain('z-[9999]')
    expect(mockCheck).toHaveBeenCalledWith({ source: 'forced' })
  })

  it('uses the shared updater install action from the forced overlay', async () => {
    const user = userEvent.setup()
    mockUpdateController.state = {
      ...INITIAL_UPDATE_STATE,
      status: 'available',
      hasKnownUpdate: true,
      updateVersion: '2.0.0',
    }
    render(<UpdateRequiredOverlay currentVersion="1.0.0" minVersion="2.0.0" />)

    await user.click(screen.getByTestId('forced-update-primary'))

    expect(mockInstall).toHaveBeenCalledOnce()
  })

  it('shows retry and no manual download when forced update fails', async () => {
    const user = userEvent.setup()
    mockUpdateController.state = {
      ...INITIAL_UPDATE_STATE,
      status: 'error',
      hasKnownUpdate: true,
      errorSource: 'install',
      errorKind: 'install',
      error: 'Update failed',
    }

    render(<UpdateRequiredOverlay currentVersion="1.0.0" minVersion="2.0.0" />)
    await user.click(screen.getByTestId('forced-update-primary'))

    expect(screen.getByRole('alert')).toHaveTextContent('Update failed')
    expect(mockRetry).toHaveBeenCalledOnce()
    expect(screen.queryByTestId('forced-update-manual-download')).not.toBeInTheDocument()
  })
})
