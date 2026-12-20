/**
 * GithubInstallInput Component Tests
 *
 * Tests the GitHub direct install input that accepts owner/repo,
 * full GitHub URLs, or owner/repo@branch formats.
 *
 * FIX-1 (AI-WITH-YOU): "Add plugin" no longer installs inline. It opens the
 * shared InstallDialogFlow in its UNVERIFIED/github state (provenance banner +
 * opt-in + capability disclosure). The dialog — not this input — owns the
 * `installPluginGithub(..., allowUnverifiedSource=true)` call AFTER the user's
 * explicit opt-in. So these component tests assert the DIALOG OPENS with the
 * parsed github source, not a direct IPC call.
 *
 * Tests cover:
 * - URL parsing logic (unit tests for parseGithubInput)
 * - Component rendering
 * - User interaction flow (type, submit opens dialog, Enter opens dialog)
 *
 * @see src/components/marketplace/GithubInstallInput.tsx
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// =============================================================================
// Mock Setup
// =============================================================================

// Stub the shared install dialog so we can assert the input ROUTES to it (with
// the parsed github source) instead of installing directly. The stub renders a
// marker with the props the input passed, and a close button to exercise reset.
const mockDialogProps = vi.fn()
vi.mock('@/components/marketplace/install-dialog', () => ({
  InstallDialogFlow: (props: Record<string, unknown>) => {
    mockDialogProps(props)
    const src = props.githubSource as { repo?: string; ref?: string } | undefined
    const item = props.item as { id?: string; name?: string } | undefined
    return (
      <div data-testid="install-dialog-flow">
        <span data-testid="dialog-open">{String(props.open)}</span>
        <span data-testid="dialog-repo">{src?.repo ?? ''}</span>
        <span data-testid="dialog-ref">{src?.ref ?? ''}</span>
        <span data-testid="dialog-item-id">{item?.id ?? ''}</span>
        <button onClick={() => (props.onClose as () => void)()}>close-dialog</button>
      </div>
    )
  },
}))

vi.mock('@/stores/marketplaceStore', () => ({
  useMarketplaceStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      loadPlugins: vi.fn(),
      setActiveTab: vi.fn(),
    }),
}))

import { GithubInstallInput } from '@/components/marketplace/GithubInstallInput'
import { parseGithubInput } from '@/components/marketplace/GithubInstallInput'

// =============================================================================
// Unit Tests: parseGithubInput
// =============================================================================

describe('parseGithubInput', () => {
  it('parses owner/repo short form', () => {
    const result = parseGithubInput('anthropics/claude-plugin-example')
    expect(result).toEqual({ repo: 'anthropics/claude-plugin-example' })
  })

  it('parses owner/repo@branch short form', () => {
    const result = parseGithubInput('anthropics/claude-plugin-example@main')
    expect(result).toEqual({ repo: 'anthropics/claude-plugin-example', ref: 'main' })
  })

  it('parses owner/repo@tag with version', () => {
    const result = parseGithubInput('anthropics/claude-plugin-example@v1.2.3')
    expect(result).toEqual({ repo: 'anthropics/claude-plugin-example', ref: 'v1.2.3' })
  })

  it('parses full GitHub URL', () => {
    const result = parseGithubInput('https://github.com/anthropics/claude-plugin-example')
    expect(result).toEqual({ repo: 'anthropics/claude-plugin-example' })
  })

  it('parses full GitHub URL with .git suffix', () => {
    const result = parseGithubInput('https://github.com/anthropics/claude-plugin-example.git')
    expect(result).toEqual({ repo: 'anthropics/claude-plugin-example' })
  })

  it('parses full GitHub URL with @branch', () => {
    const result = parseGithubInput('https://github.com/anthropics/claude-plugin-example@dev')
    expect(result).toEqual({ repo: 'anthropics/claude-plugin-example', ref: 'dev' })
  })

  it('trims whitespace', () => {
    const result = parseGithubInput('  anthropics/claude-plugin-example  ')
    expect(result).toEqual({ repo: 'anthropics/claude-plugin-example' })
  })

  it('returns null for empty string', () => {
    expect(parseGithubInput('')).toBeNull()
  })

  it('returns null for whitespace only', () => {
    expect(parseGithubInput('   ')).toBeNull()
  })

  it('returns null for single word (no slash)', () => {
    expect(parseGithubInput('just-a-name')).toBeNull()
  })

  it('returns null for triple path segments', () => {
    expect(parseGithubInput('owner/repo/extra')).toBeNull()
  })

  it('returns null for random URL', () => {
    expect(parseGithubInput('https://gitlab.com/owner/repo')).toBeNull()
  })

  it('handles hyphenated owner and repo names', () => {
    const result = parseGithubInput('my-org/my-awesome-plugin')
    expect(result).toEqual({ repo: 'my-org/my-awesome-plugin' })
  })

  it('handles underscored names', () => {
    const result = parseGithubInput('my_org/my_plugin')
    expect(result).toEqual({ repo: 'my_org/my_plugin' })
  })
})

// =============================================================================
// Component Tests: GithubInstallInput
// =============================================================================

describe('GithubInstallInput', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders the input and add-plugin button', () => {
    render(<GithubInstallInput />)

    expect(screen.getByPlaceholderText(/owner\/repo/i)).toBeInTheDocument()
    // The "Bring your own" GitHub install button — restyled to "Add plugin".
    expect(screen.getByRole('button', { name: /add plugin/i })).toBeInTheDocument()
  })

  it('disables the add-plugin button when input is empty', () => {
    render(<GithubInstallInput />)

    const button = screen.getByRole('button', { name: /add plugin/i })
    expect(button).toBeDisabled()
  })

  it('enables the add-plugin button when valid input is entered', async () => {
    const user = userEvent.setup()
    render(<GithubInstallInput />)

    const input = screen.getByPlaceholderText(/owner\/repo/i)
    await user.type(input, 'anthropics/example')

    const button = screen.getByRole('button', { name: /add plugin/i })
    expect(button).not.toBeDisabled()
  })

  it('does NOT render the install dialog until the user clicks Add plugin', async () => {
    const user = userEvent.setup()
    render(<GithubInstallInput />)

    const input = screen.getByPlaceholderText(/owner\/repo/i)
    await user.type(input, 'anthropics/example')

    // Typing alone never opens the dialog (no auto-install).
    expect(screen.queryByTestId('install-dialog-flow')).not.toBeInTheDocument()
  })

  it('opens the unverified install dialog with the parsed repo on submit (no direct install)', async () => {
    const user = userEvent.setup()
    render(<GithubInstallInput />)

    const input = screen.getByPlaceholderText(/owner\/repo/i)
    await user.type(input, 'anthropics/example')

    const button = screen.getByRole('button', { name: /add plugin/i })
    await user.click(button)

    await waitFor(() => {
      expect(screen.getByTestId('install-dialog-flow')).toBeInTheDocument()
    })
    // The dialog is opened with the parsed github source — it (after the opt-in)
    // owns the installPluginGithub(..., allowUnverifiedSource=true) call.
    expect(screen.getByTestId('dialog-open')).toHaveTextContent('true')
    expect(screen.getByTestId('dialog-repo')).toHaveTextContent('anthropics/example')
    expect(screen.getByTestId('dialog-ref')).toHaveTextContent('')
    // The synthetic item carries the repo as id and NO marketplace coordinates,
    // so the dialog derives verified=false and routes to the github path.
    expect(screen.getByTestId('dialog-item-id')).toHaveTextContent('anthropics/example')
    expect(mockDialogProps).toHaveBeenCalledTimes(1)
    expect(mockDialogProps.mock.calls[0][0].item.marketplace).toBeUndefined()
  })

  it('passes gitRef to the dialog when owner/repo@branch format is used', async () => {
    const user = userEvent.setup()
    render(<GithubInstallInput />)

    const input = screen.getByPlaceholderText(/owner\/repo/i)
    await user.type(input, 'anthropics/example@main')

    const button = screen.getByRole('button', { name: /add plugin/i })
    await user.click(button)

    await waitFor(() => {
      expect(screen.getByTestId('install-dialog-flow')).toBeInTheDocument()
    })
    expect(screen.getByTestId('dialog-repo')).toHaveTextContent('anthropics/example')
    expect(screen.getByTestId('dialog-ref')).toHaveTextContent('main')
  })

  it('opens the install dialog on Enter key press', async () => {
    const user = userEvent.setup()
    render(<GithubInstallInput />)

    const input = screen.getByPlaceholderText(/owner\/repo/i)
    await user.type(input, 'anthropics/example')
    await user.keyboard('{Enter}')

    await waitFor(() => {
      expect(screen.getByTestId('install-dialog-flow')).toBeInTheDocument()
    })
    expect(screen.getByTestId('dialog-repo')).toHaveTextContent('anthropics/example')
  })

  it('clears the input and closes the dialog when the dialog reports close', async () => {
    const user = userEvent.setup()
    render(<GithubInstallInput />)

    const input = screen.getByPlaceholderText(/owner\/repo/i) as HTMLInputElement
    await user.type(input, 'anthropics/example')
    await user.click(screen.getByRole('button', { name: /add plugin/i }))

    await waitFor(() => {
      expect(screen.getByTestId('install-dialog-flow')).toBeInTheDocument()
    })

    // The dialog owns install + loadPlugins; on close the input resets.
    await user.click(screen.getByRole('button', { name: /close-dialog/i }))

    await waitFor(() => {
      expect(screen.queryByTestId('install-dialog-flow')).not.toBeInTheDocument()
    })
    expect(input.value).toBe('')
  })

  it('disables the button for invalid input format (no slash)', async () => {
    const user = userEvent.setup()
    render(<GithubInstallInput />)

    const input = screen.getByPlaceholderText(/owner\/repo/i)
    await user.type(input, 'invalid-no-slash')

    const button = screen.getByRole('button', { name: /add plugin/i })
    // Button enable/disable is driven by parseGithubInput — unparseable input
    // keeps it disabled so a malformed repo can never open the install dialog.
    expect(button).toBeDisabled()
  })

  it('has data-testid for the input container', () => {
    render(<GithubInstallInput />)

    expect(screen.getByTestId('github-install-input')).toBeInTheDocument()
  })
})
