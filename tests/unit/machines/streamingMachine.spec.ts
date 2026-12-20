/**
 * Streaming State Machine Tests
 * Epic 2: Claude Agent SDK Integration (legacy epic name; that runtime was removed, ADR-008)
 *
 * TDD Baseline Tests - Document current behavior before implementing fixes.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createActor } from 'xstate'
import {
  streamingMachine,
  type StreamingContext,
  type ChatMessage,
  type StreamingEvent,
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

function createTestActorWithInput(input: {
  conversationId?: string
  sdkSessionId?: string
}): StreamingActor {
  const actor = createActor(streamingMachine, { input })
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

function getLastMessage(actor: StreamingActor): ChatMessage | undefined {
  const messages = getContext(actor).messages
  return messages[messages.length - 1]
}

// =============================================================================
// Phase 0: Baseline Tests - Current Behavior
// =============================================================================

describe('streamingMachine - Baseline Behavior', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // ---------------------------------------------------------------------------
  // State Transitions (8 tests)
  // ---------------------------------------------------------------------------

  describe('State Transitions', () => {
    it('starts in idle state', () => {
      expect(getState(actor)).toBe('idle')
    })

    it('transitions idle → sending on SEND', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      expect(getState(actor)).toBe('sending')
    })

    it('transitions sending → streaming on STREAM_START', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      expect(getState(actor)).toBe('streaming')
    })

    it('transitions streaming → complete on COMPLETE', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })
      expect(getState(actor)).toBe('complete')
    })

    it('transitions streaming → error on ERROR', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'ERROR', error: new Error('Test error') })
      expect(getState(actor)).toBe('error')
    })

    // ISS-20260424-001 TASK-002 — cold-start Pi failures must transition idle → error
    // so the launchpad guard can bail out and the error banner can render.
    it('transitions idle → error on ERROR (ISS-20260424-001 cold-start)', () => {
      // Actor starts in idle (confirmed by 'starts in idle state' test above).
      expect(getState(actor)).toBe('idle')
      actor.send({ type: 'ERROR', error: new Error('Pi cold-start failure') })
      expect(getState(actor)).toBe('error')
    })

    it('stores error on idle → error transition (ISS-20260424-001)', () => {
      actor.send({ type: 'ERROR', error: new Error('Pi cold-start failure') })
      expect(getContext(actor).error?.message).toBe('Pi cold-start failure')
    })

    // Regression lock: sending → error transition must still work (not broken by new idle handler).
    it('REGRESSION: transitions sending → error on ERROR (preserved)', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      expect(getState(actor)).toBe('sending')
      actor.send({ type: 'ERROR', error: new Error('Mid-send error') })
      expect(getState(actor)).toBe('error')
      expect(getContext(actor).error?.message).toBe('Mid-send error')
    })

    // Regression lock: streaming → error transition must still work.
    it('REGRESSION: transitions streaming → error on ERROR (preserved)', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      expect(getState(actor)).toBe('streaming')
      actor.send({ type: 'ERROR', error: new Error('Mid-stream error') })
      expect(getState(actor)).toBe('error')
      expect(getContext(actor).error?.message).toBe('Mid-stream error')
    })

    it('transitions complete → sending on SEND (new message)', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })
      actor.send({ type: 'SEND', prompt: 'Follow-up' })
      expect(getState(actor)).toBe('sending')
    })

    it('transitions error → sending on SEND (retry)', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'ERROR', error: new Error('Test error') })
      actor.send({ type: 'SEND', prompt: 'Retry' })
      expect(getState(actor)).toBe('sending')
    })

    it('transitions complete → idle on RESET', () => {
      // Note: RESET is only valid from complete/error states, not from streaming
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })
      actor.send({ type: 'RESET' })
      expect(getState(actor)).toBe('idle')
    })
  })

  // ---------------------------------------------------------------------------
  // Context Management (9 tests)
  // ---------------------------------------------------------------------------

  describe('Context Management', () => {
    it('adds user message to context on SEND', () => {
      actor.send({ type: 'SEND', prompt: 'Hello world' })

      const messages = getContext(actor).messages
      expect(messages).toHaveLength(1)
      expect(messages[0].role).toBe('user')
      expect(messages[0].content).toBe('Hello world')
    })

    it('adds assistant message on STREAM_START', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

      const messages = getContext(actor).messages
      expect(messages).toHaveLength(2)
      expect(messages[1].role).toBe('assistant')
      expect(messages[1].id).toBe('msg_1')
      expect(messages[1].isStreaming).toBe(true)
    })

    it('accumulates content on CHUNK', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'Hello ' })
      actor.send({ type: 'CHUNK', text: 'world!' })

      const lastMsg = getLastMessage(actor)
      expect(lastMsg?.content).toBe('Hello world!')
    })

    it('adds spacing when chunk starts new sentence after punctuation', () => {
      // SDK may stream "sentence." and "Next" as separate chunks without space
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'First sentence.' })
      actor.send({ type: 'CHUNK', text: 'Second sentence.' })

      const lastMsg = getLastMessage(actor)
      expect(lastMsg?.content).toBe('First sentence. Second sentence.')
    })

    it('does not add extra spacing for normal word boundaries', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'word' })
      actor.send({ type: 'CHUNK', text: 'continuation' })

      const lastMsg = getLastMessage(actor)
      expect(lastMsg?.content).toBe('wordcontinuation')
    })

    it('accumulates thinking on THINKING', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'THINKING', text: 'Let me ' })
      actor.send({ type: 'THINKING', text: 'think...' })

      expect(getContext(actor).currentThinking).toBe('Let me think...')
    })

    it('tracks tool uses on TOOL_START', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })

      const toolUses = getContext(actor).toolUses
      expect(toolUses).toHaveLength(1)
      expect(toolUses[0].name).toBe('Read')
      expect(toolUses[0].status).toBe('running')
    })

    it('updates tool status on TOOL_COMPLETE', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'TOOL_START',
        toolId: 'tool_1',
        name: 'Read',
        input: { path: '/test.txt' },
      })
      actor.send({
        type: 'TOOL_COMPLETE',
        toolId: 'tool_1',
        result: 'file contents',
        isError: false,
      })

      const toolUses = getContext(actor).toolUses
      expect(toolUses[0].status).toBe('complete')
      expect(toolUses[0].result).toBe('file contents')
    })

    it('stores session info on COMPLETE', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_abc123',
        costUsd: 0.05,
        tokenCount: 500,
        inputTokens: 0,
        durationMs: 1000,
      })

      const session = getContext(actor).session
      expect(session?.id).toBe('ses_abc123')
      expect(session?.costUsd).toBe(0.05)
      expect(session?.tokenCount).toBe(500)
    })

    it('stores error on ERROR', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'ERROR', error: new Error('Network failure') })

      expect(getContext(actor).error?.message).toBe('Network failure')
    })

    it('resets context on RESET', () => {
      // Must go through complete state first (RESET not valid from streaming)
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'Response' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      expect(ctx.messages).toHaveLength(0)
      expect(ctx.currentMessage).toBe('')
      expect(ctx.toolUses).toHaveLength(0)
    })
  })
})

// =============================================================================
// Phase 1: Session Continuity Tests (NEW - Expected to FAIL before fix)
// =============================================================================

describe('Session Continuity (Bug 1 Fix)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  it('preserves session ID in context after COMPLETE', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_abc123',
      costUsd: 0,
      tokenCount: 0,
      inputTokens: 0,
      durationMs: 100,
    })

    const session = getContext(actor).session
    expect(session?.id).toBe('ses_abc123')
  })

  it('session persists across multiple SEND cycles', () => {
    // First message cycle
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_first',
      costUsd: 0,
      tokenCount: 0,
      inputTokens: 0,
      durationMs: 100,
    })

    // Second message - session should still be accessible
    actor.send({ type: 'SEND', prompt: 'Follow-up' })

    // Session from first cycle should still be in context
    // (Note: second COMPLETE will update it, but session persists across SEND)
    const session = getContext(actor).session
    expect(session?.id).toBe('ses_first')
  })

  it('session clears on RESET', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_abc123',
      costUsd: 0,
      tokenCount: 0,
      inputTokens: 0,
      durationMs: 100,
    })
    actor.send({ type: 'RESET' })

    expect(getContext(actor).session).toBeNull()
  })

  it('handles null session gracefully (first message)', () => {
    // Before any COMPLETE, session should be null
    expect(getContext(actor).session).toBeNull()

    actor.send({ type: 'SEND', prompt: 'first message' })
    // Still null in sending state before COMPLETE
    expect(getContext(actor).session).toBeNull()
  })
})

// =============================================================================
// Phase 2: Tool Blocks Tests (NEW - Expected to FAIL before fix)
// =============================================================================

describe('Tool Use Attachment to Messages (Bug 2 Fix)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  it('initializes toolUses as empty array on STREAM_START', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses).toEqual([])
  })

  it('attaches tool use to current assistant message on TOOL_START', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({
      type: 'TOOL_START',
      toolId: 'tool_1',
      name: 'Read',
      input: { path: '/foo' },
    })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses).toHaveLength(1)
    expect(lastMsg?.toolUses?.[0]).toMatchObject({
      id: 'tool_1',
      name: 'Read',
      status: 'running',
    })
  })

  it('handles multiple sequential tool uses', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: {} })
    actor.send({ type: 'TOOL_COMPLETE', toolId: 'tool_1', result: 'ok', isError: false })
    actor.send({ type: 'TOOL_START', toolId: 'tool_2', name: 'Write', input: {} })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses).toHaveLength(2)
  })

  it('handles parallel tool uses (multiple TOOL_START before TOOL_COMPLETE)', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: {} })
    actor.send({ type: 'TOOL_START', toolId: 'tool_2', name: 'Grep', input: {} })
    actor.send({ type: 'TOOL_START', toolId: 'tool_3', name: 'Glob', input: {} })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses).toHaveLength(3)
  })

  it('updates tool status to complete on TOOL_COMPLETE', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: {} })
    actor.send({ type: 'TOOL_COMPLETE', toolId: 'tool_1', result: 'ok', isError: false })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses?.[0].status).toBe('complete')
  })

  it('updates tool status to error when isError=true', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: {} })
    actor.send({ type: 'TOOL_COMPLETE', toolId: 'tool_1', result: 'failed', isError: true })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses?.[0].status).toBe('error')
  })

  it('preserves other tools when one completes', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: {} })
    actor.send({ type: 'TOOL_START', toolId: 'tool_2', name: 'Grep', input: {} })
    actor.send({ type: 'TOOL_COMPLETE', toolId: 'tool_1', result: 'ok', isError: false })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses).toHaveLength(2)
    expect(lastMsg?.toolUses?.[0].status).toBe('complete')
    expect(lastMsg?.toolUses?.[1].status).toBe('running')
  })

  it('logs warning in dev mode when TOOL_COMPLETE references unknown toolId', () => {
    // Capture console.warn calls
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    // No TOOL_START for 'unknown_tool'
    actor.send({ type: 'TOOL_COMPLETE', toolId: 'unknown_tool', result: 'ok', isError: false })

    expect(warnSpy).toHaveBeenCalledWith(
      '[WARN] [streamingMachine] TOOL_COMPLETE for unknown tool: unknown_tool'
    )

    warnSpy.mockRestore()
  })

  it('does not modify toolUses when TOOL_COMPLETE references unknown toolId', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: {} })
    // Complete an unknown tool
    actor.send({ type: 'TOOL_COMPLETE', toolId: 'unknown_tool', result: 'ok', isError: false })

    // Original tool should still be running
    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses).toHaveLength(1)
    expect(lastMsg?.toolUses?.[0].id).toBe('tool_1')
    expect(lastMsg?.toolUses?.[0].status).toBe('running')
  })
})

// =============================================================================
// Phase 3: Thinking Block Tests (NEW - Expected to FAIL before fix)
// =============================================================================

describe('Thinking State Attachment to Messages (Bug 3 Fix)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  it('initializes isThinking as false on STREAM_START', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.isThinking).toBe(false)
  })

  it('initializes thinkingContent as empty string on STREAM_START', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.thinkingContent).toBe('')
  })

  it('sets isThinking=true on first THINKING event', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Let me think...' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.isThinking).toBe(true)
    expect(lastMsg?.thinkingContent).toBe('Let me think...')
  })

  it('accumulates thinkingContent on multiple THINKING events', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Step 1: ' })
    actor.send({ type: 'THINKING', text: 'Analyze. ' })
    actor.send({ type: 'THINKING', text: 'Step 2: Solve.' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.thinkingContent).toBe('Step 1: Analyze. Step 2: Solve.')
  })

  it('sets isThinking=false on first CHUNK', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Let me think...' })
    actor.send({ type: 'CHUNK', text: 'Here is my response' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.isThinking).toBe(false)
    // thinkingContent should be preserved for history
    expect(lastMsg?.thinkingContent).toBe('Let me think...')
  })

  it('ensures isThinking=false after COMPLETE', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Thinking...' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_1',
      costUsd: 0,
      tokenCount: 0,
      inputTokens: 0,
      durationMs: 100,
    })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.isThinking).toBe(false)
  })

  it('handles CHUNK without prior THINKING (no thinking phase)', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    // No THINKING event, go straight to CHUNK
    actor.send({ type: 'CHUNK', text: 'Direct response' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.isThinking).toBe(false)
    expect(lastMsg?.content).toBe('Direct response')
  })

  it('preserves thinkingContent for message history after COMPLETE', () => {
    actor.send({ type: 'SEND', prompt: 'test' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Deep analysis...' })
    actor.send({ type: 'CHUNK', text: 'Response' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_1',
      costUsd: 0,
      tokenCount: 0,
      inputTokens: 0,
      durationMs: 100,
    })

    const lastMsg = getLastMessage(actor)
    // thinkingContent should be preserved even after completion
    expect(lastMsg?.thinkingContent).toBe('Deep analysis...')
  })
})

// =============================================================================
// Phase 4: Cancel State Tests (Epic 3 - ActivityIndicator)
// =============================================================================

describe('Cancel State (Epic 3)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  it('transitions streaming → cancelled on CANCEL', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'CANCEL' })
    expect(getState(actor)).toBe('cancelled')
  })

  it('marks running tools as cancelled on CANCEL', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: {} })
    actor.send({ type: 'TOOL_START', toolId: 'tool_2', name: 'Write', input: {} })
    actor.send({ type: 'TOOL_COMPLETE', toolId: 'tool_1', result: 'ok', isError: false })
    actor.send({ type: 'CANCEL' })

    const toolUses = getContext(actor).toolUses
    expect(toolUses[0].status).toBe('complete') // already completed
    expect(toolUses[1].status).toBe('cancelled') // was running
  })

  it('marks running tools in message.toolUses as cancelled', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'TOOL_START', toolId: 'tool_1', name: 'Read', input: {} })
    actor.send({ type: 'CANCEL' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.toolUses?.[0].status).toBe('cancelled')
  })

  it('sets isStreaming=false on CANCEL', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'CANCEL' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.isStreaming).toBe(false)
  })

  it('clears requestId on CANCEL', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'CANCEL' })

    expect(getContext(actor).requestId).toBeNull()
  })

  it('transitions cancelled → sending on SEND', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'CANCEL' })
    actor.send({ type: 'SEND', prompt: 'Retry' })
    expect(getState(actor)).toBe('sending')
  })

  it('transitions cancelled → idle on RESET', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'CANCEL' })
    actor.send({ type: 'RESET' })
    expect(getState(actor)).toBe('idle')
    expect(getContext(actor).messages).toHaveLength(0)
  })

  it('preserves completed content up to cancel point', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'CHUNK', text: 'Partial response...' })
    actor.send({ type: 'CANCEL' })

    const lastMsg = getLastMessage(actor)
    expect(lastMsg?.content).toBe('Partial response...')
  })
})

// =============================================================================
// Phase 5: SDK Session ID Management (TDD - Expected to FAIL)
// =============================================================================

describe('SDK Session ID Management (Epic 5)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // ---------------------------------------------------------------------------
  // Context Interface Tests
  // ---------------------------------------------------------------------------

  describe('Context Interface', () => {
    it('initializes sdkSessionId as null', () => {
      // sdkSessionId should be a new field in StreamingContext
      // initialized to null for new conversations
      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBeNull()
    })

    it('SET_SDK_SESSION_ID updates sdkSessionId in idle state', () => {
      // The SET_SDK_SESSION_ID event should set the sdkSessionId
      // This is used when loading an existing session from the database
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_from_db' })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('ses_from_db')
    })

    it('SET_SDK_SESSION_ID updates sdkSessionId in complete state', () => {
      // After a conversation completes, we should still be able to set sdkSessionId
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_override' })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('ses_override')
    })

    it('SET_SDK_SESSION_ID ignored in sending state', () => {
      // Should only be valid in idle/complete states
      // Setting during active conversation could cause race conditions
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // Should be ignored - we're in sending state
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_bad_timing' })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBeNull()
    })

    it('SET_SDK_SESSION_ID ignored in streaming state', () => {
      // Should only be valid in idle/complete states
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })

      // Should be ignored - we're in streaming state
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_bad_timing' })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // Persistence Tests
  // ---------------------------------------------------------------------------

  describe('Persistence', () => {
    it('sdkSessionId persists across SEND event', () => {
      // Once set, sdkSessionId should not be cleared by SEND
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_persistent' })
      actor.send({ type: 'SEND', prompt: 'Hello' })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('ses_persistent')
    })

    it('sdkSessionId persists through full SEND/COMPLETE cycle', () => {
      // The sdkSessionId should survive the entire message lifecycle
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_persistent' })
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'Response' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123', // COMPLETE also has sessionId
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('ses_persistent')
    })

    it('sdkSessionId persists across multiple message cycles', () => {
      // Multi-turn conversation should maintain the same sdkSessionId
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_multi_turn' })

      // First turn
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      // Second turn
      actor.send({ type: 'SEND', prompt: 'Follow-up' })
      actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_456',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('ses_multi_turn')
    })
  })

  // ---------------------------------------------------------------------------
  // Capture from COMPLETE Tests
  // ---------------------------------------------------------------------------

  describe('Neutral runtime identity from COMPLETE', () => {
    it('keeps compatibility sessionId out of sdkSessionId and stores the real runtimeSessionId', () => {
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'conv_compat_123',
        runtimeSessionId: 'pi_runtime_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      const ctx = getContext(actor)
      expect(ctx.session?.id).toBe('conv_compat_123')
      expect(ctx.sdkSessionId).toBeNull()
      expect(ctx.runtimeSessionId).toBe('pi_runtime_123')
    })

    it('preserves the prior real runtimeSessionId when cache reuse omits it', () => {
      actor.send({ type: 'SEND', prompt: 'First' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'conv_compat_123',
        runtimeSessionId: 'pi_runtime_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      actor.send({ type: 'SEND', prompt: 'Second' })
      actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'conv_compat_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      expect(getContext(actor).runtimeSessionId).toBe('pi_runtime_123')
      expect(getContext(actor).sdkSessionId).toBeNull()
    })
  })

  describe('Legacy SDK identity compatibility', () => {
    it('preserves a pre-loaded sdkSessionId across COMPLETE', () => {
      // Old database and warm-state aliases remain readable, but COMPLETE
      // never derives a fresh legacy identity from compatibility sessionId.
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_from_db' })

      actor.send({ type: 'SEND', prompt: 'Resuming conversation' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_from_sdk', // SDK might return different ID
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('ses_from_db')
    })

    it('does not derive sdkSessionId from an empty compatibility sessionId', () => {
      actor.send({ type: 'SEND', prompt: 'First message' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: '', // Empty string from SDK (edge case)
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      expect(getContext(actor).sdkSessionId).toBeNull()

      // Second message cycle
      actor.send({ type: 'SEND', prompt: 'Second message' })
      actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_second', // SDK returns a real session ID this time
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBeNull()
    })

    it('keeps a null sdkSessionId null after COMPLETE', () => {
      expect(getContext(actor).sdkSessionId).toBeNull() // Starts as null

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_captured',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      expect(getContext(actor).sdkSessionId).toBeNull()
    })

    it('pre-loaded sdkSessionId survives full message lifecycle', () => {
      // Comprehensive test: pre-load, send, stream, complete - sdkSessionId persists
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_preloaded_from_db' })
      expect(getContext(actor).sdkSessionId).toBe('ses_preloaded_from_db')

      // Full message cycle
      actor.send({ type: 'SEND', prompt: 'Message 1' })
      expect(getContext(actor).sdkSessionId).toBe('ses_preloaded_from_db') // After SEND

      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      expect(getContext(actor).sdkSessionId).toBe('ses_preloaded_from_db') // During streaming

      actor.send({ type: 'CHUNK', text: 'Response content' })
      expect(getContext(actor).sdkSessionId).toBe('ses_preloaded_from_db') // During chunks

      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_different_from_sdk', // SDK returns different ID
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      // Must preserve pre-loaded value, NOT the COMPLETE sessionId
      expect(getContext(actor).sdkSessionId).toBe('ses_preloaded_from_db')
    })
  })

  // ---------------------------------------------------------------------------
  // Reset Test (Updated in Task 05)
  // ---------------------------------------------------------------------------
  // NOTE: Previous behavior cleared sdkSessionId on RESET.
  // Task 05 changed this: RESET now PRESERVES session-level state
  // (conversationId, sdkSessionId) while clearing transient state.
  // This allows clearing conversation UI state without losing session identity.

  describe('Reset', () => {
    it('RESET preserves sdkSessionId (Task 05 fix)', () => {
      // Set SDK session ID and complete a conversation
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_old' })
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      // Reset should preserve session-level state
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      // Task 05: sdkSessionId is now PRESERVED, not cleared
      expect(ctx.sdkSessionId).toBe('ses_old')
    })
  })
})

// =============================================================================
// Phase 6: LOAD_MESSAGES Cross-Session Isolation (Task 01)
// =============================================================================

describe('LOAD_MESSAGES Cross-Session Isolation (Task 01)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // Helper to simulate a completed session with transient state
  function simulateCompletedSessionWithTransientState() {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Let me think about this...' })
    actor.send({ type: 'CHUNK', text: 'Here is my response' })
    actor.send({
      type: 'TOOL_START',
      toolId: 'tool_1',
      name: 'Read',
      input: { path: '/test.txt' },
    })
    actor.send({
      type: 'TOOL_COMPLETE',
      toolId: 'tool_1',
      result: 'file contents',
      isError: false,
    })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_session1',
      costUsd: 0.05,
      tokenCount: 500,
      inputTokens: 0,
      durationMs: 1000,
    })
  }

  // ---------------------------------------------------------------------------
  // Transient State Clearing Tests
  // ---------------------------------------------------------------------------

  describe('Transient State Clearing', () => {
    it('LOAD_MESSAGES clears toolUses from previous session', () => {
      // Simulate a session with tool uses
      simulateCompletedSessionWithTransientState()

      // Verify transient state exists before loading new messages
      expect(getContext(actor).toolUses.length).toBeGreaterThan(0)

      // Load messages from a different session
      const newSessionMessages: ChatMessage[] = [
        {
          id: 'user_new_1',
          role: 'user',
          content: 'New session message',
          timestamp: Date.now(),
        },
      ]
      actor.send({ type: 'LOAD_MESSAGES', messages: newSessionMessages })

      // toolUses should be cleared - no cross-session contamination
      const ctx = getContext(actor)
      expect(ctx.toolUses).toHaveLength(0)
    })

    it('LOAD_MESSAGES clears currentMessage from previous session', () => {
      // Test that LOAD_MESSAGES explicitly clears currentMessage
      // even though it may already be empty after COMPLETE
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'Response content' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      // Load messages from a different session
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_new',
            role: 'user',
            content: 'Different session',
            timestamp: Date.now(),
          },
        ],
      })

      // currentMessage should be cleared (defensive - ensures clean state)
      expect(getContext(actor).currentMessage).toBe('')
    })

    it('LOAD_MESSAGES clears currentThinking from previous session', () => {
      // Test that LOAD_MESSAGES explicitly clears currentThinking
      // even though it may already be empty after typical COMPLETE flow
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'THINKING', text: 'Previous session thinking...' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      // Load messages from a different session
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_new',
            role: 'user',
            content: 'Different session',
            timestamp: Date.now(),
          },
        ],
      })

      // currentThinking should be cleared (defensive - ensures clean state)
      expect(getContext(actor).currentThinking).toBe('')
    })

    it('LOAD_MESSAGES clears requestId from previous session', () => {
      // Note: requestId is typically cleared on COMPLETE, but we should ensure
      // LOAD_MESSAGES also clears it for safety
      simulateCompletedSessionWithTransientState()

      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_new',
            role: 'user',
            content: 'Different session',
            timestamp: Date.now(),
          },
        ],
      })

      expect(getContext(actor).requestId).toBeNull()
    })

    it('LOAD_MESSAGES clears error from previous session', () => {
      // Simulate an error state then transition to complete or idle
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'ERROR', error: new Error('Previous session error') })

      // Now send from error state to get to a state where LOAD_MESSAGES works
      actor.send({ type: 'SEND', prompt: 'Retry' })
      actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      // Load new session messages
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_new',
            role: 'user',
            content: 'Different session',
            timestamp: Date.now(),
          },
        ],
      })

      // error should be cleared
      expect(getContext(actor).error).toBeNull()
    })

    it('LOAD_MESSAGES resets retryAttempt to 0', () => {
      // Simulate error state with retry, then stay in error state
      // Note: retryAttempt is reset on successful STREAM_START (resetRetry action),
      // but we want to ensure LOAD_MESSAGES also resets it for safety
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'ERROR', error: new Error('Error 1') })

      // Use RETRY which increments retryAttempt, then error again
      actor.send({ type: 'RETRY' }) // -> sending, retryAttempt = 1
      actor.send({ type: 'ERROR', error: new Error('Error 2') }) // -> error

      // Verify retryAttempt > 0
      expect(getContext(actor).retryAttempt).toBeGreaterThan(0)

      // Now recover and complete
      actor.send({ type: 'SEND', prompt: 'Recover' })
      actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      // Load new session messages - retryAttempt should be explicitly reset
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_new',
            role: 'user',
            content: 'Different session',
            timestamp: Date.now(),
          },
        ],
      })

      // retryAttempt should be reset (defensive reset)
      expect(getContext(actor).retryAttempt).toBe(0)
    })
  })

  // ---------------------------------------------------------------------------
  // Session-Level State Preservation Tests
  // ---------------------------------------------------------------------------

  describe('Session-Level State Preservation', () => {
    it('LOAD_MESSAGES preserves conversationId', () => {
      // Set conversation ID
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_abc123' })

      // Load messages
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_1',
            role: 'user',
            content: 'Message',
            timestamp: Date.now(),
          },
        ],
      })

      // conversationId should be preserved
      expect(getContext(actor).conversationId).toBe('conv_abc123')
    })

    it('LOAD_MESSAGES preserves sdkSessionId', () => {
      // Set SDK session ID
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'ses_sdk_xyz' })

      // Load messages
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_1',
            role: 'user',
            content: 'Message',
            timestamp: Date.now(),
          },
        ],
      })

      // sdkSessionId should be preserved
      expect(getContext(actor).sdkSessionId).toBe('ses_sdk_xyz')
    })

    it('LOAD_MESSAGES preserves session info (cost tracking)', () => {
      // Simulate completed session with cost info
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.05,
        tokenCount: 500,
        inputTokens: 0,
        durationMs: 1000,
      })

      // Verify session info exists
      expect(getContext(actor).session).not.toBeNull()

      // Load additional messages (simulating session restoration)
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_1',
            role: 'user',
            content: 'Hello',
            timestamp: Date.now() - 1000,
          },
          {
            id: 'msg_1',
            role: 'assistant',
            content: 'Response',
            timestamp: Date.now(),
          },
        ],
      })

      // session info should be preserved for cost tracking continuity
      expect(getContext(actor).session).not.toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // Complete Isolation Scenario Tests
  // ---------------------------------------------------------------------------

  describe('Complete Isolation Scenarios', () => {
    it('switching sessions clears all transient state but preserves session IDs', () => {
      // Set up first session
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_session1' })
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk_session1' })
      simulateCompletedSessionWithTransientState()

      // Capture state before switch - toolUses should persist (the bug!)
      const beforeSwitch = getContext(actor)
      expect(beforeSwitch.toolUses.length).toBeGreaterThan(0)
      // Note: currentThinking is typically empty after COMPLETE, so we check toolUses

      // Switch to second session:
      // 1. First LOAD_MESSAGES (transitions to idle and clears transient state)
      // 2. Then set new session IDs (only valid in idle state)
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_session2',
            role: 'user',
            content: 'Session 2 message',
            timestamp: Date.now(),
          },
        ],
      })
      // Now we're in idle state, set the new session IDs
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_session2' })
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk_session2' })

      // Verify transient state is cleared
      const afterSwitch = getContext(actor)
      expect(afterSwitch.toolUses).toHaveLength(0)
      expect(afterSwitch.currentMessage).toBe('')
      expect(afterSwitch.currentThinking).toBe('')
      expect(afterSwitch.error).toBeNull()

      // Verify session IDs are updated (from SET_* events after LOAD_MESSAGES)
      expect(afterSwitch.conversationId).toBe('conv_session2')
      expect(afterSwitch.sdkSessionId).toBe('sdk_session2')

      // Verify messages are from new session
      expect(afterSwitch.messages).toHaveLength(1)
      expect(afterSwitch.messages[0].content).toBe('Session 2 message')
    })

    it('LOAD_MESSAGES in idle state clears transient state from any prior activity', () => {
      // Go through a complete cycle leaving transient state
      simulateCompletedSessionWithTransientState()

      // Reset to idle
      actor.send({ type: 'RESET' })
      expect(getState(actor)).toBe('idle')

      // Set up for new session
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_new' })

      // But first simulate some leftover state that RESET might not clear
      // (This is a pathological case - RESET should clear everything, but
      // LOAD_MESSAGES should also ensure clean slate)

      // Load new messages
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_fresh',
            role: 'user',
            content: 'Fresh session',
            timestamp: Date.now(),
          },
        ],
      })

      const ctx = getContext(actor)
      expect(ctx.toolUses).toHaveLength(0)
      expect(ctx.currentMessage).toBe('')
      expect(ctx.currentThinking).toBe('')
      expect(ctx.error).toBeNull()
    })

    it('LOAD_MESSAGES from complete state transitions to idle with clean transient state', () => {
      // Complete a session
      simulateCompletedSessionWithTransientState()
      expect(getState(actor)).toBe('complete')

      // Load messages for different session
      actor.send({
        type: 'LOAD_MESSAGES',
        messages: [
          {
            id: 'user_other',
            role: 'user',
            content: 'Other session',
            timestamp: Date.now(),
          },
        ],
      })

      // Should transition to idle
      expect(getState(actor)).toBe('idle')

      // Should have clean transient state
      const ctx = getContext(actor)
      expect(ctx.toolUses).toHaveLength(0)
      expect(ctx.currentMessage).toBe('')
      expect(ctx.currentThinking).toBe('')
    })
  })
})

// =============================================================================
// Phase 7: RESET Session-Level State Preservation (Task 05)
// =============================================================================

describe('RESET Session-Level State Preservation (Task 05)', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  // Helper to simulate a complete conversation cycle
  function simulateCompletedConversation() {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({ type: 'THINKING', text: 'Let me think...' })
    actor.send({ type: 'CHUNK', text: 'Here is my response' })
    actor.send({
      type: 'TOOL_START',
      toolId: 'tool_1',
      name: 'Read',
      input: { path: '/test.txt' },
    })
    actor.send({
      type: 'TOOL_COMPLETE',
      toolId: 'tool_1',
      result: 'file contents',
      isError: false,
    })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'end_turn',
      sessionId: 'ses_123',
      costUsd: 0.05,
      tokenCount: 500,
      inputTokens: 0,
      durationMs: 1000,
    })
  }

  // ---------------------------------------------------------------------------
  // Session ID Preservation Tests
  // ---------------------------------------------------------------------------

  describe('Session ID Preservation', () => {
    it('RESET preserves conversationId', () => {
      // Set conversation ID and complete a conversation
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_abc123' })
      simulateCompletedConversation()

      // Verify conversationId exists before RESET
      expect(getContext(actor).conversationId).toBe('conv_abc123')

      // RESET should preserve conversationId
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_abc123')
    })

    it('RESET preserves sdkSessionId', () => {
      // Set SDK session ID and complete a conversation
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk_xyz789' })
      simulateCompletedConversation()

      // Verify sdkSessionId exists before RESET
      expect(getContext(actor).sdkSessionId).toBe('sdk_xyz789')

      // RESET should preserve sdkSessionId
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('sdk_xyz789')
    })

    it('RESET preserves both conversationId and sdkSessionId together', () => {
      // Set both IDs
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_multi' })
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk_multi' })
      simulateCompletedConversation()

      // RESET
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_multi')
      expect(ctx.sdkSessionId).toBe('sdk_multi')
    })
  })

  // ---------------------------------------------------------------------------
  // Transient State Clearing Tests
  // ---------------------------------------------------------------------------

  describe('Transient State Clearing', () => {
    it('RESET clears messages', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      simulateCompletedConversation()

      // Verify messages exist before RESET
      expect(getContext(actor).messages.length).toBeGreaterThan(0)

      actor.send({ type: 'RESET' })

      expect(getContext(actor).messages).toHaveLength(0)
    })

    it('RESET clears toolUses', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      simulateCompletedConversation()

      // Verify toolUses exist before RESET
      expect(getContext(actor).toolUses.length).toBeGreaterThan(0)

      actor.send({ type: 'RESET' })

      expect(getContext(actor).toolUses).toHaveLength(0)
    })

    it('RESET clears currentMessage', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'Partial response' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      actor.send({ type: 'RESET' })

      expect(getContext(actor).currentMessage).toBe('')
    })

    it('RESET clears currentThinking', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'THINKING', text: 'Thinking content...' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      actor.send({ type: 'RESET' })

      expect(getContext(actor).currentThinking).toBe('')
    })

    it('RESET clears error', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'ERROR', error: new Error('Test error') })

      // From error state, can RESET
      actor.send({ type: 'RESET' })

      expect(getContext(actor).error).toBeNull()
    })

    it('RESET clears session info', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      simulateCompletedConversation()

      // Verify session info exists before RESET
      expect(getContext(actor).session).not.toBeNull()

      actor.send({ type: 'RESET' })

      expect(getContext(actor).session).toBeNull()
    })

    it('RESET resets retryAttempt to 0', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'ERROR', error: new Error('Error 1') })
      actor.send({ type: 'RETRY' }) // increments retryAttempt
      actor.send({ type: 'STREAM_START', requestId: 'req_2', messageId: 'msg_2' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      actor.send({ type: 'RESET' })

      expect(getContext(actor).retryAttempt).toBe(0)
    })

    it('RESET clears requestId', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      simulateCompletedConversation()

      actor.send({ type: 'RESET' })

      expect(getContext(actor).requestId).toBeNull()
    })

    it('RESET clears pendingUserMessage', () => {
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_123' })
      // Pending message is set during SEND, cleared during STREAM_START
      // After complete, it should be null anyway, but verify RESET clears it
      simulateCompletedConversation()

      actor.send({ type: 'RESET' })

      expect(getContext(actor).pendingUserMessage).toBeNull()
    })
  })

  // ---------------------------------------------------------------------------
  // Complete Scenario Tests
  // ---------------------------------------------------------------------------

  describe('Complete Scenarios', () => {
    it('RESET preserves session IDs while clearing all transient state', () => {
      // Set up session with all possible state
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_full' })
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk_full' })
      simulateCompletedConversation()

      // RESET
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)

      // Session IDs preserved
      expect(ctx.conversationId).toBe('conv_full')
      expect(ctx.sdkSessionId).toBe('sdk_full')

      // Transient state cleared
      expect(ctx.messages).toHaveLength(0)
      expect(ctx.toolUses).toHaveLength(0)
      expect(ctx.currentMessage).toBe('')
      expect(ctx.currentThinking).toBe('')
      expect(ctx.error).toBeNull()
      expect(ctx.session).toBeNull()
      expect(ctx.retryAttempt).toBe(0)
      expect(ctx.requestId).toBeNull()
      expect(ctx.pendingUserMessage).toBeNull()
    })

    it('RESET from cancelled state preserves session IDs', () => {
      // Set session IDs
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_cancel' })
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk_cancel' })

      // Start streaming then cancel
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'Partial' })
      actor.send({ type: 'CANCEL' })

      // RESET from cancelled state
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_cancel')
      expect(ctx.sdkSessionId).toBe('sdk_cancel')
      expect(ctx.messages).toHaveLength(0)
    })

    it('RESET from error state preserves session IDs', () => {
      // Set session IDs
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_error' })
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk_error' })

      // Trigger error
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'ERROR', error: new Error('Network error') })

      // RESET from error state
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_error')
      expect(ctx.sdkSessionId).toBe('sdk_error')
      expect(ctx.error).toBeNull()
    })

    it('multiple RESETs preserve session IDs', () => {
      // Set session IDs
      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_multi_reset' })
      actor.send({ type: 'SET_SDK_SESSION_ID', sdkSessionId: 'sdk_multi_reset' })
      simulateCompletedConversation()

      // Multiple RESETs
      actor.send({ type: 'RESET' })
      simulateCompletedConversation()
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_multi_reset')
      expect(ctx.sdkSessionId).toBe('sdk_multi_reset')
    })
  })
})

// =============================================================================
// Phase 8: Actor Input Parameter Support (Task 06)
// =============================================================================
// The XState v5 input API allows passing initial values to the machine context
// via createActor(machine, { input: { ... } }). This is how StreamingSession
// passes conversationId to the actor. However, the machine must consume this
// input via a context factory function, not a static initialContext object.

describe('Actor Input Parameter Support (Task 06)', () => {
  // ---------------------------------------------------------------------------
  // Input Parameter Tests
  // ---------------------------------------------------------------------------

  describe('Input Parameter Consumption', () => {
    it('actor starts with conversationId from input', () => {
      // CRITICAL: This is the core bug being fixed.
      // StreamingSession passes { input: { conversationId } } to createActor,
      // but the machine ignores it because context is static initialContext.
      const actor = createTestActorWithInput({ conversationId: 'conv_from_input' })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_from_input')
    })

    it('actor starts with sdkSessionId from input when provided', () => {
      // Support for pre-loading sdkSessionId from input (e.g., when resuming)
      const actor = createTestActorWithInput({ sdkSessionId: 'sdk_from_input' })

      const ctx = getContext(actor)
      expect(ctx.sdkSessionId).toBe('sdk_from_input')
    })

    it('actor starts with both conversationId and sdkSessionId from input', () => {
      const actor = createTestActorWithInput({
        conversationId: 'conv_both',
        sdkSessionId: 'sdk_both',
      })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_both')
      expect(ctx.sdkSessionId).toBe('sdk_both')
    })

    it('actor defaults to null when no input provided', () => {
      // When createActor is called without input, should use defaults
      const actor = createTestActor() // No input

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBeNull()
      expect(ctx.sdkSessionId).toBeNull()
    })

    it('actor defaults to null when empty input provided', () => {
      // Empty input object should still default to null
      const actor = createTestActorWithInput({})

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBeNull()
      expect(ctx.sdkSessionId).toBeNull()
    })

    it('actor defaults conversationId to null when only sdkSessionId in input', () => {
      const actor = createTestActorWithInput({ sdkSessionId: 'sdk_only' })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBeNull() // Not provided in input
      expect(ctx.sdkSessionId).toBe('sdk_only')
    })
  })

  // ---------------------------------------------------------------------------
  // Input Persistence Through State Transitions
  // ---------------------------------------------------------------------------

  describe('Input Persistence Through State Transitions', () => {
    it('conversationId from input persists through SEND', () => {
      const actor = createTestActorWithInput({ conversationId: 'conv_persist' })

      actor.send({ type: 'SEND', prompt: 'Hello' })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_persist')
    })

    it('conversationId from input persists through full message cycle', () => {
      const actor = createTestActorWithInput({ conversationId: 'conv_full_cycle' })

      // Full message cycle
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'Response' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })

      const ctx = getContext(actor)
      expect(ctx.conversationId).toBe('conv_full_cycle')
    })

    it('conversationId from input persists through RESET (Task 05 behavior)', () => {
      const actor = createTestActorWithInput({ conversationId: 'conv_reset' })

      // Complete a message then RESET
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({
        type: 'COMPLETE',
        stopReason: 'end_turn',
        sessionId: 'ses_123',
        costUsd: 0.01,
        tokenCount: 100,
        inputTokens: 0,
        durationMs: 500,
      })
      actor.send({ type: 'RESET' })

      const ctx = getContext(actor)
      // RESET preserves session-level state (Task 05 fix)
      expect(ctx.conversationId).toBe('conv_reset')
    })

    it('conversationId from input NOT overwritten by SET_CONVERSATION_ID', () => {
      // If conversationId was provided via input, SET_CONVERSATION_ID should update it
      // (This is the expected behavior - SET_CONVERSATION_ID is an explicit override)
      const actor = createTestActorWithInput({ conversationId: 'conv_initial' })

      actor.send({ type: 'SET_CONVERSATION_ID', conversationId: 'conv_override' })

      const ctx = getContext(actor)
      // SET_CONVERSATION_ID should work as an explicit update
      expect(ctx.conversationId).toBe('conv_override')
    })
  })

  // ---------------------------------------------------------------------------
  // Integration with StreamingSession Pattern
  // ---------------------------------------------------------------------------

  describe('StreamingSession Integration Pattern', () => {
    it('matches StreamingSession constructor usage pattern', () => {
      // This test validates the exact usage pattern in StreamingSession constructor:
      // this.actor = createActor(streamingMachine, { input: { conversationId } })
      const conversationId = 'conv_session_pattern'

      const actor = createActor(streamingMachine, {
        input: { conversationId },
      })
      actor.start()

      const ctx = actor.getSnapshot().context
      expect(ctx.conversationId).toBe(conversationId)
    })

    it('conversationId is set before any messages are sent', () => {
      // CRITICAL: The conversationId must be available in context BEFORE
      // the first SEND event, not after. This is important for persistence
      // and routing logic that may check conversationId during message sending.
      const actor = createTestActorWithInput({ conversationId: 'conv_before_send' })

      // Verify conversationId is set BEFORE sending any messages
      const ctxBefore = getContext(actor)
      expect(ctxBefore.conversationId).toBe('conv_before_send')
      expect(ctxBefore.messages).toHaveLength(0)

      // Now send a message
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // Verify conversationId is still set
      const ctxAfter = getContext(actor)
      expect(ctxAfter.conversationId).toBe('conv_before_send')
    })
  })
})

// =============================================================================
// Phase: Completion Stats (stopReason in SessionInfo)
// =============================================================================

describe('Completion Stats', () => {
  let actor: StreamingActor

  beforeEach(() => {
    actor = createTestActor()
  })

  it('stores stopReason in session on COMPLETE', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({
      type: 'COMPLETE',
      stopReason: 'max_tokens',
      sessionId: 'sess_1',
      costUsd: 0.05,
      tokenCount: 8000,
      inputTokens: 0,
      durationMs: 3000,
    })

    const ctx = actor.getSnapshot().context
    expect(ctx.session).not.toBeNull()
    expect(ctx.session!.stopReason).toBe('max_tokens')
    expect(ctx.session!.costUsd).toBe(0.05)
    expect(ctx.session!.tokenCount).toBe(8000)
    expect(ctx.session!.durationMs).toBe(3000)
  })

  it('defaults stopReason to end_turn when not provided', () => {
    actor.send({ type: 'SEND', prompt: 'Hello' })
    actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
    actor.send({
      type: 'COMPLETE',
      stopReason: undefined as unknown as string,
      sessionId: 'sess_1',
      costUsd: 0.01,
      tokenCount: 500,
      inputTokens: 0,
      durationMs: 1000,
    })

    const ctx = actor.getSnapshot().context
    expect(ctx.session!.stopReason).toBe('end_turn')
  })
})

// =============================================================================
// Phase 9: Streaming Timeout Tests (Task 12) - REMOVED
// =============================================================================
// The 5-minute streaming timeout was removed because Orion is designed for
// long-running agentic tasks that can run for hours (e.g., subagent tool calls).
// Users can cancel manually if needed. The timeout was causing false positives
// when subagents were still working.
