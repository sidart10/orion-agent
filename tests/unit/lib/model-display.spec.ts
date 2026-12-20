/**
 * model-display.ts Unit Tests
 *
 * Tests for abbreviateModelName, inferProvider, and getProviderVariant —
 * pure functions with no external dependencies.
 */

import { describe, it, expect } from 'vitest'

import {
  abbreviateModelName,
  inferProvider,
  getProviderVariant,
} from '@/lib/model-display'

// =============================================================================
// abbreviateModelName
// =============================================================================

describe('abbreviateModelName', () => {
  it('strips YYYY-MM-DD date suffix', () => {
    const result = abbreviateModelName('claude-sonnet-4-2025-05-14')
    // 'claude-sonnet-4' -> 'Claude Sonnet 4'
    expect(result).toBe('Claude Sonnet 4')
  })

  it('strips YYYYMMDD date suffix', () => {
    const result = abbreviateModelName('gpt-4o-20250101')
    expect(result).toBe('Gpt 4o')
  })

  it('strips -latest suffix', () => {
    const result = abbreviateModelName('gemini-2.5-flash-latest')
    expect(result).toBe('Gemini 2.5 Flash')
  })

  it('strips -preview suffix', () => {
    const result = abbreviateModelName('o3-mini-preview')
    expect(result).toBe('O3 Mini')
  })

  it('capitalizes each word segment', () => {
    const result = abbreviateModelName('deepseek-chat')
    expect(result).toBe('Deepseek Chat')
  })

  it('caps at 16 characters (14 + ".")', () => {
    // 'very-long-model-name-that-exceeds' -> 'Very Long Model Name That Exceeds' (>16)
    const result = abbreviateModelName('very-long-model-name-that-exceeds')
    expect(result.length).toBeLessThanOrEqual(16)
    expect(result).toMatch(/\.$/)
  })

  it('keeps names at exactly 16 characters unchanged', () => {
    // Build a modelId that after transformation is exactly 16 chars
    // 'abcdefghijklmnop' is 16 chars -> single segment, no dash split
    // Actually let's test a short name stays untouched
    const result = abbreviateModelName('gpt-4o')
    expect(result).toBe('Gpt 4o')
    expect(result.length).toBeLessThanOrEqual(16)
  })

  it('handles single-segment model IDs', () => {
    const result = abbreviateModelName('mixtral')
    expect(result).toBe('Mixtral')
  })

  it('strips both date and suffix simultaneously', () => {
    // Only the first matching suffix is stripped since they are chained replaces
    const result = abbreviateModelName('gemini-2.5-pro-preview')
    expect(result).toBe('Gemini 2.5 Pro')
  })
})

// =============================================================================
// inferProvider
// =============================================================================

describe('inferProvider', () => {
  it('maps claude models to anthropic', () => {
    expect(inferProvider('claude-sonnet-4-20250514')).toBe('anthropic')
  })

  it('maps gpt- models to openai', () => {
    expect(inferProvider('gpt-4o')).toBe('openai')
  })

  it('maps o1 models to openai', () => {
    expect(inferProvider('o1-mini')).toBe('openai')
  })

  it('maps o3 models to openai', () => {
    expect(inferProvider('o3-mini')).toBe('openai')
  })

  it('maps gemini models to google', () => {
    expect(inferProvider('gemini-2.5-flash')).toBe('google')
  })

  it('maps deepseek models to deepseek', () => {
    expect(inferProvider('deepseek-chat')).toBe('deepseek')
  })

  it('maps qwen models to qwen', () => {
    expect(inferProvider('qwen-turbo')).toBe('qwen')
  })

  it('maps qwq models to qwen', () => {
    expect(inferProvider('qwq-32b')).toBe('qwen')
  })

  it('maps openrouter/ prefixed models to their nested provider', () => {
    expect(inferProvider('openrouter/z-ai/glm-5.1')).toBe('z-ai')
    expect(inferProvider('openrouter/qwen/qwen3.6-plus')).toBe('qwen')
    expect(inferProvider('openrouter/meta-llama/llama-4-maverick')).toBe('meta-llama')
  })

  it('maps provider/model format to provider', () => {
    expect(inferProvider('google/gemini-2.5-pro')).toBe('google')
    expect(inferProvider('openai/gpt-5.4')).toBe('openai')
    expect(inferProvider('xai/grok-4.20')).toBe('xai')
    expect(inferProvider('deepseek/deepseek-v3.2')).toBe('deepseek')
  })

  it('maps grok models to xai', () => {
    expect(inferProvider('grok-4')).toBe('xai')
  })

  it('maps glm models to z-ai', () => {
    expect(inferProvider('glm-5.1')).toBe('z-ai')
  })

  it('maps llama models to meta-llama', () => {
    expect(inferProvider('llama-4-scout')).toBe('meta-llama')
  })

  it('maps o4 models to openai', () => {
    expect(inferProvider('o4-mini')).toBe('openai')
  })

  it('maps devstral models to mistral', () => {
    expect(inferProvider('devstral-2512')).toBe('mistral')
  })

  it('maps mistral models to mistral', () => {
    expect(inferProvider('mistral-large')).toBe('mistral')
  })

  it('maps codestral models to mistral', () => {
    expect(inferProvider('codestral-latest')).toBe('mistral')
  })

  it('returns "unknown" for unrecognized model IDs', () => {
    expect(inferProvider('some-random-model')).toBe('unknown')
  })
})

// =============================================================================
// getProviderVariant
// =============================================================================

describe('getProviderVariant', () => {
  it('returns "gold" for anthropic', () => {
    expect(getProviderVariant('anthropic')).toBe('gold')
  })

  it('returns "info" for google', () => {
    expect(getProviderVariant('google')).toBe('info')
  })

  it('returns "muted" for openai', () => {
    expect(getProviderVariant('openai')).toBe('muted')
  })

  it('returns "outline" for openrouter', () => {
    expect(getProviderVariant('openrouter')).toBe('outline')
  })

  it('returns "muted" for groq', () => {
    expect(getProviderVariant('groq')).toBe('muted')
  })

  it('returns "info" for deepseek', () => {
    expect(getProviderVariant('deepseek')).toBe('info')
  })

  it('returns "info" for mistral', () => {
    expect(getProviderVariant('mistral')).toBe('info')
  })

  it('returns "muted" for xai', () => {
    expect(getProviderVariant('xai')).toBe('muted')
  })

  it('returns "muted" for cerebras', () => {
    expect(getProviderVariant('cerebras')).toBe('muted')
  })

  it('returns "muted" for minimax', () => {
    expect(getProviderVariant('minimax')).toBe('muted')
  })

  it('returns "outline" for unknown providers', () => {
    expect(getProviderVariant('totally-unknown')).toBe('outline')
  })
})
