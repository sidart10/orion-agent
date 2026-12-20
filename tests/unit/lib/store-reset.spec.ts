/**
 * Store Reset Tests
 * Vault System v1 — Phase 9: Store Reset on Sign-Out
 *
 * Tests that resetAllStores() properly resets every Zustand store
 * to its initial state, preventing data leakage between users.
 */

import { describe, it, expect, beforeEach } from 'vitest'

// Import all stores directly so we can dirty them before testing reset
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
import { useVaultStore } from '@/stores/vaultStore'
import { resetAllStores } from '@/lib/store-reset'

describe('resetAllStores', () => {
  beforeEach(() => {
    // Dirty up stores with non-default state
    useSessionStore.setState({
      activeSession: {
        id: 'test-session',
        conversationId: 'conv-1',
        displayName: 'Test',
        type: 'adhoc',
        lastActive: '2026-01-01',
        messageCount: 5,
        messages: [],
      },
      recentSessions: [
        {
          id: 'test-session',
          conversationId: 'conv-1',
          displayName: 'Test',
          type: 'adhoc',
          lastActive: '2026-01-01',
          messageCount: 5,
        },
      ],
      isLoadingSession: true,
      sessionError: 'some error',
    })

    useCanvasStore.setState({
      isCanvasOpen: true,
      mode: 'code',
      isDirty: true,
    })

    useLayoutStore.setState({
      isSidebarManuallyCollapsed: true,
      isSidebarOverlayOpen: true,
      viewMode: 'marketplace',
    })

    useProjectStore.setState({
      currentProjectId: 'proj-123',
      isViewingProjectLanding: true,
      allProjects: [{ id: 'proj-123' }] as never[],
    })

    useCronStore.setState({
      jobs: [{ id: 'job-1' }] as never[],
      loading: true,
      error: 'cron error',
    })

    useConnectionStore.setState({
      connections: [{ toolkit: 'gmail' }] as never[],
      loading: true,
    })

    useBillingStore.setState({
      data: { subscription: {} } as never,
      isLoading: true,
      error: 'billing error',
    })

    useMarketplaceStore.setState({
      plugins: [{ name: 'test-plugin' }] as never[],
      loading: true,
      searchQuery: 'test',
    })

    useCommandCenterStore.setState({
      pendingAskUsers: [{ requestId: 'req-1' }] as never[],
    })

    useCheckpointStore.setState({
      isRewinding: true,
      rewindError: 'rewind error',
    })

    useTodoStore.setState({
      items: [{ content: 'test', status: 'pending' }],
      conversationId: 'conv-1',
    })

    usePendingPromptStore.setState({
      pending: { message: 'test prompt' },
    })

    useCommandStore.setState({
      commands: [{ name: '/test' }] as never[],
    })

    useVaultStore.setState({
      paths: { vaultRoot: '/tmp/vault', paraRoot: '/tmp/para' } as never,
      activeUid: 'user-123',
      loading: false,
    })

    useAttachmentStore.setState({
      attachmentsByConversation: {
        'conv-1': [{ id: 'att-1', filename: 'test.png' }] as never[],
      },
      isProcessing: true,
      error: 'attachment error',
    })
  })

  it('resets sessionStore to initial state', async () => {
    await resetAllStores()
    const state = useSessionStore.getState()
    expect(state.activeSession).toBeNull()
    expect(state.recentSessions).toEqual([])
    expect(state.isLoadingSession).toBe(false)
    expect(state.sessionError).toBeNull()
    expect(state.activeRequests.size).toBe(0)
  })

  it('resets canvasStore to initial state', async () => {
    await resetAllStores()
    const state = useCanvasStore.getState()
    expect(state.isCanvasOpen).toBe(false)
    expect(state.mode).toBeNull()
    expect(state.activeFile).toBeNull()
    expect(state.isDirty).toBe(false)
    expect(state.openTabs).toEqual([])
  })

  it('resets layoutStore to initial state', async () => {
    await resetAllStores()
    const state = useLayoutStore.getState()
    expect(state.isSidebarManuallyCollapsed).toBe(false)
    expect(state.isSidebarOverlayOpen).toBe(false)
    expect(state.viewMode).toBe('chat')
  })

  it('resets projectStore to initial state', async () => {
    await resetAllStores()
    const state = useProjectStore.getState()
    expect(state.currentProjectId).toBeNull()
    expect(state.isViewingProjectLanding).toBe(false)
    expect(state.allProjects).toEqual([])
  })

  it('resets cronStore to initial state', async () => {
    await resetAllStores()
    const state = useCronStore.getState()
    expect(state.jobs).toEqual([])
    expect(state.loading).toBe(false)
    expect(state.error).toBeNull()
  })

  it('resets connectionStore to initial state', async () => {
    await resetAllStores()
    const state = useConnectionStore.getState()
    expect(state.connections).toEqual([])
    expect(state.accounts).toEqual([])
    expect(state.loading).toBe(false)
  })

  it('resets billingStore to initial state', async () => {
    await resetAllStores()
    const state = useBillingStore.getState()
    expect(state.data).toBeNull()
    expect(state.isLoading).toBe(false)
    expect(state.error).toBeNull()
  })

  it('resets marketplaceStore to initial state', async () => {
    await resetAllStores()
    const state = useMarketplaceStore.getState()
    expect(state.plugins).toEqual([])
    expect(state.loading).toBe(false)
    expect(state.searchQuery).toBe('')
  })

  it('resets commandCenterStore to initial state', async () => {
    await resetAllStores()
    const state = useCommandCenterStore.getState()
    expect(state.pendingAskUsers).toEqual([])
  })

  it('resets checkpointStore to initial state', async () => {
    await resetAllStores()
    const state = useCheckpointStore.getState()
    expect(state.isRewinding).toBe(false)
    expect(state.rewindError).toBeNull()
    expect(state.lastRewindResult).toBeNull()
  })

  it('resets todoStore to initial state', async () => {
    await resetAllStores()
    const state = useTodoStore.getState()
    expect(state.items).toEqual([])
    expect(state.conversationId).toBeNull()
  })

  it('resets pendingPromptStore to initial state', async () => {
    await resetAllStores()
    const state = usePendingPromptStore.getState()
    expect(state.pending).toBeNull()
  })

  it('resets commandStore to initial state', async () => {
    await resetAllStores()
    const state = useCommandStore.getState()
    expect(state.commands).toEqual([])
  })

  it('clears vaultStore on sign-out', async () => {
    await resetAllStores()
    const state = useVaultStore.getState()
    expect(state.paths).toBeNull()
    expect(state.activeUid).toBeNull()
    // clearVault() sets loading=false (signed out, no loading needed)
    expect(state.loading).toBe(false)
  })

  it('resets attachmentStore to initial state', async () => {
    await resetAllStores()
    const state = useAttachmentStore.getState()
    expect(state.attachmentsByConversation).toEqual({})
    expect(state.isProcessing).toBe(false)
    expect(state.error).toBeNull()
  })

  it('resets chatSettingsStore access mode but preserves persist behavior', async () => {
    useChatSettingsStore.getState().setAccessMode('unrestricted')
    await resetAllStores()
    const state = useChatSettingsStore.getState()
    expect(state.requestedAccessMode).toBe('sandboxed')
    // #587 Phase B: the legacy field is a frozen sentinel, never 'unrestricted'.
    expect(state.accessMode).toBe('sandboxed')
  })

  it('drops the Unrestricted consent cache so another identity cannot inherit it (#587 Phase B)', async () => {
    const { useUnrestrictedConsentStore } = await import('@/stores/unrestrictedConsentStore')
    useUnrestrictedConsentStore.setState({
      state: {
        consentVersion: 1,
        identityAvailable: true,
        acknowledged: true,
        acknowledgedAt: '2026-09-08T00:00:00Z',
        userIdentity: 'uid-1',
      },
    })
    await resetAllStores()
    expect(useUnrestrictedConsentStore.getState().state).toBeNull()
  })
})
