/**
 * modelSupportsAttachments — pre-send modality guard (TASK-002 / TASK-004 coverage)
 *
 * Locks the behavior of the attachment-modality gate added in TASK-002
 * (src/lib/models.ts::modelSupportsAttachments). The guard answers: "does the
 * SELECTED model accept the attachment block types in the outgoing turn?"
 *
 * Critical invariants asserted here (each a regression guard for a TASK-002 fix):
 *   - 'document' block maps to catalog modality 'pdf' (models.dev vocabulary)
 *   - Claude SDK route is the DELIBERATE special case: getModelInfo never
 *     populates .modalities for a Claude route, but every offered Claude model
 *     accepts image + pdf, so the guard treats it as supporting BOTH. This lock
 *     prevents a regression where the guard would block ALL attachments on the
 *     default multimodal model.
 *   - Missing/empty modalities on a NON-Claude (Pi) route is conservatively
 *     text-only → image + document unsupported.
 *   - Modalities derive from the FLAT getModelInfo(x).modalities string[]
 *     (the resolver flattens catalog {input,output} to the input array;
 *     `.modalities.input` does NOT exist on the resolved ModelInfo).
 *
 * Real catalog ids used (verified against src/lib/generated/models-catalog.json):
 *   google/gemini-2.5-flash  → ['text','image','audio','video','pdf']  (full multimodal)
 *   openai/gpt-5             → ['text','image']                         (image, NO pdf)
 *   openai/gpt-4o            → ['text','image','pdf']                   (image + pdf)
 *   openrouter/z-ai/glm-4.6  → ['text']                                 (text-only)
 *
 * @see src/lib/models.ts
 */

import { describe, it, expect } from 'vitest'
import { modelSupportsAttachments, getModelInfo } from '@/lib/models'

describe('modelSupportsAttachments — multimodal Pi models', () => {
  it('multimodal model + [image] → { ok: true, unsupported: [] }', () => {
    expect(modelSupportsAttachments('google/gemini-2.5-flash', ['image'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it('multimodal model + [image, document] → ok (gemini accepts image + pdf)', () => {
    expect(modelSupportsAttachments('google/gemini-2.5-flash', ['image', 'document'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })
})

describe('modelSupportsAttachments — text-only Pi models reject image', () => {
  it("text-only Pi model + [image] → { ok: false, unsupported: ['image'] }", () => {
    expect(modelSupportsAttachments('openrouter/z-ai/glm-4.6', ['image'])).toEqual({
      ok: false,
      unsupported: ['image'],
    })
  })

  it("text-only Pi model + [image, document] → both unsupported", () => {
    const result = modelSupportsAttachments('openrouter/z-ai/glm-4.6', ['image', 'document'])
    expect(result.ok).toBe(false)
    expect(result.unsupported).toEqual(expect.arrayContaining(['image', 'document']))
    expect(result.unsupported).toHaveLength(2)
  })
})

describe("modelSupportsAttachments — 'document' maps to catalog 'pdf'", () => {
  it("model WITH 'pdf' modality accepts [document]", () => {
    // openai/gpt-4o has ['text','image','pdf']
    expect(modelSupportsAttachments('openai/gpt-4o', ['document'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it("model WITHOUT 'pdf' modality (but WITH image) rejects [document], allows [image]", () => {
    // openai/gpt-5 has ['text','image'] — image yes, pdf no
    expect(modelSupportsAttachments('openai/gpt-5', ['image'])).toEqual({
      ok: true,
      unsupported: [],
    })
    expect(modelSupportsAttachments('openai/gpt-5', ['document'])).toEqual({
      ok: false,
      unsupported: ['document'],
    })
  })

  it("model WITHOUT 'pdf' + [image, document] → only document unsupported", () => {
    expect(modelSupportsAttachments('openai/gpt-5', ['image', 'document'])).toEqual({
      ok: false,
      unsupported: ['document'],
    })
  })
})

describe('modelSupportsAttachments — Claude SDK route special case (must NOT regress to blocking)', () => {
  it('Claude route accepts [image] (modalities never populated, but treated as multimodal)', () => {
    // getModelInfo on a Claude route returns source: 'claude' with NO modalities array.
    const info = getModelInfo('claude-sonnet-4-6[1m]')
    expect(info.source).toBe('claude')
    expect(info.modalities).toBeUndefined()

    expect(modelSupportsAttachments('claude-sonnet-4-6[1m]', ['image'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it('Claude route accepts [document]', () => {
    expect(modelSupportsAttachments('claude-sonnet-4-6', ['document'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it('Claude route accepts [image, document] together — never blocks the default', () => {
    expect(modelSupportsAttachments('claude-opus-4-6', ['image', 'document'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it('bare "claude" id is a Claude route and accepts attachments', () => {
    expect(getModelInfo('claude').source).toBe('claude')
    expect(modelSupportsAttachments('claude', ['image', 'document'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })
})

describe('modelSupportsAttachments — empty/missing modalities on a non-Claude route is conservative', () => {
  it('unresolved Pi route (source default, no modalities) → image/document unsupported', () => {
    // An id the catalog does not know: parseModelRoute treats any '/'-id as Pi,
    // getModelInfo falls through to source 'default' with NO modalities array.
    const info = getModelInfo('madeupprovider/nonexistent-model-xyz')
    expect(info.source).toBe('default')
    expect(info.modalities).toBeUndefined()

    expect(modelSupportsAttachments('madeupprovider/nonexistent-model-xyz', ['image'])).toEqual({
      ok: false,
      unsupported: ['image'],
    })
    expect(modelSupportsAttachments('madeupprovider/nonexistent-model-xyz', ['document'])).toEqual({
      ok: false,
      unsupported: ['document'],
    })
    expect(
      modelSupportsAttachments('madeupprovider/nonexistent-model-xyz', ['image', 'document']),
    ).toEqual({ ok: false, unsupported: ['image', 'document'] })
  })
})

describe('modelSupportsAttachments — catalog modalities', () => {
  it("catalog entry surfaces modalities (xai/grok-4.5 → includes 'image')", () => {
    const info = getModelInfo('xai/grok-4.5')
    expect(info.source).toBe('catalog')
    expect(Array.isArray(info.modalities)).toBe(true)
    expect(info.modalities).toContain('image')
  })

  it('xai/grok-4.5 + [image] → ok (vision-capable)', () => {
    expect(modelSupportsAttachments('xai/grok-4.5', ['image'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it('xai/grok-4.3 + [image] → ok (vision-capable)', () => {
    expect(modelSupportsAttachments('xai/grok-4.3', ['image'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it('xai/grok-build-0.1 + [image] → ok (vision-capable)', () => {
    expect(modelSupportsAttachments('xai/grok-build-0.1', ['image'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it('groq/meta-llama/llama-4-scout-17b-16e-instruct + [image] → ok', () => {
    expect(modelSupportsAttachments('groq/meta-llama/llama-4-scout-17b-16e-instruct', ['image'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it("mistral/codestral-latest + [image] → { ok: false } (text-only code model)", () => {
    const info = getModelInfo('mistral/codestral-latest')
    expect(info.source).toBe('catalog')
    expect(info.modalities).not.toContain('image')
    expect(modelSupportsAttachments('mistral/codestral-latest', ['image'])).toEqual({
      ok: false,
      unsupported: ['image'],
    })
  })

  it('xai/grok-4.5 accepts [document] via its catalog pdf modality', () => {
    expect(modelSupportsAttachments('xai/grok-4.5', ['document'])).toEqual({
      ok: true,
      unsupported: [],
    })
  })
})

describe('modelSupportsAttachments — derives from FLAT modalities string[] (not .modalities.input)', () => {
  it('resolved ModelInfo.modalities is a flat string[] (input modalities)', () => {
    const info = getModelInfo('google/gemini-2.5-flash')
    expect(Array.isArray(info.modalities)).toBe(true)
    // Flat array of input modality strings — NOT a nested { input, output } object.
    expect(info.modalities).toEqual(expect.arrayContaining(['text', 'image', 'pdf']))
    // Defensive: not the nested catalog shape.
    expect((info.modalities as unknown as { input?: unknown }).input).toBeUndefined()
  })

  it('guard returns ok when the flat array includes the mapped modality', () => {
    const info = getModelInfo('openai/gpt-4o')
    expect(info.modalities).toContain('pdf')
    expect(modelSupportsAttachments('openai/gpt-4o', ['document']).ok).toBe(true)
  })
})

describe('modelSupportsAttachments — empty blockTypes', () => {
  it('empty array → ok (nothing to gate)', () => {
    expect(modelSupportsAttachments('openrouter/z-ai/glm-4.6', [])).toEqual({
      ok: true,
      unsupported: [],
    })
  })

  it('text-only model with no attachments is fine', () => {
    expect(modelSupportsAttachments('openrouter/z-ai/glm-4.6', []).ok).toBe(true)
  })
})

describe('modelSupportsAttachments — de-dupes block types', () => {
  it('duplicate block types collapse in the unsupported list', () => {
    const result = modelSupportsAttachments('openrouter/z-ai/glm-4.6', [
      'image',
      'image',
      'image',
    ])
    expect(result.ok).toBe(false)
    expect(result.unsupported).toEqual(['image'])
  })
})
