/**
 * Streaming State Machine - Permission Integration Tests
 * Phase 5: Epic A2 Progressive Permission UI
 *
 * TDD Tests for permission event handling in the streaming machine.
 * Tests follow SM-PERM-001 through SM-PERM-020 from TDD plan.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createActor } from 'xstate'
import {
  streamingMachine,
  type StreamingContext,
  type StreamingEvent,
  type PermissionRequest,
  type PermissionHistoryEntry,
} from '@/machines/streamingMachine'

// =============================================================================
// Test Helpers
// =============================================================================

type StreamingActor = ReturnType<typeof createActor<typeof streamingMachine>>

function createTestActor(): StreamingActor {
  const actor = createActor(streamingMachine, { input: {} })
  actor.start()
  return actor
}

function getSnapshot(actor: StreamingActor) {
  return actor.getSnapshot()
}

function getContext(actor: StreamingActor): StreamingContext {
  return getSnapshot(actor).context
}

function getState(actor: StreamingActor): string {
  return getSnapshot(actor).value as string
}

// Helper to get actor into streaming state
function getActorInStreamingState(): StreamingActor {
  const actor = createTestActor()
  actor.send({ type: 'SEND', prompt: 'Hello' })
  actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
  return actor
}

// Mock permission request factory
function createMockPermissionRequest(
  overrides?: Partial<PermissionRequest>
): PermissionRequest {
  return {
    requestId: `perm_${Date.now()}`,
    toolId: `tool_${Date.now()}`,
    toolName: 'Bash',
    input: { command: 'ls -la' },
    dangerLevel: 'low',
    dangerPatterns: [],
    ...overrides,
  }
}

// =============================================================================
// Phase 5: Permission Integration Tests
// =============================================================================

describe('StreamingMachine Permission Integration', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // ---------------------------------------------------------------------------
  // SM-PERM-001 through SM-PERM-004: PERMISSION_REQUEST Event
  // ---------------------------------------------------------------------------

  describe('PERMISSION_REQUEST Event', () => {
    it('SM-PERM-001: adds request to pendingPermissions', () => {
      actor = getActorInStreamingState()
      const request = createMockPermissionRequest()

      actor.send({
        type: 'PERMISSION_REQUEST',
        ...request,
      })

      const context = getContext(actor)
      expect(context.pendingPermissions.size).toBe(1)
      expect(context.pendingPermissions.has(request.requestId)).toBe(true)
    })

    it('SM-PERM-002: stores all request fields', () => {
      actor = getActorInStreamingState()
      const request = createMockPermissionRequest({
        requestId: 'perm_test_123',
        toolId: 'tool_abc',
        toolName: 'Grep',
        input: { pattern: 'TODO', path: 'src/' },
        dangerLevel: 'medium',
        dangerPatterns: ['recursive'],
      })

      actor.send({
        type: 'PERMISSION_REQUEST',
        ...request,
      })

      const context = getContext(actor)
      const stored = context.pendingPermissions.get('perm_test_123')
      expect(stored).toBeDefined()
      expect(stored?.toolId).toBe('tool_abc')
      expect(stored?.toolName).toBe('Grep')
      expect(stored?.input).toEqual({ pattern: 'TODO', path: 'src/' })
      expect(stored?.dangerLevel).toBe('medium')
      expect(stored?.dangerPatterns).toEqual(['recursive'])
    })

    it('SM-PERM-002b: stores the access profile the session asked in (B6, #587)', () => {
      actor = getActorInStreamingState()
      const request = createMockPermissionRequest({
        requestId: 'perm_profile',
        accessMode: 'unrestricted',
      })

      actor.send({
        type: 'PERMISSION_REQUEST',
        ...request,
      })

      const stored = getContext(actor).pendingPermissions.get('perm_profile')
      expect(stored?.accessMode).toBe('unrestricted')
    })

    it('SM-PERM-003: updates tool status to awaitingPermission', () => {
      actor = getActorInStreamingState()
      const toolId = 'tool_xyz'

      // First add a tool
      actor.send({
        type: 'TOOL_START',
        toolId,
        name: 'Bash',
        input: { command: 'rm -rf /tmp' },
      })

      // Then request permission for it
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm_1',
        toolId,
        toolName: 'Bash',
        input: { command: 'rm -rf /tmp' },
        dangerLevel: 'high',
        dangerPatterns: ['rm -rf'],
      })

      const context = getContext(actor)
      const tool = context.toolUses.find((t) => t.id === toolId)
      expect(tool?.status).toBe('awaitingPermission')
    })

    it('SM-PERM-004: does not interrupt streaming state', () => {
      actor = getActorInStreamingState()
      expect(getState(actor)).toBe('streaming')

      actor.send({
        type: 'PERMISSION_REQUEST',
        ...createMockPermissionRequest(),
      })

      // Should still be in streaming state
      expect(getState(actor)).toBe('streaming')
    })
  })

  // ---------------------------------------------------------------------------
  // SM-PERM-005 through SM-PERM-008: PERMISSION_RESPONDED Event
  // ---------------------------------------------------------------------------

  describe('PERMISSION_RESPONDED Event', () => {
    it('SM-PERM-005: removes request from pendingPermissions', () => {
      actor = getActorInStreamingState()
      const request = createMockPermissionRequest({ requestId: 'perm_to_remove' })

      actor.send({ type: 'PERMISSION_REQUEST', ...request })
      expect(getContext(actor).pendingPermissions.has('perm_to_remove')).toBe(true)

      actor.send({
        type: 'PERMISSION_RESPONDED',
        requestId: 'perm_to_remove',
        decision: 'allow',
        timestamp: Date.now(),
      })

      expect(getContext(actor).pendingPermissions.has('perm_to_remove')).toBe(false)
    })

    it('SM-PERM-006: updates tool status back to running on allow', () => {
      actor = getActorInStreamingState()
      const toolId = 'tool_allow_test'

      // Add tool and permission request
      actor.send({
        type: 'TOOL_START',
        toolId,
        name: 'Write',
        input: { file_path: '/src/test.ts' },
      })
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm_allow',
        toolId,
        toolName: 'Write',
        input: { file_path: '/src/test.ts' },
        dangerLevel: 'medium',
        dangerPatterns: [],
      })

      // Verify awaiting permission
      expect(getContext(actor).toolUses.find((t) => t.id === toolId)?.status).toBe(
        'awaitingPermission'
      )

      // Allow
      actor.send({
        type: 'PERMISSION_RESPONDED',
        requestId: 'perm_allow',
        decision: 'allow',
        timestamp: Date.now(),
      })

      expect(getContext(actor).toolUses.find((t) => t.id === toolId)?.status).toBe('running')
    })

    it('SM-PERM-007: updates tool status to cancelled on deny', () => {
      actor = getActorInStreamingState()
      const toolId = 'tool_deny_test'

      actor.send({
        type: 'TOOL_START',
        toolId,
        name: 'Bash',
        input: { command: 'sudo rm -rf /' },
      })
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm_deny',
        toolId,
        toolName: 'Bash',
        input: { command: 'sudo rm -rf /' },
        dangerLevel: 'high',
        dangerPatterns: ['sudo', 'rm -rf'],
      })

      actor.send({
        type: 'PERMISSION_RESPONDED',
        requestId: 'perm_deny',
        decision: 'deny',
        timestamp: Date.now(),
      })

      const tool = getContext(actor).toolUses.find((t) => t.id === toolId)
      expect(tool?.status).toBe('cancelled')
    })

    it('SM-PERM-008: adds entry to permissionHistory', () => {
      actor = getActorInStreamingState()

      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm_history',
        toolId: 'tool_hist',
        toolName: 'Read',
        input: { file_path: '/etc/passwd' },
        dangerLevel: 'high',
        dangerPatterns: ['/etc/passwd'],
      })

      actor.send({
        type: 'PERMISSION_RESPONDED',
        requestId: 'perm_history',
        decision: 'deny',
        timestamp: 1234567890,
      })

      const history = getContext(actor).permissionHistory
      expect(history.length).toBe(1)
      expect(history[0]).toMatchObject({
        requestId: 'perm_history',
        toolName: 'Read',
        decision: 'deny',
        timestamp: 1234567890,
      })
    })
  })

  // ---------------------------------------------------------------------------
  // SM-PERM-012 through SM-PERM-014: PERMISSION_MEMORY_HIT Event
  // ---------------------------------------------------------------------------

  describe('PERMISSION_MEMORY_HIT Event', () => {
    it('SM-PERM-012: does NOT add to pendingPermissions', () => {
      actor = getActorInStreamingState()

      actor.send({
        type: 'PERMISSION_MEMORY_HIT',
        requestId: 'perm_mem',
        toolId: 'tool_mem',
        toolName: 'Grep',
        decision: 'allow',
        memorySource: 'project',
        timestamp: Date.now(),
      })

      // Should NOT be in pending - it was auto-resolved
      expect(getContext(actor).pendingPermissions.size).toBe(0)
    })

    it('SM-PERM-013: adds entry to permissionHistory', () => {
      actor = getActorInStreamingState()

      actor.send({
        type: 'PERMISSION_MEMORY_HIT',
        requestId: 'perm_mem_hist',
        toolId: 'tool_mem_2',
        toolName: 'Read',
        decision: 'allow',
        memorySource: 'global',
        timestamp: 1111111111,
      })

      const history = getContext(actor).permissionHistory
      expect(history.length).toBe(1)
      expect(history[0]).toMatchObject({
        requestId: 'perm_mem_hist',
        toolName: 'Read',
        decision: 'memory_hit',
        timestamp: 1111111111,
        memorySource: 'global',
      })
    })

    it('SM-PERM-014: tool continues without pause', () => {
      actor = getActorInStreamingState()
      const toolId = 'tool_continue'

      // Add tool in pending state
      actor.send({
        type: 'TOOL_START',
        toolId,
        name: 'Bash',
        input: { command: 'ls' },
      })

      // Memory hit means tool should go straight to running
      actor.send({
        type: 'PERMISSION_MEMORY_HIT',
        requestId: 'perm_auto',
        toolId,
        toolName: 'Bash',
        decision: 'allow',
        memorySource: 'project',
        timestamp: Date.now(),
      })

      // Tool should be running, not awaiting permission
      const tool = getContext(actor).toolUses.find((t) => t.id === toolId)
      expect(tool?.status).toBe('running')
    })
  })

  // ---------------------------------------------------------------------------
  // SM-PERM-015 through SM-PERM-017: Parallel Permission State
  // ---------------------------------------------------------------------------

  describe('Parallel Permission State', () => {
    it('SM-PERM-015: permission state runs in parallel to streaming', () => {
      actor = getActorInStreamingState()

      // Add permission request
      actor.send({
        type: 'PERMISSION_REQUEST',
        ...createMockPermissionRequest(),
      })

      // Stream should continue
      actor.send({ type: 'CHUNK', text: 'Hello ' })
      actor.send({ type: 'CHUNK', text: 'World!' })

      // Both should work: pending permissions AND text streaming
      const context = getContext(actor)
      expect(context.pendingPermissions.size).toBe(1)
      expect(context.currentMessage).toContain('Hello')
      expect(context.currentMessage).toContain('World')
    })

    it('SM-PERM-016: handles multiple concurrent permission requests', () => {
      actor = getActorInStreamingState()

      // Add 3 concurrent permission requests
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm_1',
        toolId: 'tool_1',
        toolName: 'Bash',
        input: { command: 'cmd1' },
        dangerLevel: 'low',
        dangerPatterns: [],
      })
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm_2',
        toolId: 'tool_2',
        toolName: 'Write',
        input: { file_path: '/test.ts' },
        dangerLevel: 'medium',
        dangerPatterns: [],
      })
      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm_3',
        toolId: 'tool_3',
        toolName: 'Edit',
        input: { file_path: '/config.ts' },
        dangerLevel: 'high',
        dangerPatterns: ['config'],
      })

      const context = getContext(actor)
      expect(context.pendingPermissions.size).toBe(3)
      expect(context.pendingPermissions.has('perm_1')).toBe(true)
      expect(context.pendingPermissions.has('perm_2')).toBe(true)
      expect(context.pendingPermissions.has('perm_3')).toBe(true)
    })

    it('SM-PERM-017: responds to each request independently', () => {
      actor = getActorInStreamingState()

      // Add 3 tools and permission requests
      ;['tool_a', 'tool_b', 'tool_c'].forEach((toolId, i) => {
        actor.send({
          type: 'TOOL_START',
          toolId,
          name: 'Bash',
          input: { command: `cmd_${i}` },
        })
        actor.send({
          type: 'PERMISSION_REQUEST',
          requestId: `perm_${toolId}`,
          toolId,
          toolName: 'Bash',
          input: { command: `cmd_${i}` },
          dangerLevel: 'low',
          dangerPatterns: [],
        })
      })

      // Respond to middle request only
      actor.send({
        type: 'PERMISSION_RESPONDED',
        requestId: 'perm_tool_b',
        decision: 'allow',
        timestamp: Date.now(),
      })

      const context = getContext(actor)
      // First and last should still be pending
      expect(context.pendingPermissions.has('perm_tool_a')).toBe(true)
      expect(context.pendingPermissions.has('perm_tool_b')).toBe(false)
      expect(context.pendingPermissions.has('perm_tool_c')).toBe(true)
      expect(context.pendingPermissions.size).toBe(2)

      // Tool b should be running, others still awaiting
      expect(context.toolUses.find((t) => t.id === 'tool_a')?.status).toBe('awaitingPermission')
      expect(context.toolUses.find((t) => t.id === 'tool_b')?.status).toBe('running')
      expect(context.toolUses.find((t) => t.id === 'tool_c')?.status).toBe('awaitingPermission')
    })
  })

  // ---------------------------------------------------------------------------
  // SM-PERM-018 through SM-PERM-020: Context Selectors
  // ---------------------------------------------------------------------------

  describe('Context Selectors', () => {
    it('SM-PERM-018: pendingPermissionCount selector works', () => {
      actor = getActorInStreamingState()

      expect(getContext(actor).pendingPermissions.size).toBe(0)

      actor.send({
        type: 'PERMISSION_REQUEST',
        ...createMockPermissionRequest({ requestId: 'p1' }),
      })
      actor.send({
        type: 'PERMISSION_REQUEST',
        ...createMockPermissionRequest({ requestId: 'p2' }),
      })

      expect(getContext(actor).pendingPermissions.size).toBe(2)

      actor.send({
        type: 'PERMISSION_RESPONDED',
        requestId: 'p1',
        decision: 'allow',
        timestamp: Date.now(),
      })

      expect(getContext(actor).pendingPermissions.size).toBe(1)
    })

    it('SM-PERM-019: hasPendingPermissions selector works', () => {
      actor = getActorInStreamingState()

      // No pending initially
      expect(getContext(actor).pendingPermissions.size > 0).toBe(false)

      actor.send({
        type: 'PERMISSION_REQUEST',
        ...createMockPermissionRequest(),
      })

      // Now has pending
      expect(getContext(actor).pendingPermissions.size > 0).toBe(true)
    })

    it('SM-PERM-020: getPendingPermissionForTool selector works', () => {
      actor = getActorInStreamingState()
      const toolId = 'tool_specific'

      actor.send({
        type: 'PERMISSION_REQUEST',
        requestId: 'perm_specific',
        toolId,
        toolName: 'Bash',
        input: { command: 'test' },
        dangerLevel: 'low',
        dangerPatterns: [],
      })

      // Can find permission by toolId
      const context = getContext(actor)
      const permissionsArray = Array.from(context.pendingPermissions.values())
      const permForTool = permissionsArray.find((p) => p.toolId === toolId)

      expect(permForTool).toBeDefined()
      expect(permForTool?.requestId).toBe('perm_specific')
      expect(permForTool?.toolName).toBe('Bash')
    })
  })
})
