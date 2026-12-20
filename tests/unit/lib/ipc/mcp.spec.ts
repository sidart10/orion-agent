/**
 * MCP OAuth IPC Wrapper Tests (IMPL-006)
 *
 * Verifies:
 *   - startOAuthFlow / disconnectOAuth / listOAuthStatus / getOAuthStatusForServer
 *     each call invoke() with the correct command name + camelCase params
 *   - subscribeOAuthEvents wires the three Tauri event channels and forwards
 *     payloads to the discriminated callback
 *   - revoke defaults to true on disconnect (D7 RFC 7009)
 *   - The unsubscribe function returned from subscribeOAuthEvents detaches
 *     all listeners
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

// ─── Mock Setup ──────────────────────────────────────────────────────────

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(),
}))

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import {
  startOAuthFlow,
  disconnectOAuth,
  listOAuthStatus,
  getOAuthStatusForServer,
  subscribeOAuthEvents,
  type OAuthStatus,
} from '@/lib/ipc/mcp'

// ─── Tests ───────────────────────────────────────────────────────────────

describe('MCP OAuth IPC wrappers (IMPL-006)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('startOAuthFlow', () => {
    it('calls invoke with start_oauth_flow and camelCase serverName', async () => {
      await startOAuthFlow('linear')
      expect(invoke).toHaveBeenCalledWith('start_oauth_flow', { serverName: 'linear' })
    })

    it('propagates rejection from invoke', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('flow already in flight'))
      await expect(startOAuthFlow('linear')).rejects.toThrow('flow already in flight')
    })
  })

  describe('disconnectOAuth', () => {
    it('defaults revoke=true (D7 RFC 7009)', async () => {
      await disconnectOAuth('linear')
      expect(invoke).toHaveBeenCalledWith('disconnect_mcp_oauth', {
        serverName: 'linear',
        revoke: true,
      })
    })

    it('passes revoke=false explicitly when caller opts out', async () => {
      await disconnectOAuth('linear', false)
      expect(invoke).toHaveBeenCalledWith('disconnect_mcp_oauth', {
        serverName: 'linear',
        revoke: false,
      })
    })
  })

  describe('listOAuthStatus', () => {
    it('calls invoke with list_oauth_status and returns the array', async () => {
      const mockStatuses: OAuthStatus[] = [
        { server: 'github', status: 'connected', lastError: null, expiresAt: null },
        { server: 'linear', status: 'needs_auth', lastError: null, expiresAt: null },
      ]
      vi.mocked(invoke).mockResolvedValueOnce(mockStatuses)
      const result = await listOAuthStatus()
      expect(invoke).toHaveBeenCalledWith('list_oauth_status')
      expect(result).toEqual(mockStatuses)
    })

    it('returns an empty array when no servers require OAuth', async () => {
      vi.mocked(invoke).mockResolvedValueOnce([])
      const result = await listOAuthStatus()
      expect(result).toEqual([])
    })
  })

  describe('getOAuthStatusForServer', () => {
    it('calls invoke with get_oauth_status_for_server and serverName', async () => {
      const mock: OAuthStatus = {
        server: 'linear',
        status: 'connected',
        lastError: null,
        expiresAt: '2026-05-01T12:00:00.000Z',
      }
      vi.mocked(invoke).mockResolvedValueOnce(mock)
      const result = await getOAuthStatusForServer('linear')
      expect(invoke).toHaveBeenCalledWith('get_oauth_status_for_server', {
        serverName: 'linear',
      })
      expect(result).toEqual(mock)
    })

    it('returns null when the server is not configured for OAuth', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(null)
      const result = await getOAuthStatusForServer('not-oauth')
      expect(result).toBeNull()
    })
  })

  describe('subscribeOAuthEvents', () => {
    it('wires all three event channels with correct Tauri event names', async () => {
      const unlisten = vi.fn()
      vi.mocked(listen).mockImplementation(async () => unlisten)

      const handlers = {
        onRedirect: vi.fn(),
        onSuccess: vi.fn(),
        onError: vi.fn(),
      }
      await subscribeOAuthEvents(handlers)

      const calledChannels = vi.mocked(listen).mock.calls.map((c) => c[0])
      expect(calledChannels).toContain('orion://mcpOAuth/redirect')
      expect(calledChannels).toContain('orion://mcpOAuth/success')
      expect(calledChannels).toContain('orion://mcpOAuth/error')
      expect(vi.mocked(listen)).toHaveBeenCalledTimes(3)
    })

    it('forwards each event payload to the matching handler (P0-13 server-scoped)', async () => {
      // Capture the listener callbacks per channel so we can fire synthetic
      // events of each kind and assert routing.
      const listeners: Record<string, (e: { payload: unknown }) => void> = {}
      vi.mocked(listen).mockImplementation(async (channel, cb) => {
        listeners[channel as string] = cb as (e: { payload: unknown }) => void
        return () => {}
      })

      const onRedirect = vi.fn()
      const onSuccess = vi.fn()
      const onError = vi.fn()
      await subscribeOAuthEvents({ onRedirect, onSuccess, onError })

      // Fire synthetic events of each kind.
      listeners['orion://mcpOAuth/redirect']({
        payload: { server: 'linear' },
      })
      listeners['orion://mcpOAuth/success']({ payload: { server: 'linear' } })
      listeners['orion://mcpOAuth/error']({
        payload: { server: 'linear', code: 'callback_wait_failed', message: 'timeout' },
      })

      expect(onRedirect).toHaveBeenCalledWith({ server: 'linear' })
      expect(onRedirect.mock.calls[0]?.[0]).not.toHaveProperty('authUrl')
      expect(onSuccess).toHaveBeenCalledWith({ server: 'linear' })
      expect(onError).toHaveBeenCalledWith({
        server: 'linear',
        code: 'callback_wait_failed',
        message: 'timeout',
      })
    })

    it('only registers handlers that were provided (no-op when omitted)', async () => {
      vi.mocked(listen).mockResolvedValue(() => {})
      // Only onSuccess provided; redirect+error must not register.
      await subscribeOAuthEvents({ onSuccess: vi.fn() })
      expect(vi.mocked(listen)).toHaveBeenCalledTimes(1)
      expect(vi.mocked(listen).mock.calls[0][0]).toBe('orion://mcpOAuth/success')
    })

    it('returns an unsubscribe function that detaches all listeners', async () => {
      const unlistenA = vi.fn()
      const unlistenB = vi.fn()
      const unlistenC = vi.fn()
      const queue = [unlistenA, unlistenB, unlistenC]
      vi.mocked(listen).mockImplementation(async () => queue.shift()!)

      const unsubscribe = await subscribeOAuthEvents({
        onRedirect: vi.fn(),
        onSuccess: vi.fn(),
        onError: vi.fn(),
      })
      unsubscribe()

      expect(unlistenA).toHaveBeenCalledTimes(1)
      expect(unlistenB).toHaveBeenCalledTimes(1)
      expect(unlistenC).toHaveBeenCalledTimes(1)
    })

    it('swallows errors thrown by individual unlisten callbacks', async () => {
      const throwing = vi.fn(() => {
        throw new Error('detach failed')
      })
      const ok = vi.fn()
      const queue = [throwing, ok]
      vi.mocked(listen).mockImplementation(async () => queue.shift()!)

      const unsubscribe = await subscribeOAuthEvents({
        onRedirect: vi.fn(),
        onSuccess: vi.fn(),
      })
      // Must not throw — an unlisten failure on one channel should not block
      // cleanup of the others.
      expect(() => unsubscribe()).not.toThrow()
      expect(throwing).toHaveBeenCalled()
      expect(ok).toHaveBeenCalled()
    })

    it('error payload accepts null server (system-level OAuth errors)', async () => {
      const listeners: Record<string, (e: { payload: unknown }) => void> = {}
      vi.mocked(listen).mockImplementation(async (channel, cb) => {
        listeners[channel as string] = cb as (e: { payload: unknown }) => void
        return () => {}
      })

      const onError = vi.fn()
      await subscribeOAuthEvents({ onError })
      listeners['orion://mcpOAuth/error']({
        payload: { server: null, code: 'reset_failed', message: 'singleton not initialized' },
      })

      expect(onError).toHaveBeenCalledWith({
        server: null,
        code: 'reset_failed',
        message: 'singleton not initialized',
      })
    })
  })
})
