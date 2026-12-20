/**
 * pi-extra-models — inline descriptors for offered Pi models that the pinned
 * @earendil-works/pi-ai/compat bundle does not yet carry (e.g. GLM-5.2, released after
 * the snapshot). These guards keep the map honest:
 *   • the descriptor carries the full getModel()-shaped field set (a drop-in at
 *     every engine resolution site), and
 *   • every entry is actually offered in MODEL_REGISTRY (no orphan extras).
 *
 * Runtime resolution against pi-ai's real bundle is covered separately by
 * scripts/check-offered-models.mjs (which runs in the sidecar's Node context).
 *
 * @see src-tauri/sidecar/engine/pi-extra-models.mjs
 */
import { describe, it, expect } from 'vitest'
// .mjs sidecar module imported from a .ts test — same pattern as models-catalog.spec.ts
import {
  EXTRA_PI_MODELS,
  resolveExtraPiModel,
} from '../../../../src-tauri/sidecar/engine/pi-extra-models.mjs'
import { MODEL_REGISTRY } from '@/stores/chatSettingsStore'

const OFFERED = new Set(
  Object.values(MODEL_REGISTRY).flatMap((g) => g.models.map((m) => m.id)),
)

function splitRoute(id: string): [string, string] {
  const i = id.indexOf('/')
  return [id.slice(0, i), id.slice(i + 1)]
}

// The exact field set a real pi-ai getModel('openrouter', '…') result carries
// (verified against z-ai/glm-5.1 in the bundle). An inline descriptor must match
// it so it is a drop-in everywhere the engine consumes a model object.
const GET_MODEL_FIELDS = [
  'id',
  'name',
  'api',
  'provider',
  'baseUrl',
  'reasoning',
  'input',
  'cost',
  'contextWindow',
  'maxTokens',
].sort()

describe('pi-extra-models', () => {
  it('resolves openrouter/z-ai/glm-5.2 with the full 1M-context descriptor', () => {
    const m = resolveExtraPiModel('openrouter', 'z-ai/glm-5.2')
    expect(m).toBeTruthy()
    expect(m).toMatchObject({
      id: 'z-ai/glm-5.2',
      provider: 'openrouter',
      api: 'openai-completions',
      baseUrl: 'https://openrouter.ai/api/v1',
      reasoning: true,
      contextWindow: 1048576,
      maxTokens: 131072,
      cost: { input: 1.2, output: 4.1, cacheRead: 0.2, cacheWrite: 0 },
    })
  })

  it('returns undefined for unknown ids and on empty/nullish args', () => {
    expect(resolveExtraPiModel('openrouter', 'z-ai/nope')).toBeUndefined()
    expect(resolveExtraPiModel('', '')).toBeUndefined()
    // @ts-expect-error — defensive: nullish args must not throw
    expect(resolveExtraPiModel(undefined, undefined)).toBeUndefined()
  })

  it('returns a fresh clone — mutating the result never touches the frozen template', () => {
    const a = resolveExtraPiModel('openrouter', 'z-ai/glm-5.2')!
    ;(a.cost as { input: number }).input = 999
    ;(a.input as string[]).push('image')
    const tpl = EXTRA_PI_MODELS['openrouter/z-ai/glm-5.2'] as {
      cost: { input: number }
      input: string[]
    }
    expect(tpl.cost.input).toBe(1.2)
    expect(tpl.input).toEqual(['text'])
  })

  it('every entry carries the full getModel()-shaped field set (drop-in shape)', () => {
    for (const id of Object.keys(EXTRA_PI_MODELS)) {
      const [provider, modelId] = splitRoute(id)
      const m = resolveExtraPiModel(provider, modelId)!
      expect(Object.keys(m).sort(), `${id} field set`).toEqual(GET_MODEL_FIELDS)
    }
  })

  it('every entry is actually offered in MODEL_REGISTRY (no orphan extras)', () => {
    for (const id of Object.keys(EXTRA_PI_MODELS)) {
      expect(OFFERED.has(id), `${id} is in EXTRA_PI_MODELS but not offered`).toBe(true)
    }
  })
})
