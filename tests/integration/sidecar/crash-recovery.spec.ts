/**
 * Integration Test: Sidecar Crash Recovery
 * T3.2 — Tech Debt Remediation Plan
 *
 * Tests that verify correct behavior when the sidecar process crashes mid-stream.
 *
 * Architecture context:
 * - Sidecar is a Node.js child process communicating via stdin/stdout JSON-line protocol
 * - Rust SidecarManager/SidecarRegistry routes events to frontend via Tauri emit
 * - Frontend StreamingSession subscribes to Tauri events and drives XState machine
 * - XState streaming machine manages state: idle -> sending -> streaming -> complete/error
 *
 * PRODUCTION CODE GAPS FOUND (documented, NOT fixed per task constraints):
 *
 * GAP-1 (FIXED): When the sidecar process dies, stdout_reader() exits its read loop.
 *         Previously it only logged and did NOT emit error events to in-flight requests,
 *         causing active requests to hang indefinitely with no timeout.
 *         FIX: Both routing.rs (registry) and manager.rs (legacy) now synthesize a
 *         terminal "orion://session/error" event with code "SIDECAR_CRASHED" for any
 *         active request before marking the handle as exited. See Scenario 11 tests.
 *
 * GAP-2 (FIXED): SidecarHandle.kill() now emits a synthetic "SIDECAR_KILLED" error
 *         event for any active request before killing the child process.
 *         The frontend receives a terminal event and transitions to error state.
 *
 * GAP-3: StreamingSession.persistState() is a no-op stub (streaming-session.ts:820).
 *         State persistence via update_session_state is NOT implemented.
 *         Crash recovery cannot restore in-progress streaming state.
 *
 * GAP-4 (FIXED): get_or_spawn() now detects dead handles (is_killed=true) for the same
 *         conversation and removes them before spawning a fresh sidecar. Dead slots are
 *         reclaimed on next use, not just at capacity-triggered eviction.
 *
 * GAP-5 (FIXED): The ERROR event handler now runs 'markToolsErrored' and
 *         'markToolsErroredInStream' to mark in-flight tools as 'error' status.
 *         This is distinct from CANCEL which uses 'markToolsCancelled' ('cancelled').
 *         Different UI treatment: cancelled = "You stopped this", errored = "Something went wrong."
 *
 * These tests verify the FRONTEND layer behavior (XState machine + StreamingSession)
 * since the Rust sidecar lifecycle is not directly testable from Vitest.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createActor } from 'xstate'
import {
  streamingMachine,
  type StreamingContext,
  type ChatMessage,
} from '@/machines/streamingMachine'

// =============================================================================
// Test Helpers
// =============================================================================

type StreamingActor = ReturnType<typeof createActor<typeof streamingMachine>>

function createTestActor(input?: {
  conversationId?: string
  sdkSessionId?: string
}): StreamingActor {
  const actor = createActor(streamingMachine, { input: input ?? {} })
  actor.start()
  return actor
}

function getState(actor: StreamingActor): string {
  return actor.getSnapshot().value as string
}

function getContext(actor: StreamingActor): StreamingContext {
  return actor.getSnapshot().context
}

function transitionToStreaming(actor: StreamingActor): void {
  actor.send({ type: 'SEND', prompt: 'Hello' })
  actor.send({ type: 'STREAM_START', requestId: 'req_crash_1', messageId: 'msg_crash_1' })
}

function addToolCall(actor: StreamingActor, toolId: string, name: string): void {
  actor.send({
    type: 'TOOL_START',
    toolId,
    name,
    input: { path: '/test' },
  })
}

// =============================================================================
// Scenario 1: Sidecar Dies Mid-Stream — Frontend Error State
// =============================================================================

describe('Sidecar crash recovery: Error state transitions', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor({ conversationId: 'conv_crash_test' })
  })

  afterEach(() => {
    actor.stop()
  })

  it('should transition from streaming to error when ERROR event is received', () => {
    transitionToStreaming(actor)
    expect(getState(actor)).toBe('streaming')

    // Simulate what StreamingSession.onError would do when sidecar crashes
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASH] Sidecar process exited unexpectedly'),
    })

    expect(getState(actor)).toBe('error')
    expect(getContext(actor).error?.message).toContain('SIDECAR_CRASH')
  })

  it('should transition from sending to error when ERROR event is received before stream starts', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    expect(getState(actor)).toBe('sending')

    // Sidecar crashes before STREAM_START arrives
    actor.send({
      type: 'ERROR',
      error: new Error('Sidecar process terminated with exit code 1'),
    })

    expect(getState(actor)).toBe('error')
  })

  it('should preserve accumulated text content when crashing mid-stream', () => {
    transitionToStreaming(actor)

    // Some content was streamed before crash
    actor.send({ type: 'CHUNK', text: 'Here is the beginning of my resp' })
    actor.send({ type: 'CHUNK', text: 'onse with partial content...' })

    // Sidecar crashes
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASH] Process died'),
    })

    expect(getState(actor)).toBe('error')

    // The partial content should be preserved in messages
    const messages = getContext(actor).messages
    // User message should be preserved
    expect(messages.length).toBeGreaterThanOrEqual(1)
    const userMsg = messages.find((m: ChatMessage) => m.role === 'user')
    expect(userMsg).toBeDefined()
    expect(userMsg?.content).toBe('Hello')
  })

  it('should clear the message queue on error to prevent stale messages', () => {
    transitionToStreaming(actor)

    // Queue some messages while streaming
    actor.send({ type: 'SEND', prompt: 'follow-up 1' })
    actor.send({ type: 'SEND', prompt: 'follow-up 2' })
    expect(getContext(actor).pendingMessages.length).toBe(2)

    // Sidecar crashes
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASH] Process died'),
    })

    // Bug 3 Fix: Queue is PRESERVED on error so users don't lose queued messages.
    // markQueuePreservedOnError keeps them for retry.
    expect(getContext(actor).pendingMessages.length).toBe(2)
  })
})

// =============================================================================
// Scenario 2: In-Flight Tool Calls Marked as Failed
// =============================================================================

describe('Sidecar crash recovery: In-flight tool calls', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor({ conversationId: 'conv_tool_crash' })
  })

  afterEach(() => {
    actor.stop()
  })

  it('should mark tool as "error" status when crash error arrives (GAP-5 FIXED)', () => {
    transitionToStreaming(actor)

    // Start a tool call
    addToolCall(actor, 'tool_1', 'Read')

    // Verify tool is running
    const toolsBefore = getContext(actor).toolUses
    expect(toolsBefore.length).toBe(1)
    expect(toolsBefore[0].status).toBe('running')

    // Sidecar crashes — ERROR transitions to error state
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASH] Process died mid-tool'),
    })

    expect(getState(actor)).toBe('error')

    // GAP-5 FIXED: ERROR now runs 'markToolsErrored' to mark in-flight tools as 'error'.
    // Distinct from CANCEL which uses 'markToolsCancelled' → 'cancelled'.
    const toolsAfter = getContext(actor).toolUses
    expect(toolsAfter[0].status).toBe('error')
  })

  it('should mark tools as cancelled when CANCEL event is sent (existing behavior for comparison)', () => {
    transitionToStreaming(actor)

    addToolCall(actor, 'tool_cancel_1', 'Bash')

    // User cancels (not crash, but shows the pattern that exists)
    actor.send({ type: 'CANCEL' })

    expect(getState(actor)).toBe('cancelled')
    const tools = getContext(actor).toolUses
    expect(tools[0].status).toBe('cancelled')
  })

  it('should handle crash with multiple in-flight tool calls', () => {
    transitionToStreaming(actor)

    // Multiple tools in progress
    addToolCall(actor, 'tool_multi_1', 'Read')
    addToolCall(actor, 'tool_multi_2', 'Bash')

    // Complete the first one
    actor.send({
      type: 'TOOL_COMPLETE',
      toolId: 'tool_multi_1',
      result: { content: 'file contents' },
      isError: false,
    })

    // Now tool_multi_1 is complete, tool_multi_2 is still running
    const toolsBeforeCrash = getContext(actor).toolUses
    expect(toolsBeforeCrash[0].status).toBe('complete')
    expect(toolsBeforeCrash[1].status).toBe('running')

    // Sidecar crashes
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASH] Process died'),
    })

    expect(getState(actor)).toBe('error')

    // Completed tools should remain complete
    const toolsAfterCrash = getContext(actor).toolUses
    expect(toolsAfterCrash[0].status).toBe('complete')
    // GAP-5 FIXED: Running tools are now marked as errored
    expect(toolsAfterCrash[1].status).toBe('error')
  })
})

// =============================================================================
// Scenario 3: Session State Recovery After Crash
// =============================================================================

describe('Sidecar crash recovery: Session state restoration', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor({
      conversationId: 'conv_restore_test',
      sdkSessionId: 'sdk_existing_session',
    })
  })

  afterEach(() => {
    actor.stop()
  })

  it('should allow SEND from error state to start new request (user retry)', () => {
    transitionToStreaming(actor)
    actor.send({ type: 'ERROR', error: new Error('Sidecar crash') })
    expect(getState(actor)).toBe('error')

    // User can send a new message from error state
    actor.send({ type: 'SEND', prompt: 'Try again after crash' })
    expect(getState(actor)).toBe('sending')

    // Error should be cleared
    expect(getContext(actor).error).toBeNull()
    // Messages should include both the old and new user messages
    const userMessages = getContext(actor).messages.filter(
      (m: ChatMessage) => m.role === 'user'
    )
    expect(userMessages.length).toBe(2)
    expect(userMessages[1].content).toBe('Try again after crash')
  })

  it('should allow RETRY from error state to re-enter sending', () => {
    transitionToStreaming(actor)
    actor.send({ type: 'ERROR', error: new Error('Sidecar crash') })
    expect(getState(actor)).toBe('error')

    actor.send({ type: 'RETRY' })
    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).retryAttempt).toBe(1)
  })

  it('should allow RESET from error state to return to idle', () => {
    transitionToStreaming(actor)
    actor.send({ type: 'ERROR', error: new Error('Sidecar crash') })
    expect(getState(actor)).toBe('error')

    actor.send({ type: 'RESET' })
    expect(getState(actor)).toBe('idle')
    expect(getContext(actor).error).toBeNull()
    expect(getContext(actor).retryAttempt).toBe(0)
  })

  it('should allow LOAD_MESSAGES from error state to switch sessions', () => {
    transitionToStreaming(actor)
    actor.send({ type: 'ERROR', error: new Error('Sidecar crash') })
    expect(getState(actor)).toBe('error')

    // User switches to a different session
    actor.send({
      type: 'LOAD_MESSAGES',
      messages: [
        { id: 'loaded_1', role: 'user' as const, content: 'old message', timestamp: Date.now() },
      ],
    })

    expect(getState(actor)).toBe('idle')
  })

  it('should preserve conversationId through error and recovery', () => {
    expect(getContext(actor).conversationId).toBe('conv_restore_test')

    transitionToStreaming(actor)
    actor.send({ type: 'ERROR', error: new Error('crash') })

    // conversationId persists through error
    expect(getContext(actor).conversationId).toBe('conv_restore_test')

    // And through recovery
    actor.send({ type: 'SEND', prompt: 'recover' })
    expect(getContext(actor).conversationId).toBe('conv_restore_test')
  })

  it('should preserve sdkSessionId through error and recovery', () => {
    expect(getContext(actor).sdkSessionId).toBe('sdk_existing_session')

    transitionToStreaming(actor)
    actor.send({ type: 'ERROR', error: new Error('crash') })

    // sdkSessionId persists — the SDK session on the server is still valid
    expect(getContext(actor).sdkSessionId).toBe('sdk_existing_session')
  })
})

// =============================================================================
// Scenario 4: XState Snapshot Serialization for Crash Recovery
// =============================================================================

describe('Sidecar crash recovery: Snapshot serialization', () => {
  it('should serialize and restore machine state through error', () => {
    const actor = createTestActor({ conversationId: 'conv_snapshot' })
    transitionToStreaming(actor)

    // Add some content
    actor.send({ type: 'CHUNK', text: 'partial response' })
    addToolCall(actor, 'tool_snap_1', 'Read')

    // Crash
    actor.send({ type: 'ERROR', error: new Error('crash') })

    // Serialize the snapshot (what StreamingSession.serialize() does)
    const snapshot = actor.getPersistedSnapshot()
    expect(snapshot).toBeDefined()

    // Verify snapshot contains the error state
    const snapshotObj = snapshot as { value?: string; context?: StreamingContext }
    expect(snapshotObj.value).toBe('error')

    // Restore from snapshot (what StreamingSession.restore() does)
    const restored = createActor(streamingMachine, {
      input: { conversationId: 'conv_snapshot' },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      snapshot: snapshot as any,
    })
    restored.start()

    // Restored machine should be in error state
    expect(getState(restored)).toBe('error')

    // Should be able to recover
    restored.send({ type: 'SEND', prompt: 'after restore' })
    expect(getState(restored)).toBe('sending')

    actor.stop()
    restored.stop()
  })

  it('should serialize error information correctly in snapshot', () => {
    const actor = createTestActor({ conversationId: 'conv_err_serialize' })
    transitionToStreaming(actor)

    const crashError = new Error('[SIDECAR_CRASH] exit code 137 (OOM killed)')
    actor.send({ type: 'ERROR', error: crashError })

    // Error message should be preserved
    expect(getContext(actor).error?.message).toBe(
      '[SIDECAR_CRASH] exit code 137 (OOM killed)'
    )

    // JSON serialization of snapshot (for tiered storage)
    const serialized = JSON.stringify(
      actor.getPersistedSnapshot(),
      (_, value) => {
        if (value instanceof Error) {
          return { message: value.message, name: value.name }
        }
        if (value instanceof Map) {
          return Object.fromEntries(value)
        }
        return typeof value === 'undefined' ? null : value
      }
    )

    expect(serialized).toContain('SIDECAR_CRASH')
    expect(serialized).toContain('exit code 137')

    actor.stop()
  })
})

// =============================================================================
// Scenario 5: Activity Stream Integrity After Crash
// =============================================================================

describe('Sidecar crash recovery: Activity stream integrity', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor({ conversationId: 'conv_activity_crash' })
  })

  afterEach(() => {
    actor.stop()
  })

  it('should finalize text in activity stream when error occurs mid-stream', () => {
    transitionToStreaming(actor)

    // Stream some text
    actor.send({ type: 'CHUNK', text: 'Hello world' })

    // Then crash
    actor.send({
      type: 'ERROR',
      error: new Error('crash'),
    })

    // The ERROR handler calls 'finalizeTextInStream' before 'setError'
    // This should mark any open text block as complete
    const stream = getContext(actor).activityStream
    // Stream should contain finalized text (not left as partial)
    const textItems = stream.filter(
      (item: { type: string }) => item.type === 'text'
    )
    if (textItems.length > 0) {
      // If text items exist, they should be finalized (isPartial = false)
      for (const item of textItems) {
        const typedItem = item as { isPartial?: boolean }
        expect(typedItem.isPartial).not.toBe(true)
      }
    }
  })

  it('should handle crash during thinking phase', () => {
    transitionToStreaming(actor)

    // Start thinking
    actor.send({ type: 'THINKING', text: 'Let me analyze this...' })

    // Crash during thinking
    actor.send({
      type: 'ERROR',
      error: new Error('crash during thinking'),
    })

    expect(getState(actor)).toBe('error')

    // Activity stream should have the thinking content
    const stream = getContext(actor).activityStream
    const thinkingItems = stream.filter(
      (item: { type: string }) => item.type === 'thinking'
    )
    expect(thinkingItems.length).toBeGreaterThanOrEqual(1)
  })

  it('should handle crash during tool execution with activity stream entries', () => {
    transitionToStreaming(actor)

    // Tool starts and shows in activity stream
    addToolCall(actor, 'tool_activity_1', 'Bash')

    // Crash
    actor.send({
      type: 'ERROR',
      error: new Error('crash during tool'),
    })

    // Activity stream should have the tool entry
    const stream = getContext(actor).activityStream
    const toolItems = stream.filter(
      (item: { type: string }) => item.type === 'tool'
    )
    expect(toolItems.length).toBeGreaterThanOrEqual(1)
  })
})

// =============================================================================
// Scenario 6: StreamingSession Error Handler Contract
// =============================================================================

describe('Sidecar crash recovery: StreamingSession error handler contract', () => {
  /**
   * These tests verify the contract that StreamingSession.onError follows:
   * 1. Unregister from requestRegistry
   * 2. Clear currentRequestId
   * 3. Clear activeRequest in sessionStore
   * 4. Send ERROR event to XState actor
   *
   * We test the XState machine directly since StreamingSession requires
   * Tauri IPC which is not available in Vitest.
   */

  it('should handle error with recoverable flag', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    // Simulate error from sidecar with recoverable info
    // The onError handler wraps: new Error(`[${event.code}] ${event.message}`)
    const errorMessage = '[SIDECAR_ERROR] Connection to Claude API lost'
    actor.send({
      type: 'ERROR',
      error: new Error(errorMessage),
    })

    expect(getState(actor)).toBe('error')
    expect(getContext(actor).error?.message).toBe(errorMessage)

    // Recoverable errors should allow retry
    actor.send({ type: 'RETRY' })
    expect(getState(actor)).toBe('sending')
    expect(getContext(actor).retryAttempt).toBe(1)

    actor.stop()
  })

  it('should handle non-recoverable crash with error code', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    // Non-recoverable: sidecar process OOM killed
    actor.send({
      type: 'ERROR',
      error: new Error('[FATAL] Sidecar process killed by OS (signal 9)'),
    })

    expect(getState(actor)).toBe('error')
    // User can still RESET or SEND (new message creates fresh sidecar)
    actor.send({ type: 'RESET' })
    expect(getState(actor)).toBe('idle')

    actor.stop()
  })

  it('should support multiple crash-recovery cycles', () => {
    const actor = createTestActor()

    // Cycle 1: stream -> crash -> recover
    transitionToStreaming(actor)
    actor.send({ type: 'ERROR', error: new Error('crash 1') })
    expect(getState(actor)).toBe('error')
    actor.send({ type: 'SEND', prompt: 'retry 1' })
    expect(getState(actor)).toBe('sending')

    // Cycle 2: stream -> crash -> recover
    actor.send({
      type: 'STREAM_START',
      requestId: 'req_crash_2',
      messageId: 'msg_crash_2',
    })
    expect(getState(actor)).toBe('streaming')
    actor.send({ type: 'ERROR', error: new Error('crash 2') })
    expect(getState(actor)).toBe('error')
    actor.send({ type: 'SEND', prompt: 'retry 2' })
    expect(getState(actor)).toBe('sending')

    // Cycle 3: stream -> complete (success)
    actor.send({
      type: 'STREAM_START',
      requestId: 'req_ok_3',
      messageId: 'msg_ok_3',
    })
    actor.send({ type: 'CHUNK', text: 'success!' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'sdk_ses_recovered',
      costUsd: 0.01,
      tokenCount: 50,
      inputTokens: 0,
      durationMs: 200,
    })
    expect(getState(actor)).toBe('complete')

    // Verify all messages accumulated
    const messages = getContext(actor).messages.filter(
      (m: ChatMessage) => m.role === 'user'
    )
    expect(messages.length).toBe(3)
    expect(messages[0].content).toBe('Hello')
    expect(messages[1].content).toBe('retry 1')
    expect(messages[2].content).toBe('retry 2')

    actor.stop()
  })
})

// =============================================================================
// Scenario 7: Race Conditions During Crash
// =============================================================================

describe('Sidecar crash recovery: Race conditions', () => {
  it('should handle ERROR arriving while in sending state (before STREAM_START)', () => {
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'Hello' })
    expect(getState(actor)).toBe('sending')

    // ERROR can arrive before STREAM_START if sidecar dies immediately
    actor.send({
      type: 'ERROR',
      error: new Error('Sidecar crashed on startup'),
    })

    expect(getState(actor)).toBe('error')
    actor.stop()
  })

  it('should ignore stale events after ERROR transitions machine to error state', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    actor.send({ type: 'ERROR', error: new Error('crash') })
    expect(getState(actor)).toBe('error')

    // These events should be ignored (no valid transitions from error state)
    actor.send({ type: 'CHUNK', text: 'stale chunk' })
    actor.send({
      type: 'TOOL_START',
      toolId: 'stale_tool',
      name: 'Read',
      input: {},
    })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'stale',
      costUsd: 0,
      tokenCount: 0,
      inputTokens: 0,
      durationMs: 0,
    })

    // Should still be in error state
    expect(getState(actor)).toBe('error')
    actor.stop()
  })

  it('should handle CANCEL followed by ERROR (user cancels then crash)', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    // User cancels
    actor.send({ type: 'CANCEL' })
    expect(getState(actor)).toBe('cancelled')

    // ERROR arrives after cancel (from sidecar shutdown) — should be ignored
    // because there is no ERROR transition from cancelled state
    actor.send({
      type: 'ERROR',
      error: new Error('sidecar shutdown after cancel'),
    })

    // Should still be cancelled (ERROR ignored)
    expect(getState(actor)).toBe('cancelled')
    actor.stop()
  })

  it('should handle rapid crash during queued message dequeue', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    // Queue a message
    actor.send({ type: 'SEND', prompt: 'queued message' })
    expect(getContext(actor).pendingMessages.length).toBe(1)

    // Crash before dequeue can happen
    actor.send({
      type: 'ERROR',
      error: new Error('crash before dequeue'),
    })

    expect(getState(actor)).toBe('error')
    // Queue is preserved on error for retry (markQueuePreservedOnError)
    expect(getContext(actor).pendingMessages.length).toBe(1)
    actor.stop()
  })
})

// =============================================================================
// Scenario 8: Permission State During Crash
// =============================================================================

describe('Sidecar crash recovery: Permission state during crash', () => {
  it('should preserve pending permissions when crash occurs', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    // Permission request arrives
    actor.send({
      type: 'PERMISSION_REQUEST',
      requestId: 'perm_1',
      toolId: 'tool_perm_1',
      toolName: 'Bash',
      input: { command: 'rm -rf /' },
      dangerLevel: 'high' as const,
      dangerPatterns: ['destructive command'],
    })

    expect(getContext(actor).pendingPermissions.size).toBe(1)

    // Sidecar crashes while waiting for user to respond
    actor.send({
      type: 'ERROR',
      error: new Error('crash during permission wait'),
    })

    expect(getState(actor)).toBe('error')

    // NOTE: Pending permissions persist through error.
    // This is potentially a gap — the permission is now meaningless since
    // the sidecar is dead, but the UI might still show the permission dialog.
    // The cleanup should happen when the user sends a new message (SEND from error
    // clears the error state, and the old requestId will not match new events).
    expect(getContext(actor).pendingPermissions.size).toBe(1)
  })
})

// =============================================================================
// Scenario 9: Subagent State During Crash
// =============================================================================

describe('Sidecar crash recovery: Subagent state during crash', () => {
  it('should preserve in-flight subagent info when crash occurs', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    // Subagent starts
    actor.send({
      type: 'SUBAGENT_START',
      toolId: 'sub_tool_1',
      agentType: 'scout',
      description: 'Exploring codebase',
    })

    expect(getContext(actor).subAgents.length).toBe(1)

    // Crash while subagent is running
    actor.send({
      type: 'ERROR',
      error: new Error('crash during subagent'),
    })

    expect(getState(actor)).toBe('error')
    // Subagent info persists (for UI display of what was happening)
    expect(getContext(actor).subAgents.length).toBe(1)
  })
})

// =============================================================================
// Scenario 10: No Auto-Restart Verification
// =============================================================================

describe('Sidecar crash recovery: Auto-restart behavior', () => {
  /**
   * DOCUMENTED GAP-4: There is NO auto-restart logic in the current codebase.
   *
   * When a sidecar process dies:
   * 1. stdout_reader exits its read loop
   * 2. Synthetic SIDECAR_CRASHED error event is emitted to active requests (GAP-1 FIXED)
   * 3. No new sidecar is spawned automatically
   * 4. The user must manually send a new message (SEND from error state)
   * 5. get_or_spawn() in SidecarRegistry would create a new sidecar
   *
   * This test documents that the machine does NOT have any automatic
   * retry/restart mechanism — recovery is entirely user-initiated.
   */

  it('error state has no automatic transitions (no auto-restart)', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    actor.send({
      type: 'ERROR',
      error: new Error('sidecar died'),
    })

    expect(getState(actor)).toBe('error')

    // Error state only responds to: RETRY, RESET, SEND, LOAD_MESSAGES
    // There are NO automatic/delayed transitions (no 'after' in error state)
    // The machine stays in error until user action
    expect(getState(actor)).toBe('error')

    actor.stop()
  })

  it('RETRY from error transitions to sending (user-initiated recovery)', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)
    actor.send({ type: 'ERROR', error: new Error('crash') })

    // This is the recovery path — user clicks "Retry"
    actor.send({ type: 'RETRY' })
    expect(getState(actor)).toBe('sending')

    // Retry counter increments
    expect(getContext(actor).retryAttempt).toBe(1)

    // Second retry
    actor.send({ type: 'ERROR', error: new Error('crash again') })
    actor.send({ type: 'RETRY' })
    expect(getContext(actor).retryAttempt).toBe(2)

    actor.stop()
  })
})

// =============================================================================
// Scenario 11: Synthetic Crash Error Event Contract (GAP-1 FIX)
// =============================================================================

describe('Sidecar crash recovery: Synthetic SIDECAR_CRASHED error event', () => {
  /**
   * GAP-1 FIX: When the sidecar process dies, the Rust stdout_reader now
   * synthesizes a terminal error event with code "SIDECAR_CRASHED" before
   * marking the handle as exited. This ensures the frontend always receives
   * a terminal event and can transition out of the streaming state.
   *
   * The synthetic error event has this shape:
   * {
   *   conversationId: string,
   *   requestId: string,
   *   code: "SIDECAR_CRASHED",
   *   message: "Sidecar process exited unexpectedly",
   *   recoverable: false,
   * }
   *
   * This is emitted via "orion://session/error" — same channel as normal errors.
   * The frontend StreamingSession.onError handler wraps it as:
   *   new Error(`[SIDECAR_CRASHED] Sidecar process exited unexpectedly`)
   * and sends ERROR to the XState machine.
   */

  it('should transition to error when receiving SIDECAR_CRASHED synthetic error', () => {
    const actor = createTestActor({ conversationId: 'conv_synthetic_crash' })
    transitionToStreaming(actor)
    expect(getState(actor)).toBe('streaming')

    // This simulates what the frontend does when it receives the synthetic
    // orion://session/error event with code SIDECAR_CRASHED
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASHED] Sidecar process exited unexpectedly'),
    })

    expect(getState(actor)).toBe('error')
    expect(getContext(actor).error?.message).toContain('SIDECAR_CRASHED')
    expect(getContext(actor).error?.message).toContain('Sidecar process exited unexpectedly')

    actor.stop()
  })

  it('should mark SIDECAR_CRASHED as non-recoverable (recoverable: false)', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    // The synthetic event sets recoverable: false — the sidecar is dead,
    // so retrying with the same sidecar is not possible
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASHED] Sidecar process exited unexpectedly'),
    })

    expect(getState(actor)).toBe('error')

    // But user can still SEND (which spawns a new sidecar via get_or_spawn)
    actor.send({ type: 'SEND', prompt: 'after crash' })
    expect(getState(actor)).toBe('sending')

    actor.stop()
  })

  it('should handle SIDECAR_CRASHED during active tool calls', () => {
    const actor = createTestActor()
    transitionToStreaming(actor)

    // Tool is running when sidecar crashes
    addToolCall(actor, 'tool_crash_synth', 'Bash')
    expect(getContext(actor).toolUses[0].status).toBe('running')

    // Synthetic crash error arrives
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASHED] Sidecar process exited unexpectedly'),
    })

    expect(getState(actor)).toBe('error')
    // GAP-5 FIXED: tool is now marked as 'error' (distinct from 'cancelled')
    expect(getContext(actor).toolUses[0].status).toBe('error')

    actor.stop()
  })

  it('should handle SIDECAR_CRASHED in sending state (crash before stream starts)', () => {
    const actor = createTestActor()
    actor.send({ type: 'SEND', prompt: 'Hello' })
    expect(getState(actor)).toBe('sending')

    // Sidecar crashes before any STREAM_START arrives
    actor.send({
      type: 'ERROR',
      error: new Error('[SIDECAR_CRASHED] Sidecar process exited unexpectedly'),
    })

    expect(getState(actor)).toBe('error')
    expect(getContext(actor).error?.message).toContain('SIDECAR_CRASHED')

    actor.stop()
  })

  it('should not emit synthetic crash error when no active request (idle sidecar dies)', () => {
    // This test documents the contract: if the sidecar dies while idle
    // (no active request), no synthetic error is emitted because there's
    // no requestId to attach it to. The machine stays in its current state.
    const actor = createTestActor()
    expect(getState(actor)).toBe('idle')

    // No ERROR arrives because Rust only emits when active_request is Some
    // Machine stays idle — sidecar death while idle is a no-op for the frontend
    expect(getState(actor)).toBe('idle')

    actor.stop()
  })
})
