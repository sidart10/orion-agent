/**
 * Store Reset Actions Tests
 * Vault System v1 — Phase 9: Verify each store has a reset() action
 *
 * Tests that each store exposes a reset() method that returns to initial state.
 */

import { describe, it, expect } from 'vitest'

import { useSessionStore } from '@/stores/sessionStore'
import { useCanvasStore } from '@/stores/canvasStore'
import { useLayoutStore } from '@/stores/layoutStore'
import { useProjectStore } from '@/stores/projectStore'
import { useCronStore } from '@/stores/cronStore'
import { useConnectionStore } from '@/stores/connectionStore'
import { useBillingStore } from '@/stores/billingStore'
import { useMarketplaceStore } from '@/stores/marketplaceStore'
import { useCommandCenterStore } from '@/stores/commandCenterStore'
import { useCheckpointStore } from '@/stores/checkpointStore'
import { useChatSettingsStore } from '@/stores/chatSettingsStore'
import { useTodoStore } from '@/stores/todoStore'
import { useAttachmentStore } from '@/stores/attachmentStore'
import { usePendingPromptStore } from '@/stores/pendingPromptStore'
import { useCommandStore } from '@/stores/commandStore'

describe('Store reset() actions', () => {
  it('sessionStore has reset action', () => {
    expect(typeof useSessionStore.getState().reset).toBe('function')
  })

  it('canvasStore has reset action', () => {
    expect(typeof useCanvasStore.getState().reset).toBe('function')
  })

  it('layoutStore has reset action', () => {
    expect(typeof useLayoutStore.getState().reset).toBe('function')
  })

  it('projectStore has reset action', () => {
    expect(typeof useProjectStore.getState().reset).toBe('function')
  })

  it('cronStore has reset action', () => {
    expect(typeof useCronStore.getState().reset).toBe('function')
  })

  it('connectionStore has reset action', () => {
    expect(typeof useConnectionStore.getState().reset).toBe('function')
  })

  it('billingStore has reset action', () => {
    expect(typeof useBillingStore.getState().reset).toBe('function')
  })

  it('marketplaceStore has reset action', () => {
    expect(typeof useMarketplaceStore.getState().reset).toBe('function')
  })

  it('commandCenterStore has reset action', () => {
    expect(typeof useCommandCenterStore.getState().reset).toBe('function')
  })

  it('checkpointStore has reset action', () => {
    expect(typeof useCheckpointStore.getState().reset).toBe('function')
  })

  it('chatSettingsStore has reset action', () => {
    expect(typeof useChatSettingsStore.getState().reset).toBe('function')
  })

  it('todoStore has reset action', () => {
    expect(typeof useTodoStore.getState().reset).toBe('function')
  })

  it('attachmentStore has reset action', () => {
    expect(typeof useAttachmentStore.getState().reset).toBe('function')
  })

  it('pendingPromptStore has reset action', () => {
    expect(typeof usePendingPromptStore.getState().reset).toBe('function')
  })

  it('commandStore has reset action', () => {
    expect(typeof useCommandStore.getState().reset).toBe('function')
  })

  // Verify reset restores initial values for selected stores
  it('sessionStore.reset() clears active session and recent sessions', () => {
    useSessionStore.setState({
      activeSession: { id: 'x', conversationId: 'c', displayName: 'X', type: 'adhoc', lastActive: '', messageCount: 1, messages: [] },
      recentSessions: [{ id: 'x', conversationId: 'c', displayName: 'X', type: 'adhoc', lastActive: '', messageCount: 1 }],
    })
    useSessionStore.getState().reset()
    expect(useSessionStore.getState().activeSession).toBeNull()
    expect(useSessionStore.getState().recentSessions).toEqual([])
  })

  it('cronStore.reset() clears jobs and runs', () => {
    useCronStore.setState({
      jobs: [{ id: 'j1' }] as never[],
      runs: { j1: [{ id: 'r1' }] as never[] },
      error: 'test',
    })
    useCronStore.getState().reset()
    expect(useCronStore.getState().jobs).toEqual([])
    expect(useCronStore.getState().runs).toEqual({})
    expect(useCronStore.getState().error).toBeNull()
  })

  it('connectionStore.reset() clears connections and accounts', () => {
    useConnectionStore.setState({
      connections: [{ toolkit: 'gmail' }] as never[],
      accounts: [{ id: 'a1' }] as never[],
    })
    useConnectionStore.getState().reset()
    expect(useConnectionStore.getState().connections).toEqual([])
    expect(useConnectionStore.getState().accounts).toEqual([])
  })

  it('attachmentStore.reset() clears all conversations', () => {
    useAttachmentStore.setState({
      attachmentsByConversation: { 'c1': [{ id: 'a1' }] as never[] },
      isProcessing: true,
      error: 'err',
    })
    useAttachmentStore.getState().reset()
    expect(useAttachmentStore.getState().attachmentsByConversation).toEqual({})
    expect(useAttachmentStore.getState().isProcessing).toBe(false)
    expect(useAttachmentStore.getState().error).toBeNull()
  })
})
