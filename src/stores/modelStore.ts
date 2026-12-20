/**
 * Model Store — Tracks active model per conversation for Pi sessions.
 *
 * Ephemeral data: not persisted to DB. Populated from modelChange IPC events.
 */

import { create } from 'zustand'

export interface ActiveModelState {
  provider: string
  modelId: string
  modelName: string
}

interface ModelStoreState {
  activeModels: Map<string, ActiveModelState>
  setActiveModel: (conversationId: string, model: ActiveModelState) => void
  clearModel: (conversationId: string) => void
  getActiveModel: (conversationId: string) => ActiveModelState | undefined
}

export const useModelStore = create<ModelStoreState>((set, get) => ({
  activeModels: new Map(),

  setActiveModel: (conversationId, model) => {
    set((state) => {
      const next = new Map(state.activeModels)
      next.set(conversationId, model)
      return { activeModels: next }
    })
  },

  clearModel: (conversationId) => {
    set((state) => {
      const next = new Map(state.activeModels)
      next.delete(conversationId)
      return { activeModels: next }
    })
  },

  getActiveModel: (conversationId) => {
    return get().activeModels.get(conversationId)
  },
}))
