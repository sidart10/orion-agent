/**
 * Langfuse Intent Classification Tests
 *
 * TDD RED Phase: Tests for classifyIntent() function that categorizes
 * user queries for Langfuse trace metadata.
 *
 * These tests will FAIL because:
 * - The module 'src-tauri/sidecar/observability/langfuse-helpers.mjs' does not exist yet
 *
 * Intent categories for Langfuse v4 SDK:
 * - debugging: Error analysis, troubleshooting
 * - code_generation: Creating new code
 * - question_answering: Factual questions
 * - refactoring: Improving existing code
 * - general: Default/uncategorized
 */

import { describe, it, expect } from 'vitest';

// This import will FAIL - module doesn't exist yet
import { classifyIntent } from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('classifyIntent', () => {
  describe('debugging intent', () => {
    it('should classify "fix this error" as debugging', () => {
      const result = classifyIntent('fix this error in my code');
      expect(result).toBe('debugging');
    });

    it('should classify "why is this failing" as debugging', () => {
      const result = classifyIntent('why is this test failing?');
      expect(result).toBe('debugging');
    });

    it('should classify "debug the crash" as debugging', () => {
      const result = classifyIntent('debug the crash in production');
      expect(result).toBe('debugging');
    });

    it('should classify "troubleshoot" queries as debugging', () => {
      const result = classifyIntent('troubleshoot this connection issue');
      expect(result).toBe('debugging');
    });

    it('should classify "what went wrong" as debugging', () => {
      const result = classifyIntent('what went wrong with the deployment?');
      expect(result).toBe('debugging');
    });
  });

  describe('code_generation intent', () => {
    it('should classify "create a function" as code_generation', () => {
      const result = classifyIntent('create a function to sort arrays');
      expect(result).toBe('code_generation');
    });

    it('should classify "write a test" as code_generation', () => {
      const result = classifyIntent('write a test for this component');
      expect(result).toBe('code_generation');
    });

    it('should classify "implement feature" as code_generation', () => {
      const result = classifyIntent('implement a new authentication feature');
      expect(result).toBe('code_generation');
    });

    it('should classify "add new endpoint" as code_generation', () => {
      const result = classifyIntent('add a new REST endpoint for users');
      expect(result).toBe('code_generation');
    });

    it('should classify "generate code" as code_generation', () => {
      const result = classifyIntent('generate code for a database schema');
      expect(result).toBe('code_generation');
    });
  });

  describe('question_answering intent', () => {
    it('should classify "what is" questions as question_answering', () => {
      const result = classifyIntent('what is the difference between let and const?');
      expect(result).toBe('question_answering');
    });

    it('should classify "how does X work" as question_answering', () => {
      const result = classifyIntent('how does the event loop work in Node.js?');
      expect(result).toBe('question_answering');
    });

    it('should classify "explain" queries as question_answering', () => {
      const result = classifyIntent('explain the SOLID principles');
      expect(result).toBe('question_answering');
    });

    it('should classify "why should I" as question_answering', () => {
      const result = classifyIntent('why should I use TypeScript over JavaScript?');
      expect(result).toBe('question_answering');
    });

    it('should classify "can you tell me" as question_answering', () => {
      const result = classifyIntent('can you tell me about React hooks?');
      expect(result).toBe('question_answering');
    });
  });

  describe('refactoring intent', () => {
    it('should classify "refactor this code" as refactoring', () => {
      const result = classifyIntent('refactor this code to use async/await');
      expect(result).toBe('refactoring');
    });

    it('should classify "improve performance" as refactoring', () => {
      const result = classifyIntent('improve the performance of this function');
      expect(result).toBe('refactoring');
    });

    it('should classify "optimize" queries as refactoring', () => {
      const result = classifyIntent('optimize this database query');
      expect(result).toBe('refactoring');
    });

    it('should classify "clean up" as refactoring', () => {
      const result = classifyIntent('clean up this messy code');
      expect(result).toBe('refactoring');
    });

    it('should classify "simplify" as refactoring', () => {
      const result = classifyIntent('simplify this complex logic');
      expect(result).toBe('refactoring');
    });
  });

  describe('general intent (fallback)', () => {
    it('should classify ambiguous queries as general', () => {
      const result = classifyIntent('hello');
      expect(result).toBe('general');
    });

    it('should classify empty string as general', () => {
      const result = classifyIntent('');
      expect(result).toBe('general');
    });

    it('should classify unrelated queries as general', () => {
      const result = classifyIntent('what time is it?');
      expect(result).toBe('general');
    });

    it('should be case insensitive', () => {
      const result = classifyIntent('CREATE A FUNCTION');
      expect(result).toBe('code_generation');
    });

    it('should handle mixed intent signals by prioritizing first match', () => {
      // "fix" appears first, so should be debugging
      const result = classifyIntent('fix the function and create a test');
      expect(result).toBe('debugging');
    });
  });
});
