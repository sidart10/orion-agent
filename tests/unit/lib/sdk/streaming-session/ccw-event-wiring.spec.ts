/**
 * CCW Event Wiring Tests
 *
 * Tests that the tauri-event-handlers properly forward CCW (Claude Code Workflows)
 * events from Tauri IPC to the XState streaming machine.
 *
 * Since the handlers are embedded in a complex setupTauriEventSubscription function,
 * we replicate the handler LOGIC pattern and test it in isolation:
 * - requestId filtering (events with wrong requestId are dropped)
 * - payload stripping (requestId/conversationId removed before dispatch)
 * - correct event type mapping (onOrionFlowUpdate -> CCW_FLOW_UPDATE, etc.)
 */

import { describe, it, expect, vi, type Mock } from 'vitest'

// ─── Types (mirrors tauri-event-handlers.ts) ─────────────────────────────────

interface MockEvent {
  requestId: string
  conversationId: string
  [key: string]: unknown
}

interface MockContext {
  getCurrentRequestId: () => string | null
  actor: {
    send: Mock<(...args: unknown[]) => void>
  }
}

// ─── Handler replicas (match the pattern from tauri-event-handlers.ts:600-615) ─

function createCcwHandlers(ctx: MockContext) {
  return {
    onOrionFlowUpdate: (event: MockEvent) => {
      if (event.requestId !== ctx.getCurrentRequestId()) return
      const { requestId: _r, conversationId: _c, ...payload } = event
      ctx.actor.send({ type: 'CCW_FLOW_UPDATE', ...payload })
    },
    onOrionQueueUpdate: (event: MockEvent) => {
      if (event.requestId !== ctx.getCurrentRequestId()) return
      const { requestId: _r, conversationId: _c, ...payload } = event
      ctx.actor.send({ type: 'CCW_QUEUE_UPDATE', ...payload })
    },
    onOrionLoopUpdate: (event: MockEvent) => {
      if (event.requestId !== ctx.getCurrentRequestId()) return
      const { requestId: _r, conversationId: _c, ...payload } = event
      ctx.actor.send({ type: 'CCW_LOOP_UPDATE', ...payload })
    },
  }
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('CCW Event Wiring (handler pattern)', () => {
  const ACTIVE_REQUEST_ID = 'req_abc123'
  const CONVERSATION_ID = 'conv_xyz789'

  function createMockContext(requestId: string | null = ACTIVE_REQUEST_ID): MockContext {
    return {
      getCurrentRequestId: () => requestId,
      actor: { send: vi.fn() },
    }
  }

  describe('onOrionFlowUpdate', () => {
    it('dispatches CCW_FLOW_UPDATE with payload (minus requestId/conversationId)', () => {
      const ctx = createMockContext()
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionFlowUpdate({
        requestId: ACTIVE_REQUEST_ID,
        conversationId: CONVERSATION_ID,
        status: 'running',
        nodeStates: { 'step-1': { status: 'completed' } },
        label: 'Build pipeline',
      })

      expect(ctx.actor.send).toHaveBeenCalledTimes(1)
      expect(ctx.actor.send).toHaveBeenCalledWith({
        type: 'CCW_FLOW_UPDATE',
        status: 'running',
        nodeStates: { 'step-1': { status: 'completed' } },
        label: 'Build pipeline',
      })
    })

    it('filters out events with wrong requestId', () => {
      const ctx = createMockContext()
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionFlowUpdate({
        requestId: 'req_WRONG',
        conversationId: CONVERSATION_ID,
        status: 'running',
      })

      expect(ctx.actor.send).not.toHaveBeenCalled()
    })

    it('filters out events when current requestId is null', () => {
      const ctx = createMockContext(null)
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionFlowUpdate({
        requestId: ACTIVE_REQUEST_ID,
        conversationId: CONVERSATION_ID,
        status: 'running',
      })

      expect(ctx.actor.send).not.toHaveBeenCalled()
    })
  })

  describe('onOrionQueueUpdate', () => {
    it('dispatches CCW_QUEUE_UPDATE with payload', () => {
      const ctx = createMockContext()
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionQueueUpdate({
        requestId: ACTIVE_REQUEST_ID,
        conversationId: CONVERSATION_ID,
        action: 'stateUpdate',
        state: {
          status: 'running',
          items: [
            { id: 'item-1', status: 'completed' },
            { id: 'item-2', status: 'executing' },
          ],
        },
      })

      expect(ctx.actor.send).toHaveBeenCalledTimes(1)
      expect(ctx.actor.send).toHaveBeenCalledWith({
        type: 'CCW_QUEUE_UPDATE',
        action: 'stateUpdate',
        state: {
          status: 'running',
          items: [
            { id: 'item-1', status: 'completed' },
            { id: 'item-2', status: 'executing' },
          ],
        },
      })
    })

    it('filters out events with wrong requestId', () => {
      const ctx = createMockContext()
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionQueueUpdate({
        requestId: 'req_OTHER',
        conversationId: CONVERSATION_ID,
        action: 'stateUpdate',
        state: { status: 'running' },
      })

      expect(ctx.actor.send).not.toHaveBeenCalled()
    })
  })

  describe('onOrionLoopUpdate', () => {
    it('dispatches CCW_LOOP_UPDATE with payload', () => {
      const ctx = createMockContext()
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionLoopUpdate({
        requestId: ACTIVE_REQUEST_ID,
        conversationId: CONVERSATION_ID,
        action: 'LOOP_ITERATION_START',
        status: 'running',
        currentIteration: 3,
        currentCliStep: 1,
      })

      expect(ctx.actor.send).toHaveBeenCalledTimes(1)
      expect(ctx.actor.send).toHaveBeenCalledWith({
        type: 'CCW_LOOP_UPDATE',
        action: 'LOOP_ITERATION_START',
        status: 'running',
        currentIteration: 3,
        currentCliStep: 1,
      })
    })

    it('dispatches LOOP_COMPLETED with finalStatus', () => {
      const ctx = createMockContext()
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionLoopUpdate({
        requestId: ACTIVE_REQUEST_ID,
        conversationId: CONVERSATION_ID,
        action: 'LOOP_COMPLETED',
        finalStatus: 'completed',
        totalIterations: 5,
      })

      expect(ctx.actor.send).toHaveBeenCalledWith({
        type: 'CCW_LOOP_UPDATE',
        action: 'LOOP_COMPLETED',
        finalStatus: 'completed',
        totalIterations: 5,
      })
    })

    it('filters out events with wrong requestId', () => {
      const ctx = createMockContext()
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionLoopUpdate({
        requestId: 'req_STALE',
        conversationId: CONVERSATION_ID,
        status: 'running',
        currentIteration: 1,
      })

      expect(ctx.actor.send).not.toHaveBeenCalled()
    })
  })

  describe('payload stripping', () => {
    it('never includes requestId or conversationId in dispatched event', () => {
      const ctx = createMockContext()
      const handlers = createCcwHandlers(ctx)

      handlers.onOrionFlowUpdate({
        requestId: ACTIVE_REQUEST_ID,
        conversationId: CONVERSATION_ID,
        status: 'completed',
        extra: 'data',
      })

      const dispatched = ctx.actor.send.mock.calls[0][0]
      expect(dispatched).not.toHaveProperty('requestId')
      expect(dispatched).not.toHaveProperty('conversationId')
      expect(dispatched).toHaveProperty('type', 'CCW_FLOW_UPDATE')
      expect(dispatched).toHaveProperty('status', 'completed')
      expect(dispatched).toHaveProperty('extra', 'data')
    })
  })
})
