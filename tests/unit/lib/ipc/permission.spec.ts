/**
 * Permission IPC Wrapper Tests
 *
 * TDD Test Plan Reference: Section 2 - Frontend IPC Wrappers
 *
 * These tests verify:
 * - All IPC wrappers call invoke with correct parameters
 * - Error handling propagates correctly
 * - Type safety for parameters
 *
 * RED Phase TDD: These tests will FAIL until implementation exists.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mock Setup
// =============================================================================

// Mock Tauri invoke
const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// =============================================================================
// Tests
// =============================================================================

describe('Permission IPC Wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.resetModules()
  })

  // ===========================================================================
  // 2.1 respondToPermission Tests
  // ===========================================================================

  describe('respondToPermission', () => {
    it('calls invoke with correct parameters for allow', async () => {
      const { respondToPermission } = await import('@/lib/ipc/permission')

      await respondToPermission({
        conversationId: 'conv_123',
        requestId: 'req_abc',
        decision: 'allow',
        persistence: 'once',
      })

      expect(mockInvoke).toHaveBeenCalledWith('respond_to_permission', {
        conversationId: 'conv_123',
        requestId: 'req_abc',
        decision: 'allow',
        persistence: 'once',
        scope: undefined,
        message: undefined,
      })
    })

    it('calls invoke with correct parameters for deny', async () => {
      const { respondToPermission } = await import('@/lib/ipc/permission')

      await respondToPermission({
        conversationId: 'conv_123',
        requestId: 'req_abc',
        decision: 'deny',
        persistence: 'once',
        message: 'User denied permission',
      })

      expect(mockInvoke).toHaveBeenCalledWith('respond_to_permission', {
        conversationId: 'conv_123',
        requestId: 'req_abc',
        decision: 'deny',
        persistence: 'once',
        scope: undefined,
        message: 'User denied permission',
      })
    })

    it('propagates invoke errors', async () => {
      const { respondToPermission } = await import('@/lib/ipc/permission')
      mockInvoke.mockRejectedValue(new Error('Session not found'))

      await expect(
        respondToPermission({
          conversationId: 'invalid_conv',
          requestId: 'req_abc',
          decision: 'allow',
          persistence: 'once',
        })
      ).rejects.toThrow('Session not found')
    })
  })

  it('does not expose legacy permission-memory commands', async () => {
    const permissionIpc = await import('@/lib/ipc/permission')
    expect(permissionIpc).not.toHaveProperty('sendToolMemoryResponse')
    expect(permissionIpc).not.toHaveProperty('checkToolMemory')
    expect(permissionIpc).not.toHaveProperty('getToolMemoryRules')
    expect(permissionIpc).not.toHaveProperty('saveToolMemory')
    expect(permissionIpc).not.toHaveProperty('deleteToolMemoryRule')
  })
})
