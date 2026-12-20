/**
 * SessionStore Actions Tests
 * Phase 4-7: renameSession, removeSession store actions
 *
 * Test ID Convention: SS-ACT-{SEQ}
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { useSessionStore } from '@/stores/sessionStore'
import type { SessionMetadata, Session } from '@/stores/sessionStore'

const mockSessions: SessionMetadata[] = [
  {
    id: 'sess_1',
    conversationId: 'conv_1',
    displayName: 'Daily Session',
    title: 'Help me with code',
    type: 'daily',
    lastActive: '2026-01-27T10:00:00Z',
    messageCount: 5,
  },
  {
    id: 'sess_2',
    conversationId: 'conv_2',
    displayName: 'Project Session',
    type: 'project',
    lastActive: '2026-01-26T15:00:00Z',
    messageCount: 12,
  },
]

const mockActiveSession: Session = {
  ...mockSessions[0],
  messages: [],
  sdkSessionId: 'sdk_1',
}

beforeEach(() => {
  useSessionStore.setState({
    activeSession: mockActiveSession,
    recentSessions: mockSessions,
    isLoadingSession: false,
    isLoadingRecent: false,
    sessionError: null,
    activeRequests: new Map(),
  })
})

describe('sessionStore.renameSession', () => {
  // SS-ACT-001: Updates title in recentSessions
  it('SS-ACT-001: updates title in recentSessions', () => {
    useSessionStore.getState().renameSession('conv_1', 'Renamed Session')
    const sessions = useSessionStore.getState().recentSessions
    const updated = sessions.find((s) => s.conversationId === 'conv_1')
    expect(updated?.title).toBe('Renamed Session')
  })

  // SS-ACT-002: Updates activeSession title if it matches
  it('SS-ACT-002: updates activeSession title if it matches', () => {
    useSessionStore.getState().renameSession('conv_1', 'Renamed Session')
    const active = useSessionStore.getState().activeSession
    expect(active?.title).toBe('Renamed Session')
  })

  // SS-ACT-003: Does not update activeSession if different conversation
  it('SS-ACT-003: does not update activeSession for different conversationId', () => {
    useSessionStore.getState().renameSession('conv_2', 'Different')
    const active = useSessionStore.getState().activeSession
    expect(active?.title).toBe('Help me with code')
  })

  // SS-ACT-004: Does not affect other sessions in recentSessions
  it('SS-ACT-004: does not affect other sessions', () => {
    useSessionStore.getState().renameSession('conv_1', 'Renamed')
    const sessions = useSessionStore.getState().recentSessions
    const other = sessions.find((s) => s.conversationId === 'conv_2')
    expect(other?.title).toBeUndefined()
  })
})

describe('sessionStore.removeSession', () => {
  // SS-ACT-005: Removes session from recentSessions
  it('SS-ACT-005: removes session from recentSessions', () => {
    useSessionStore.getState().removeSession('conv_1')
    const sessions = useSessionStore.getState().recentSessions
    expect(sessions).toHaveLength(1)
    expect(sessions[0].conversationId).toBe('conv_2')
  })

  // SS-ACT-006: Clears activeSession if it matches
  it('SS-ACT-006: clears activeSession if it matches removed session', () => {
    useSessionStore.getState().removeSession('conv_1')
    const active = useSessionStore.getState().activeSession
    expect(active).toBeNull()
  })

  // SS-ACT-007: Does not clear activeSession if different conversation
  it('SS-ACT-007: does not clear activeSession for different conversationId', () => {
    useSessionStore.getState().removeSession('conv_2')
    const active = useSessionStore.getState().activeSession
    expect(active).not.toBeNull()
    expect(active?.conversationId).toBe('conv_1')
  })

  // SS-ACT-008: Handles removing non-existent session gracefully
  it('SS-ACT-008: handles removing non-existent session', () => {
    useSessionStore.getState().removeSession('conv_nonexistent')
    const sessions = useSessionStore.getState().recentSessions
    expect(sessions).toHaveLength(2)
  })
})
