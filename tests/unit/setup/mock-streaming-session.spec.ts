/**
 * Mock Streaming Session Factory Tests
 *
 * Verifies the shared MockStreamingSession factory in tests/helpers/
 * provides all methods required by useStreamingSession.ts.
 *
 * Cluster 2: getActorSnapshot is not a function (~18 errors)
 *
 * Test IDs: MSS-{SEQ}
 */

import { describe, it, expect, vi } from 'vitest'
import { createMockStreamingSession } from '../../helpers/mock-streaming-session'

describe('Mock Streaming Session Factory', () => {
  it('MSS-001: factory returns an object with all required methods', () => {
    const session = createMockStreamingSession()

    // Core methods used by useStreamingSession.ts
    expect(typeof session.send).toBe('function')
    expect(typeof session.subscribe).toBe('function')
    expect(typeof session.getSnapshot).toBe('function')
    expect(typeof session.destroy).toBe('function')
    expect(typeof session.hasActiveRequest).toBe('function')
    expect(typeof session.getCurrentRequestId).toBe('function')
    expect(typeof session.cancel).toBe('function')
    expect(typeof session.retry).toBe('function')
    expect(typeof session.reset).toBe('function')
    expect(typeof session.loadMessages).toBe('function')
    expect(typeof session.setRuntimeSessionId).toBe('function')
    expect(typeof session.getRuntimeSessionId).toBe('function')
    expect(typeof session.setProjectPath).toBe('function')
    expect(typeof session.setAccessMode).toBe('function')
    expect(typeof session.restoreActivityStream).toBe('function')
  })

  it('MSS-002: getActorSnapshot returns a valid actor snapshot', () => {
    const session = createMockStreamingSession()

    // This is the method that was missing and caused ~18 errors
    expect(typeof session.getActorSnapshot).toBe('function')

    const snapshot = session.getActorSnapshot()
    expect(snapshot).toBeDefined()
    expect(snapshot.value).toBe('idle')
  })

  it('MSS-003: getActorSnapshot returns custom state when overridden', () => {
    const session = createMockStreamingSession({
      actorSnapshotValue: 'streaming',
    })

    const snapshot = session.getActorSnapshot()
    expect(snapshot.value).toBe('streaming')
  })

  it('MSS-004: subscribe calls callback with initial state', () => {
    const session = createMockStreamingSession()
    const cb = vi.fn()

    session.subscribe(cb)

    expect(cb).toHaveBeenCalledOnce()
    expect(cb).toHaveBeenCalledWith(expect.objectContaining({
      value: 'idle',
    }))
  })

  it('MSS-005: subscribe returns unsubscribe function', () => {
    const session = createMockStreamingSession()
    const unsub = session.subscribe(vi.fn())

    expect(typeof unsub).toBe('function')
  })

  it('MSS-006: restoreContextTokens is available', () => {
    const session = createMockStreamingSession()

    expect(typeof session.restoreContextTokens).toBe('function')
  })

  it('MSS-007: resetSdkSession is available', () => {
    const session = createMockStreamingSession()

    expect(typeof session.resetSdkSession).toBe('function')
  })

  it('MSS-008: sessionId and conversationId are set', () => {
    const session = createMockStreamingSession({
      sessionId: 'ses_test',
      conversationId: 'conv_test',
    })

    expect(session.sessionId).toBe('ses_test')
    expect(session.conversationId).toBe('conv_test')
  })

  it('MSS-009: default sessionId and conversationId', () => {
    const session = createMockStreamingSession()

    expect(session.sessionId).toBe('ses_mock')
    expect(session.conversationId).toBe('conv_mock')
  })
})
