/**
 * Tests for the Studio Tools AddMcpDialog (P4.4 — G17 fence).
 *
 * Mirrors tests/unit/components/settings/AddMcpServerDialog.spec.tsx for the
 * Studio-native two-mode dialog. Locks the ENTRY SHAPES the dialog writes to
 * the vault .mcp.json via addMcpServerEntry:
 *
 *   Remote (http): { url, type: 'http', auth: 'oauth' }   — the canonical
 *     OAuth-eligible remote shape (strict D1 eligibility needs the marker).
 *   Local (stdio): { command, args?, env? }
 *   Header construction: OAuth client id/secret → x-oauth-client-id /
 *     x-oauth-client-secret headers on the remote entry.
 *
 * P5.3 (G10): SSE-behavior assertions are now PRESENT — an sse entry has NO
 * `auth` key (the sidecar's SSE transport can never consume OAuth tokens, so
 * the dialog no longer authors the misleading marker); http keeps the
 * unconditional `auth: 'oauth'` stamp.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// ============================================================================
// Mocks
// ============================================================================

const mockListMcpServers = vi.fn()
const mockAddMcpServerEntry = vi.fn()
const mockConnectorCredentialsSet = vi.fn()
const mockCheckBinaryOnPath = vi.fn()

vi.mock('@/lib/ipc/mcp', () => ({
  listMcpServers: (...args: unknown[]) => mockListMcpServers(...args),
  addMcpServerEntry: (...args: unknown[]) => mockAddMcpServerEntry(...args),
}))

// G1 (Phase 3b): API-key / PAT secrets route through the keychain, not plaintext.
vi.mock('@/lib/ipc/credentials', () => ({
  connectorCredentialsSet: (...args: unknown[]) => mockConnectorCredentialsSet(...args),
}))

// Phase 3a-2: the local-mode stdio command PATH pre-check.
vi.mock('@/lib/ipc/cli-tools', () => ({
  checkBinaryOnPath: (...args: unknown[]) => mockCheckBinaryOnPath(...args),
}))

// Import component after mocks
import { AddMcpDialog } from '@/components/studio/AddMcpDialog'

// ============================================================================
// Test Suite
// ============================================================================

describe('AddMcpDialog (Studio)', () => {
  const mockOnOpenChange = vi.fn()
  const mockOnAdded = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mockListMcpServers.mockResolvedValue([])
    mockAddMcpServerEntry.mockResolvedValue(undefined)
    mockConnectorCredentialsSet.mockResolvedValue(undefined)
    mockCheckBinaryOnPath.mockResolvedValue(true) // default: command is on PATH
  })

  function renderDialog(open = true) {
    return render(
      <AddMcpDialog
        open={open}
        onOpenChange={mockOnOpenChange}
        onAdded={mockOnAdded}
      />,
    )
  }

  /** Switch the dialog from the default 'local' mode to 'remote'. */
  async function switchToRemote(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: /^remote$/i }))
  }

  // --------------------------------------------------------------------------
  // Rendering
  // --------------------------------------------------------------------------

  describe('Rendering', () => {
    it('should render the dialog title and description', () => {
      renderDialog()
      expect(screen.getByText('Add MCP server')).toBeInTheDocument()
      expect(
        screen.getByText(/Connect an MCP server to extend Orion/),
      ).toBeInTheDocument()
    })

    it('should default to local mode with command field visible', () => {
      renderDialog()
      expect(screen.getByLabelText('Name')).toBeInTheDocument()
      expect(screen.getByLabelText('Command')).toBeInTheDocument()
      expect(screen.queryByLabelText('Server URL')).not.toBeInTheDocument()
    })

    it('should show URL + transport controls in remote mode', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)
      expect(screen.getByLabelText('Server URL')).toBeInTheDocument()
      expect(screen.getByTestId('mcp-transport-http')).toBeInTheDocument()
      expect(screen.getByTestId('mcp-transport-sse')).toBeInTheDocument()
    })

    it('should render Cancel and Add server buttons', () => {
      renderDialog()
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Add server' })).toBeInTheDocument()
    })

    it('should not render when open is false', () => {
      renderDialog(false)
      expect(screen.queryByText('Add MCP server')).not.toBeInTheDocument()
    })
  })

  // --------------------------------------------------------------------------
  // Validation
  // --------------------------------------------------------------------------

  describe('Validation', () => {
    it('should disable Add server when name and command are empty (local mode)', () => {
      renderDialog()
      expect(screen.getByRole('button', { name: 'Add server' })).toBeDisabled()
    })

    it('should enable Add server when name + command are filled (local mode)', async () => {
      const user = userEvent.setup()
      renderDialog()
      await user.type(screen.getByLabelText('Name'), 'everything')
      await user.type(screen.getByLabelText('Command'), 'npx')
      expect(screen.getByRole('button', { name: 'Add server' })).not.toBeDisabled()
    })

    it('should disable Add server in remote mode until URL starts with http(s)', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)
      await user.type(screen.getByLabelText('Name'), 'remote-server')
      await user.type(screen.getByLabelText('Server URL'), 'ftp://example.com')
      expect(screen.getByText(/valid http\(s\) URL/)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Add server' })).toBeDisabled()
    })
  })

  // --------------------------------------------------------------------------
  // Submit — entry shapes (the P4.4 fence)
  // --------------------------------------------------------------------------

  describe('Submit', () => {
    it('remote http submit writes the canonical OAuth-eligible shape {url, type:"http", auth:"oauth"}', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)

      await user.type(screen.getByLabelText('Name'), 'linear')
      await user.type(screen.getByLabelText('Server URL'), 'https://mcp.linear.app/mcp')
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })

      expect(mockAddMcpServerEntry).toHaveBeenCalledWith(
        'linear',
        { url: 'https://mcp.linear.app/mcp', type: 'http', auth: 'oauth' },
      )
    })

    it('P1a: remote sse submit writes {url, type:"sse", auth:"oauth"} (SSE now carries the authProvider)', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)

      await user.type(screen.getByLabelText('Name'), 'legacy-sse')
      await user.type(screen.getByLabelText('Server URL'), 'https://mcp.example.com/sse')
      await user.click(screen.getByTestId('mcp-transport-sse'))
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })

      // P1a: sse now stamps the oauth marker like http — the SSE transport
      // carries the authProvider (external-mcp-manager + OAuthSingleton factory),
      // so an sse+oauth server (e.g. make) authenticates on both engines.
      expect(mockAddMcpServerEntry).toHaveBeenCalledWith(
        'legacy-sse',
        { url: 'https://mcp.example.com/sse', type: 'sse', auth: 'oauth' },
      )
    })

    it('P5.3 (G10): switching sse → back to http restores the auth:"oauth" stamp', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)

      await user.type(screen.getByLabelText('Name'), 'flip-flop')
      await user.type(screen.getByLabelText('Server URL'), 'https://mcp.example.com/mcp')
      await user.click(screen.getByTestId('mcp-transport-sse'))
      await user.click(screen.getByTestId('mcp-transport-http'))
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })

      expect(mockAddMcpServerEntry).toHaveBeenCalledWith(
        'flip-flop',
        { url: 'https://mcp.example.com/mcp', type: 'http', auth: 'oauth' },
      )
    })

    it('remote http submit with OAuth credentials constructs the x-oauth-* headers', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)

      await user.type(screen.getByLabelText('Name'), 'oauth-server')
      await user.type(screen.getByLabelText('Server URL'), 'https://oauth.example.com/mcp')

      // OAuth is the default method; the pre-registered client fields live
      // behind the "advanced" disclosure.
      await user.click(
        screen.getByRole('button', { name: /pre-registered client/i }),
      )
      await user.type(screen.getByLabelText('OAuth client ID'), 'client-abc')
      await user.type(screen.getByLabelText('OAuth client secret'), 'secret-xyz')

      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })

      expect(mockAddMcpServerEntry).toHaveBeenCalledWith(
        'oauth-server',
        {
          url: 'https://oauth.example.com/mcp',
          type: 'http',
          auth: 'oauth',
          oauthClient: {
            clientId: 'client-abc',
            secretRef: 'keychain:mcp-oauth-client:oauth-server',
            redirect: 'loopback',
          },
        },
      )
      expect(mockConnectorCredentialsSet).toHaveBeenCalledWith(
        'mcp-oauth-client-oauth-server',
        'secret-xyz',
      )
    })

    it('G1: PAT submit stores the token in the keychain and writes a ${VAR} ref (no plaintext), NO auth:oauth', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)

      await user.type(screen.getByLabelText('Name'), 'github')
      await user.type(
        screen.getByLabelText('Server URL'),
        'https://api.githubcopilot.com/mcp/',
      )

      // Select the PAT auth method, then enter the token.
      await user.click(screen.getByTestId('mcp-auth-pat'))
      await user.type(screen.getByLabelText('Token'), 'ghp_abc123')

      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })

      // The entry carries only a ${VAR} reference — never the raw token — and
      // crucially NO `auth: 'oauth'` marker (else the sidecar drives DCR).
      expect(mockAddMcpServerEntry).toHaveBeenCalledWith('github', {
        url: 'https://api.githubcopilot.com/mcp/',
        type: 'http',
        headers: { Authorization: 'Bearer ${ORION_CONNECTOR_MCP_GITHUB}' },
      })
      // The raw token goes to the OS keychain under the derived connector slug.
      expect(mockConnectorCredentialsSet).toHaveBeenCalledWith('mcp-github', 'ghp_abc123')
    })

    it('G1: API-key submit writes a custom header with a ${VAR} ref and stores the key in the keychain', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)

      await user.type(screen.getByLabelText('Name'), 'Exa AI')
      await user.type(screen.getByLabelText('Server URL'), 'https://mcp.exa.ai/mcp')

      await user.click(screen.getByTestId('mcp-auth-apikey'))
      // Custom header name (the gap the PAT-only path couldn't cover).
      await user.clear(screen.getByLabelText('Header name'))
      await user.type(screen.getByLabelText('Header name'), 'x-api-key')
      await user.type(screen.getByLabelText('API key'), 'exa_secret_key')

      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })

      // Name "Exa AI" → MCP slug "mcp-exa-ai" → var ORION_CONNECTOR_MCP_EXA_AI. Header is the
      // custom name, no Bearer prefix (checkbox unchecked), no auth:oauth.
      expect(mockAddMcpServerEntry).toHaveBeenCalledWith('Exa AI', {
        url: 'https://mcp.exa.ai/mcp',
        type: 'http',
        headers: { 'x-api-key': '${ORION_CONNECTOR_MCP_EXA_AI}' },
      })
      expect(mockConnectorCredentialsSet).toHaveBeenCalledWith('mcp-exa-ai', 'exa_secret_key')
    })

    it('Increment B: a prefill seeds remote + apikey mode so the user only pastes the key', async () => {
      const user = userEvent.setup()
      render(
        <AddMcpDialog
          open
          onOpenChange={mockOnOpenChange}
          onAdded={mockOnAdded}
          prefill={{ name: 'exa', url: 'https://mcp.exa.ai/mcp', apiKeyHeader: 'x-api-key' }}
        />,
      )

      // Seeded into remote + apikey mode without any clicks: URL + header pre-filled.
      await waitFor(() =>
        expect(screen.getByLabelText('Server URL')).toHaveValue('https://mcp.exa.ai/mcp'),
      )
      expect(screen.getByLabelText('Header name')).toHaveValue('x-api-key')

      // The user only pastes the key, then Adds.
      await user.type(screen.getByLabelText('API key'), 'exa_secret_key')
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1))
      // name "exa" → server key "exa", slug "mcp-exa" → ${ORION_CONNECTOR_MCP_EXA}.
      expect(mockAddMcpServerEntry).toHaveBeenCalledWith('exa', {
        url: 'https://mcp.exa.ai/mcp',
        type: 'http',
        headers: { 'x-api-key': '${ORION_CONNECTOR_MCP_EXA}' },
      })
      expect(mockConnectorCredentialsSet).toHaveBeenCalledWith('mcp-exa', 'exa_secret_key')
    })

    it('Increment C: a stdio prefill seeds local mode + a keychain key field (env-var stdio key)', async () => {
      const user = userEvent.setup()
      render(
        <AddMcpDialog
          open
          onOpenChange={mockOnOpenChange}
          onAdded={mockOnAdded}
          prefill={{
            name: 'posteverywhere',
            command: 'npx',
            args: ['-y', '@posteverywhere/mcp'],
            apiKeyEnvVar: 'POSTEVERYWHERE_API_KEY',
          }}
        />,
      )

      // Seeded into local mode: Command pre-filled, the keychain "API key" field
      // shown in place of the raw Environment textarea.
      await waitFor(() => expect(screen.getByLabelText('Command')).toHaveValue('npx'))
      expect(screen.getByLabelText('API key')).toBeInTheDocument()
      expect(screen.queryByLabelText(/Environment/)).not.toBeInTheDocument()

      await user.type(screen.getByLabelText('API key'), 'pe_live_secret')
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1))
      // The key goes to the keychain; the entry's env block carries only the ref.
      expect(mockAddMcpServerEntry).toHaveBeenCalledWith('posteverywhere', {
        command: 'npx',
        args: ['-y', '@posteverywhere/mcp'],
        env: { POSTEVERYWHERE_API_KEY: '${ORION_CONNECTOR_MCP_POSTEVERYWHERE}' },
      })
      expect(mockConnectorCredentialsSet).toHaveBeenCalledWith(
        'mcp-posteverywhere',
        'pe_live_secret',
      )
    })

    it('OAuth submit (default method) does NOT touch the keychain', async () => {
      const user = userEvent.setup()
      renderDialog()
      await switchToRemote(user)

      await user.type(screen.getByLabelText('Name'), 'linear')
      await user.type(screen.getByLabelText('Server URL'), 'https://mcp.linear.app/mcp')
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })
      expect(mockConnectorCredentialsSet).not.toHaveBeenCalled()
    })

    it('local submit writes the stdio shape {command, args, env} (no url/type/auth keys)', async () => {
      const user = userEvent.setup()
      renderDialog()

      await user.type(screen.getByLabelText('Name'), 'everything')
      await user.type(screen.getByLabelText('Command'), 'npx')
      await user.type(
        screen.getByLabelText(/Arguments/),
        '-y\n@modelcontextprotocol/server-everything',
      )
      await user.type(screen.getByLabelText(/Environment/), 'API_KEY=sk-test')

      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })

      expect(mockAddMcpServerEntry).toHaveBeenCalledWith('everything', {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-everything'],
        env: { API_KEY: 'sk-test' },
      })
    })

    it('local submit omits args/env keys entirely when left blank', async () => {
      const user = userEvent.setup()
      renderDialog()

      await user.type(screen.getByLabelText('Name'), 'bare')
      await user.type(screen.getByLabelText('Command'), 'my-server')
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockAddMcpServerEntry).toHaveBeenCalledTimes(1)
      })

      expect(mockAddMcpServerEntry).toHaveBeenCalledWith('bare', {
        command: 'my-server',
      })
    })

    it('should call onAdded and close dialog after successful submit', async () => {
      const user = userEvent.setup()
      renderDialog()

      await user.type(screen.getByLabelText('Name'), 'everything')
      await user.type(screen.getByLabelText('Command'), 'npx')
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(mockOnAdded).toHaveBeenCalledTimes(1)
        expect(mockOnOpenChange).toHaveBeenCalledWith(false)
      })
    })

    it('should show error message when addMcpServerEntry fails and keep the dialog open', async () => {
      const user = userEvent.setup()
      mockAddMcpServerEntry.mockRejectedValue(new Error('Write failed'))

      renderDialog()

      await user.type(screen.getByLabelText('Name'), 'everything')
      await user.type(screen.getByLabelText('Command'), 'npx')
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(screen.getByText('Write failed')).toBeInTheDocument()
      })

      expect(mockOnOpenChange).not.toHaveBeenCalledWith(false)
    })

    it('should surface the reserved-name rejection from add_mcp_server_entry (P3.2)', async () => {
      const user = userEvent.setup()
      mockAddMcpServerEntry.mockRejectedValue(
        new Error(
          "'docs' is a reserved MCP server name (Orion built-in or auto-trusted). Choose a different name.",
        ),
      )

      renderDialog()

      await user.type(screen.getByLabelText('Name'), 'docs')
      await user.type(screen.getByLabelText('Command'), 'npx')
      await user.click(screen.getByRole('button', { name: 'Add server' }))

      await waitFor(() => {
        expect(screen.getByText(/reserved MCP server name/i)).toBeInTheDocument()
      })

      expect(mockOnOpenChange).not.toHaveBeenCalledWith(false)
    })
  })

  // --------------------------------------------------------------------------
  // Duplicate-name warning
  // --------------------------------------------------------------------------

  describe('Duplicate warning', () => {
    it('warns when the typed name matches an existing server', async () => {
      mockListMcpServers.mockResolvedValue([{ name: 'linear' }])
      const user = userEvent.setup()
      renderDialog()

      await user.type(screen.getByLabelText('Name'), 'linear')

      await waitFor(() => {
        expect(
          screen.getByText(/already exists — adding will overwrite it/),
        ).toBeInTheDocument()
      })
    })
  })

  // --------------------------------------------------------------------------
  // Cancel
  // --------------------------------------------------------------------------

  describe('Cancel', () => {
    it('should call onOpenChange(false) when Cancel is clicked', async () => {
      const user = userEvent.setup()
      renderDialog()
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(mockOnOpenChange).toHaveBeenCalledWith(false)
    })
  })

  // --------------------------------------------------------------------------
  // Phase 3a-2 — stdio templates + PATH pre-check (local mode)
  // --------------------------------------------------------------------------
  describe('Local stdio templates + PATH pre-check', () => {
    it('renders the verified stdio templates plus the generic npx/uvx starters', () => {
      renderDialog() // defaults to local mode
      // a verified one-click server (Phase 3a-1) derived from the catalog…
      expect(
        screen.getByTestId('mcp-template-Playwright (Microsoft)'),
      ).toBeInTheDocument()
      // …and the two generic starters.
      expect(screen.getByTestId('mcp-template-npx package')).toBeInTheDocument()
      expect(screen.getByTestId('mcp-template-uvx package')).toBeInTheDocument()
    })

    it('fills Command + Arguments when a verified template is picked', async () => {
      const user = userEvent.setup()
      renderDialog()
      await user.click(screen.getByTestId('mcp-template-Playwright (Microsoft)'))
      expect((screen.getByLabelText('Command') as HTMLInputElement).value).toBe('npx')
      expect(
        (screen.getByLabelText(/Arguments/) as HTMLTextAreaElement).value,
      ).toBe('@playwright/mcp@latest')
    })

    it('warns (non-blocking) when the command is not on PATH', async () => {
      mockCheckBinaryOnPath.mockResolvedValue(false)
      const user = userEvent.setup()
      renderDialog()
      // A valid name + command is enough to submit; the PATH warning must NOT
      // gate Add (the user still owns the choice).
      await user.type(screen.getByLabelText('Name'), 'my-local')
      await user.type(screen.getByLabelText('Command'), 'uvx')
      await waitFor(() =>
        expect(mockCheckBinaryOnPath).toHaveBeenCalledWith('uvx'),
      )
      await waitFor(() =>
        expect(screen.getByText(/isn.t on your PATH/i)).toBeInTheDocument(),
      )
      // Non-blocking: Add stays enabled despite the missing-PATH warning.
      expect(screen.getByRole('button', { name: 'Add server' })).toBeEnabled()
    })

    it('confirms when the command is on PATH', async () => {
      mockCheckBinaryOnPath.mockResolvedValue(true)
      const user = userEvent.setup()
      renderDialog()
      await user.type(screen.getByLabelText('Command'), 'npx')
      await waitFor(() =>
        expect(screen.getByText(/found on your PATH/i)).toBeInTheDocument(),
      )
    })

    it('skips the PATH check for an explicit path (slashes) — no hint', async () => {
      const user = userEvent.setup()
      renderDialog()
      await user.type(screen.getByLabelText('Command'), '/usr/local/bin/server')
      // A path-like command is left unverified — the IPC is never called.
      await new Promise((r) => setTimeout(r, 500))
      expect(mockCheckBinaryOnPath).not.toHaveBeenCalled()
    })
  })
})
