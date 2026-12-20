/**
 * modelStore Unit Tests
 *
 * Tests for the Zustand model store: setActiveModel, getActiveModel, clearModel.
 * Ephemeral Map<conversationId, ActiveModelState> operations.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { useModelStore, type ActiveModelState } from '@/stores/modelStore'

describe('modelStore', () => {
  beforeEach(() => {
    // Reset store to clean state
    useModelStore.setState({ activeModels: new Map() })
  })

  // ===========================================================================
  // Initial state
  // ===========================================================================

  it('starts with an empty activeModels map', () => {
    const { activeModels } = useModelStore.getState()
    expect(activeModels.size).toBe(0)
  })

  // ===========================================================================
  // setActiveModel
  // ===========================================================================

  describe('setActiveModel', () => {
    it('sets a model for a conversation', () => {
      const model: ActiveModelState = {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        modelName: 'Gemini 2.5 Flash',
      }

      useModelStore.getState().setActiveModel('conv-1', model)

      const stored = useModelStore.getState().activeModels.get('conv-1')
      expect(stored).toEqual(model)
    })

    it('overwrites an existing model for the same conversation', () => {
      const first: ActiveModelState = {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        modelName: 'Gemini 2.5 Flash',
      }
      const second: ActiveModelState = {
        provider: 'openai',
        modelId: 'gpt-4o',
        modelName: 'GPT-4o',
      }

      useModelStore.getState().setActiveModel('conv-1', first)
      useModelStore.getState().setActiveModel('conv-1', second)

      const stored = useModelStore.getState().activeModels.get('conv-1')
      expect(stored).toEqual(second)
      expect(useModelStore.getState().activeModels.size).toBe(1)
    })

    it('tracks multiple conversations independently', () => {
      const modelA: ActiveModelState = {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        modelName: 'Gemini Flash',
      }
      const modelB: ActiveModelState = {
        provider: 'openai',
        modelId: 'gpt-4o',
        modelName: 'GPT-4o',
      }

      useModelStore.getState().setActiveModel('conv-1', modelA)
      useModelStore.getState().setActiveModel('conv-2', modelB)

      expect(useModelStore.getState().activeModels.size).toBe(2)
      expect(useModelStore.getState().activeModels.get('conv-1')).toEqual(modelA)
      expect(useModelStore.getState().activeModels.get('conv-2')).toEqual(modelB)
    })
  })

  // ===========================================================================
  // getActiveModel
  // ===========================================================================

  describe('getActiveModel', () => {
    it('returns undefined for an unknown conversation', () => {
      const result = useModelStore.getState().getActiveModel('nonexistent')
      expect(result).toBeUndefined()
    })

    it('returns the stored model for a known conversation', () => {
      const model: ActiveModelState = {
        provider: 'mistral',
        modelId: 'mistral-large',
        modelName: 'Mistral Large',
      }

      useModelStore.getState().setActiveModel('conv-x', model)
      const result = useModelStore.getState().getActiveModel('conv-x')
      expect(result).toEqual(model)
    })
  })

  // ===========================================================================
  // clearModel
  // ===========================================================================

  describe('clearModel', () => {
    it('removes a model entry for a conversation', () => {
      const model: ActiveModelState = {
        provider: 'google',
        modelId: 'gemini-2.5-pro',
        modelName: 'Gemini Pro',
      }

      useModelStore.getState().setActiveModel('conv-1', model)
      expect(useModelStore.getState().activeModels.size).toBe(1)

      useModelStore.getState().clearModel('conv-1')
      expect(useModelStore.getState().activeModels.size).toBe(0)
      expect(useModelStore.getState().getActiveModel('conv-1')).toBeUndefined()
    })

    it('does not affect other conversations', () => {
      const modelA: ActiveModelState = {
        provider: 'google',
        modelId: 'gemini-2.5-flash',
        modelName: 'Flash',
      }
      const modelB: ActiveModelState = {
        provider: 'openai',
        modelId: 'gpt-4o',
        modelName: 'GPT-4o',
      }

      useModelStore.getState().setActiveModel('conv-1', modelA)
      useModelStore.getState().setActiveModel('conv-2', modelB)

      useModelStore.getState().clearModel('conv-1')

      expect(useModelStore.getState().activeModels.size).toBe(1)
      expect(useModelStore.getState().getActiveModel('conv-2')).toEqual(modelB)
    })

    it('is a no-op for nonexistent conversations', () => {
      useModelStore.getState().clearModel('nonexistent')
      expect(useModelStore.getState().activeModels.size).toBe(0)
    })
  })
})
