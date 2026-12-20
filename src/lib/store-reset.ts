/**
 * Store Reset
 * Vault System v1 — Phase 9: Sign-Out Data Isolation
 *
 * Resets ALL Zustand stores to their initial state when a user signs out.
 * Prevents data leakage between accounts.
 *
 * Dynamic imports are used to avoid circular dependencies and
 * ensure tree-shaking works correctly.
 */

export async function resetAllStores(): Promise<void> {
  // Close the database connection FIRST to prevent stale singleton
  // Without this, User B would get User A's DB after account switch
  try {
    const { closeDatabase } = await import('@/db/connection');
    await closeDatabase();
  } catch {
    /* DB module not loaded */
  }

  const { useSessionStore } = await import('@/stores/sessionStore');
  const { useCanvasStore } = await import('@/stores/canvasStore');
  const { useLayoutStore } = await import('@/stores/layoutStore');
  const { useProjectStore } = await import('@/stores/projectStore');
  const { useCronStore } = await import('@/stores/cronStore');
  const { useConnectionStore } = await import('@/stores/connectionStore');
  const { useMarketplaceStore } = await import('@/stores/marketplaceStore');
  const { useCommandCenterStore } = await import('@/stores/commandCenterStore');
  const { useCheckpointStore } = await import('@/stores/checkpointStore');
  const { useChatSettingsStore } = await import('@/stores/chatSettingsStore');
  const { useTodoStore } = await import('@/stores/todoStore');
  const { useAttachmentStore } = await import('@/stores/attachmentStore');
  const { usePendingPromptStore } = await import('@/stores/pendingPromptStore');
  const { useComposerQueueStore } = await import('@/stores/composerQueueStore');
  const { useCommandStore } = await import('@/stores/commandStore');
  const { useVaultStore } = await import('@/stores/vaultStore');
  const { useLibraryStore } = await import('@/stores/libraryStore');
  const { useExploreGraphStore } = await import('@/stores/exploreGraphStore');
  const { useHomeModulesStore } = await import('@/stores/homeModulesStore');
  const { useSidebarPinStore } = await import('@/stores/sidebarPinStore');
  const { useOnboardingTourStore } = await import('@/stores/onboardingTourStore');
  // #587 Phase B (D3): the consent cache must never survive an identity change.
  const { useUnrestrictedConsentStore } = await import('@/stores/unrestrictedConsentStore');

  // Reset each store (order doesn't matter — all independent)
  useSessionStore.getState().reset();
  useCanvasStore.getState().reset();
  useLayoutStore.getState().reset();
  useProjectStore.getState().reset();
  useCronStore.getState().reset();
  useConnectionStore.getState().reset();
  useMarketplaceStore.getState().reset();
  useCommandCenterStore.getState().reset();
  useCheckpointStore.getState().reset();
  useChatSettingsStore.getState().reset();
  useTodoStore.getState().reset();
  useAttachmentStore.getState().reset();
  usePendingPromptStore.getState().reset();
  useComposerQueueStore.getState().reset();
  useCommandStore.getState().reset();
  useLibraryStore.getState().reset();
  useExploreGraphStore.getState().reset();
  useHomeModulesStore.getState().reset();
  useSidebarPinStore.getState().reset();
  useVaultStore.getState().clearVault();
  useOnboardingTourStore.getState().reset();
  useUnrestrictedConsentStore.getState().reset();
}
