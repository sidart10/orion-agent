/**
 * Langfuse Prompt Management Tests
 *
 * Tests for getDefaultSystemPrompt (the only remaining prompt function).
 * buildSystemPromptWithLabel, fetchSystemPromptFromLangfuse, clearPromptCache,
 * and getPromptCacheStats were removed as dead code (the Langfuse prompt fetch
 * path was broken and never worked in ESM).
 */

import { describe, it, expect } from 'vitest';

import {
  getDefaultSystemPrompt,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Prompt Management', () => {
  describe('getDefaultSystemPrompt', () => {
    it('should return default prompt structure', () => {
      const prompt = getDefaultSystemPrompt();

      expect(prompt).toHaveProperty('type', 'preset');
      expect(prompt).toHaveProperty('preset', 'claude_code');
      expect(prompt).toHaveProperty('append');
      // Identity copy dropped the "Butler" product suffix — the prompt now
      // introduces "Orion" directly (00-identity.md)
      expect(prompt.append).toContain('Orion');
    });

    it('should include chief-of-staff identity', () => {
      const prompt = getDefaultSystemPrompt();

      // Identity copy evolved from "Strategic partner" to "chief of staff"
      // (system prompt philosophy — SOUL-level identity)
      expect(prompt.append).toContain('chief of staff');
    });

    it('should include PARA organization guidance', () => {
      const prompt = getDefaultSystemPrompt();

      expect(prompt.append).toContain('PARA');
      expect(prompt.append).toContain('orion para');
    });
  });
});

describe('Prompt Command Options', () => {
  it('should define options structure for prompt labels', () => {
    interface PromptOptions {
      langfusePromptLabel?: string;
      userName?: string;
      context?: string;
      systemPrompt?: {
        type: string;
        preset?: string;
        append?: string;
        content?: string;
      };
    }

    const options: PromptOptions = {
      langfusePromptLabel: 'production',
      userName: 'developer',
    };

    expect(options.langfusePromptLabel).toBe('production');
    expect(options.userName).toBe('developer');
    expect(options.context).toBeUndefined();
  });

  it('should support context field for prompt interpolation', () => {
    interface PromptOptions {
      langfusePromptLabel?: string;
      userName?: string;
      context?: string;
    }

    const options: PromptOptions = {
      context: 'Working on a TypeScript project',
    };

    expect(options.context).toBe('Working on a TypeScript project');
  });
});
