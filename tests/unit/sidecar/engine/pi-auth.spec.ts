/**
 * Pi AI Auth Tests
 *
 * Tests provider key detection from environment variables.
 * Verifies getConfiguredProviders(), hasProviderKey(), getSupportedProviders(),
 * and getProviderEnvVar().
 *
 * pi-auth.mjs has zero external dependencies (reads process.env directly),
 * so no vi.mock is needed.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import {
  getConfiguredProviders,
  hasProviderKey,
  getSupportedProviders,
  getProviderEnvVar,
} from '../../../../src-tauri/sidecar/engine/pi-auth.mjs';

// Save original env vars we might touch
const ENV_VARS_USED = [
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'ANTHROPIC_API_KEY',
  'MISTRAL_API_KEY',
  'GROQ_API_KEY',
  'XAI_API_KEY',
  'OPENROUTER_API_KEY',
  'AI_GATEWAY_API_KEY',
  'CEREBRAS_API_KEY',
  'AZURE_OPENAI_API_KEY',
  'AZURE_OPENAI_BASE_URL',
  'DEEPSEEK_API_KEY',
  'MINIMAX_API_KEY',
  'ZAI_API_KEY',
];

const savedEnv: Record<string, string | undefined> = {};

describe('pi-auth', () => {
  beforeEach(() => {
    // Save and clear all provider env vars
    for (const envVar of ENV_VARS_USED) {
      savedEnv[envVar] = process.env[envVar];
      delete process.env[envVar];
    }
  });

  afterEach(() => {
    // Restore all env vars
    for (const envVar of ENV_VARS_USED) {
      if (savedEnv[envVar] !== undefined) {
        process.env[envVar] = savedEnv[envVar];
      } else {
        delete process.env[envVar];
      }
    }
  });

  // ===========================================================================
  // getSupportedProviders
  // ===========================================================================

  describe('getSupportedProviders()', () => {
    it('returns an array of supported provider names', () => {
      const providers = getSupportedProviders();
      expect(Array.isArray(providers)).toBe(true);
      expect(providers.length).toBeGreaterThan(0);
    });

    it('includes core providers', () => {
      const providers = getSupportedProviders();
      expect(providers).toContain('openai');
      expect(providers).toContain('google');
      expect(providers).toContain('anthropic');
      expect(providers).toContain('mistral');
      expect(providers).toContain('groq');
      expect(providers).toContain('xai');
      expect(providers).toContain('openrouter');
    });

    it('includes all 13 supported providers', () => {
      const providers = getSupportedProviders();
      expect(providers).toHaveLength(13);
    });

    it('returns a copy (not the internal array)', () => {
      const a = getSupportedProviders();
      const b = getSupportedProviders();
      expect(a).not.toBe(b);
      expect(a).toEqual(b);
    });
  });

  // ===========================================================================
  // getProviderEnvVar
  // ===========================================================================

  describe('getProviderEnvVar()', () => {
    it('maps openai to OPENAI_API_KEY', () => {
      expect(getProviderEnvVar('openai')).toBe('OPENAI_API_KEY');
    });

    it('maps google to GEMINI_API_KEY', () => {
      expect(getProviderEnvVar('google')).toBe('GEMINI_API_KEY');
    });

    it('maps anthropic to ANTHROPIC_API_KEY', () => {
      expect(getProviderEnvVar('anthropic')).toBe('ANTHROPIC_API_KEY');
    });

    it('maps xai to XAI_API_KEY', () => {
      expect(getProviderEnvVar('xai')).toBe('XAI_API_KEY');
    });

    it('maps vercel-ai-gateway to AI_GATEWAY_API_KEY', () => {
      expect(getProviderEnvVar('vercel-ai-gateway')).toBe('AI_GATEWAY_API_KEY');
    });

    it('maps azure-openai-responses to AZURE_OPENAI_API_KEY', () => {
      expect(getProviderEnvVar('azure-openai-responses')).toBe('AZURE_OPENAI_API_KEY');
    });

    it('returns undefined for unknown provider', () => {
      expect(getProviderEnvVar('huggingface')).toBeUndefined();
    });
  });

  // ===========================================================================
  // hasProviderKey
  // ===========================================================================

  describe('hasProviderKey()', () => {
    it('returns false when no key is set', () => {
      expect(hasProviderKey('openai')).toBe(false);
    });

    it('returns true when key is set', () => {
      process.env.OPENAI_API_KEY = 'sk-test-key-123';
      expect(hasProviderKey('openai')).toBe(true);
    });

    it('returns false for empty string key', () => {
      process.env.OPENAI_API_KEY = '';
      expect(hasProviderKey('openai')).toBe(false);
    });

    it('requires exact visible ASCII for Vercel', () => {
      process.env.AI_GATEWAY_API_KEY = 'gateway-key';
      expect(hasProviderKey('vercel-ai-gateway')).toBe(true);
      process.env.AI_GATEWAY_API_KEY = ' gateway-key';
      expect(hasProviderKey('vercel-ai-gateway')).toBe(false);
      process.env.AI_GATEWAY_API_KEY = '\u00a0';
      expect(hasProviderKey('vercel-ai-gateway')).toBe(false);
    });

    it('requires Azure key plus a strict resource origin', () => {
      process.env.AZURE_OPENAI_API_KEY = 'azure-key';
      process.env.AZURE_OPENAI_BASE_URL = 'https://tenant.openai.azure.com/';
      expect(hasProviderKey('azure-openai-responses')).toBe(true);
      process.env.AZURE_OPENAI_BASE_URL = 'https://openai.azure.com/';
      expect(hasProviderKey('azure-openai-responses')).toBe(false);
      process.env.AZURE_OPENAI_BASE_URL = 'https://evilopenai.azure.com/';
      expect(hasProviderKey('azure-openai-responses')).toBe(false);
    });

    it('returns false for unknown provider', () => {
      expect(hasProviderKey('huggingface')).toBe(false);
    });

    it('checks providers independently', () => {
      process.env.OPENAI_API_KEY = 'sk-test';
      expect(hasProviderKey('openai')).toBe(true);
      expect(hasProviderKey('google')).toBe(false);
      expect(hasProviderKey('anthropic')).toBe(false);
    });

    it('detects google via GEMINI_API_KEY', () => {
      process.env.GEMINI_API_KEY = 'AIza-test';
      expect(hasProviderKey('google')).toBe(true);
    });

    it('detects groq via GROQ_API_KEY', () => {
      process.env.GROQ_API_KEY = 'gsk_test';
      expect(hasProviderKey('groq')).toBe(true);
    });
  });

  // ===========================================================================
  // getConfiguredProviders
  // ===========================================================================

  describe('getConfiguredProviders()', () => {
    it('returns empty array when no keys are set', () => {
      const configured = getConfiguredProviders();
      expect(configured).toEqual([]);
    });

    it('returns providers that have keys set', () => {
      process.env.OPENAI_API_KEY = 'sk-test';
      process.env.GEMINI_API_KEY = 'AIza-test';

      const configured = getConfiguredProviders();
      expect(configured).toHaveLength(2);

      const providers = configured.map((c: { provider: string }) => c.provider);
      expect(providers).toContain('openai');
      expect(providers).toContain('google');
    });

    it('excludes providers with empty string keys', () => {
      process.env.OPENAI_API_KEY = 'sk-test';
      process.env.GEMINI_API_KEY = '';

      const configured = getConfiguredProviders();
      expect(configured).toHaveLength(1);
      expect(configured[0].provider).toBe('openai');
    });

    it('includes envVar in returned entries', () => {
      process.env.OPENAI_API_KEY = 'sk-test';

      const configured = getConfiguredProviders();
      expect(configured[0]).toEqual({
        provider: 'openai',
        envVar: 'OPENAI_API_KEY',
        hasKey: true,
      });
    });

    it('all returned items have hasKey: true', () => {
      process.env.OPENAI_API_KEY = 'sk-test';
      process.env.GROQ_API_KEY = 'gsk-test';
      process.env.XAI_API_KEY = 'xai-test';

      const configured = getConfiguredProviders();
      expect(configured).toHaveLength(3);
      for (const entry of configured) {
        expect(entry.hasKey).toBe(true);
      }
    });

    it('detects all 13 providers when all keys are set', () => {
      for (const envVar of ENV_VARS_USED) {
        process.env[envVar] = 'test-key';
      }
      process.env.AZURE_OPENAI_BASE_URL = 'https://tenant.openai.azure.com/';

      const configured = getConfiguredProviders();
      expect(configured).toHaveLength(13);
    });
  });
});
