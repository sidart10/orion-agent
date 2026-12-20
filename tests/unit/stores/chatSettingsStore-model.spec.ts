/**
 * chatSettingsStore -- Model Selector Tests
 *
 * Tests the model selection feature: selectedModel state, setSelectedModel
 * action, getModelLabel helper, MODEL_REGISTRY, MODEL_OPTIONS, and DEFAULT_MODEL_ID.
 *
 * Uses vi.mock('zustand/middleware') to stub persist as a passthrough,
 * avoiding the localStorage dependency that breaks in test environments.
 *
 * @see src/stores/chatSettingsStore.ts
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Stub persist middleware as a passthrough -- store works without localStorage
vi.mock('zustand/middleware', () => ({
  persist: (fn: any) => fn,
}))

import {
  useChatSettingsStore,
  MODEL_OPTIONS,
  MODEL_REGISTRY,
  DEFAULT_MODEL_ID,
  getModelLabel,
  getModelEngine,
  getModelDescription,
} from '@/stores/chatSettingsStore'

describe('chatSettingsStore -- model selector', () => {
  beforeEach(() => {
    useChatSettingsStore.getState().setSelectedModel(DEFAULT_MODEL_ID)
  })

  it('defaults selectedModel to claude-sonnet-4-6[1m]', () => {
    const { selectedModel } = useChatSettingsStore.getState()
    expect(selectedModel).toBe('claude-sonnet-4-6[1m]')
  })

  it('setSelectedModel updates selectedModel to opus 1M', () => {
    useChatSettingsStore.getState().setSelectedModel('claude-opus-4-6[1m]')
    const { selectedModel } = useChatSettingsStore.getState()
    expect(selectedModel).toBe('claude-opus-4-6[1m]')
  })

  it('setSelectedModel accepts Pi model strings', () => {
    useChatSettingsStore.getState().setSelectedModel('google/gemini-2.5-pro')
    const { selectedModel } = useChatSettingsStore.getState()
    expect(selectedModel).toBe('google/gemini-2.5-pro')
  })

  it('getModelLabel returns Sonnet 4.6 (1M) for the default model', () => {
    const label = useChatSettingsStore.getState().getModelLabel()
    expect(label).toBe('Sonnet 4.6 (1M)')
  })

  it('getModelLabel returns Opus 4.6 after selecting opus 200k', () => {
    useChatSettingsStore.getState().setSelectedModel('claude-opus-4-6')
    const label = useChatSettingsStore.getState().getModelLabel()
    expect(label).toBe('Opus 4.6')
  })

  it('getModelLabel returns Opus 4.6 (1M) after selecting opus 1M', () => {
    useChatSettingsStore.getState().setSelectedModel('claude-opus-4-6[1m]')
    const label = useChatSettingsStore.getState().getModelLabel()
    expect(label).toBe('Opus 4.6 (1M)')
  })

  it('getModelLabel returns label for Pi models', () => {
    // TASK-005 reconciliation: the registry no longer offers gemini-2.5-pro
    // (now gemini-3.1-pro-preview). Assert against a currently-offered Pi model.
    useChatSettingsStore.getState().setSelectedModel('google/gemini-3.1-pro-preview')
    const label = useChatSettingsStore.getState().getModelLabel()
    expect(label).toBe('Gemini 3.1 Pro')
  })

  it('getModelLabel derives label from unknown model id', () => {
    useChatSettingsStore.getState().setSelectedModel('newprovider/some-model')
    const label = useChatSettingsStore.getState().getModelLabel()
    expect(label).toBe('some-model')
  })

  it('MODEL_OPTIONS exposes the Claude-only legacy option shape', () => {
    const registryIds = MODEL_REGISTRY.claude.models.map(model => model.id)
    const optionIds = MODEL_OPTIONS.map(model => model.id)

    expect(optionIds).toEqual(registryIds)
    expect(optionIds).toEqual(
      expect.arrayContaining([
        'claude-sonnet-4-6[1m]',
        'claude-sonnet-4-6',
        'claude-opus-4-6[1m]',
        'claude-opus-4-6',
      ])
    )
  })

  it('DEFAULT_MODEL_ID equals claude-sonnet-4-6[1m]', () => {
    expect(DEFAULT_MODEL_ID).toBe('claude-sonnet-4-6[1m]')
  })
})

describe('MODEL_REGISTRY structure', () => {
  it('contains claude provider on the pi engine (Spec 9: no sdk engine remains)', () => {
    // ADR-008: the Claude Agent SDK is gone. Claude models did not go with it —
    // they run on Pi through the orion-anthropic (Credits/BYOK) transport, so
    // this group survives with its engine flipped rather than being removed.
    expect(MODEL_REGISTRY.claude).toBeDefined()
    expect(MODEL_REGISTRY.claude.engine).toBe('pi')
    expect(MODEL_REGISTRY.claude.models.length).toBeGreaterThanOrEqual(4)
  })

  it('no group anywhere still claims the deleted sdk engine', () => {
    for (const [key, group] of Object.entries(MODEL_REGISTRY)) {
      expect(group.engine, `${key} still declares the removed 'sdk' engine`).toBe('pi')
    }
  })

  it('contains google provider with pi engine', () => {
    expect(MODEL_REGISTRY.google).toBeDefined()
    expect(MODEL_REGISTRY.google.engine).toBe('pi')
    expect(MODEL_REGISTRY.google.models.length).toBeGreaterThanOrEqual(2)
  })

  it('contains openai provider with pi engine', () => {
    expect(MODEL_REGISTRY.openai).toBeDefined()
    expect(MODEL_REGISTRY.openai.engine).toBe('pi')
    expect(MODEL_REGISTRY.openai.models.length).toBeGreaterThanOrEqual(4)
  })

  it('all providers have label and engine', () => {
    for (const [key, group] of Object.entries(MODEL_REGISTRY)) {
      expect(group.label, `${key} missing label`).toBeTruthy()
      expect(['sdk', 'pi'], `${key} invalid engine`).toContain(group.engine)
      expect(group.models.length, `${key} has no models`).toBeGreaterThan(0)
    }
  })

  it('every model has unique id across all providers', () => {
    const allIds = Object.values(MODEL_REGISTRY).flatMap(g => g.models.map(m => m.id))
    const uniqueIds = new Set(allIds)
    expect(uniqueIds.size).toBe(allIds.length)
  })

  it('Pi model ids follow provider/model format', () => {
    for (const [key, group] of Object.entries(MODEL_REGISTRY)) {
      // The 'claude' group is the documented exception (ADR-008): a BARE
      // claude-* id is meaningful, resolving to the pooled orion-anthropic
      // Credits/BYOK transport. Prefixing it would send it to Pi's built-in
      // subscription-OAuth provider instead — a different route and a
      // different bill. Bare ids here are the contract, not a formatting slip.
      if (key === 'claude') continue
      if (group.engine === 'pi') {
        for (const model of group.models) {
          expect(model.id, `${key}/${model.id} missing slash`).toContain('/')
        }
      }
    }
  })
})

describe('getModelLabel helper', () => {
  it('returns label for known Claude model', () => {
    expect(getModelLabel('claude-sonnet-4-6')).toBe('Sonnet 4.6')
  })

  it('returns label for known Pi model', () => {
    expect(getModelLabel('openai/gpt-5.6-sol')).toBe('GPT-5.6 Sol')
    expect(getModelLabel('openai/gpt-5.5')).toBe('GPT-5.5')
  })

  it('derives label from unknown model with slash', () => {
    expect(getModelLabel('unknown/cool-model')).toBe('cool-model')
  })

  it('returns raw id for unknown model without slash', () => {
    expect(getModelLabel('unknown-model')).toBe('unknown-model')
  })
})

describe('getModelEngine helper', () => {
  it('returns pi for Claude models (Spec 9: no sdk engine remains)', () => {
    // Bare claude-* ids still resolve — to Pi via orion-anthropic, not to the
    // deleted Agent SDK. The [1m] routing suffix rides along unchanged.
    expect(getModelEngine('claude-sonnet-4-6')).toBe('pi')
    expect(getModelEngine('claude-opus-4-6[1m]')).toBe('pi')
  })

  it('returns pi for registered Pi models', () => {
    // TASK-005 reconciliation: use currently-offered registry ids (the heuristic
    // fallback for unknown slash ids is covered by the next test).
    expect(getModelEngine('google/gemini-3.1-pro-preview')).toBe('pi')
    expect(getModelEngine('openai/gpt-5.6-terra')).toBe('pi')
    expect(getModelEngine('openai/gpt-5.5')).toBe('pi')
  })

  it('returns pi for unknown models with slash (heuristic)', () => {
    expect(getModelEngine('newprovider/some-model')).toBe('pi')
  })

  it('returns pi for unknown models without slash (heuristic)', () => {
    // The slash/no-slash heuristic used to pick an ENGINE. With one engine left
    // it can only pick a transport, so an unregistered bare id is still 'pi'.
    expect(getModelEngine('some-model')).toBe('pi')
  })
})

describe('getModelDescription helper', () => {
  it('returns a catalog-DERIVED context line for a known model', () => {
    // TASK-005 reconciliation: getModelDescription is now derived from
    // getModelInfo (the hand-typed "Balanced speed & intelligence, 1M context"
    // prose was removed from MODEL_REGISTRY to kill drift). The [1m] Claude
    // routing constant => a 1M window => "1M context".
    const desc = getModelDescription('claude-sonnet-4-6[1m]')
    expect(desc).toBe('1M context')
  })

  it('returns undefined for an unresolved model (source=default)', () => {
    expect(getModelDescription('unknown/model')).toBeUndefined()
  })
})
