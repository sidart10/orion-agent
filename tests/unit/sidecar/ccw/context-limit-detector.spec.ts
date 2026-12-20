/**
 * Context Limit Detector Tests
 *
 * Verifies detection of natural language context-limit patterns
 * in last_assistant_message (SDK 0.2.76+ StopHookInput contract).
 */

import { describe, it, expect } from 'vitest';
import {
  isContextLimitStop,
  getMatchingContextPattern,
  getAllMatchingContextPatterns,
} from '../../../../src-tauri/sidecar/ccw/hooks/context-limit-detector.mjs';

describe('isContextLimitStop', () => {
  it('returns false for undefined context', () => {
    expect(isContextLimitStop(undefined)).toBe(false);
  });

  it('returns false for empty context', () => {
    expect(isContextLimitStop({})).toBe(false);
  });

  it('returns false for normal stop (no context-limit language)', () => {
    expect(isContextLimitStop({ stop_hook_active: true, last_assistant_message: 'Task complete.' })).toBe(false);
  });

  it('returns false when stop_hook_active is false (user-initiated stop)', () => {
    expect(isContextLimitStop({ stop_hook_active: false, last_assistant_message: 'I\'m running low on context' })).toBe(false);
  });

  it('returns false when stop_hook_active is missing', () => {
    expect(isContextLimitStop({ last_assistant_message: 'running low on context' })).toBe(false);
  });

  // All 10 natural language patterns
  const patterns = [
    'running low on context',
    'context window',
    'context limit',
    'running out of context',
    'conversation is getting long',
    'approaching the limit',
    'nearing the end of',
    'context is getting full',
    'token limit',
    "won't be able to continue much longer",
  ];

  for (const pattern of patterns) {
    it(`detects "${pattern}" in last_assistant_message`, () => {
      expect(isContextLimitStop({
        stop_hook_active: true,
        last_assistant_message: `I should mention that I'm ${pattern} so let me wrap up.`,
      })).toBe(true);
    });
  }

  it('is case-insensitive', () => {
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'I am RUNNING LOW ON CONTEXT so let me summarize.',
    })).toBe(true);
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'The Token Limit is approaching.',
    })).toBe(true);
  });

  it('matches substrings in longer messages', () => {
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'I notice our context window is nearly full. Let me summarize the key points before we run out.',
    })).toBe(true);
  });
});

describe('getMatchingContextPattern', () => {
  it('returns null for no match', () => {
    expect(getMatchingContextPattern({
      stop_hook_active: true,
      last_assistant_message: 'All done!',
    })).toBeNull();
  });

  it('returns the first matching pattern', () => {
    expect(getMatchingContextPattern({
      stop_hook_active: true,
      last_assistant_message: 'We are hitting the context limit.',
    })).toBe('context limit');
  });

  it('returns null for undefined context', () => {
    expect(getMatchingContextPattern(undefined)).toBeNull();
  });

  it('returns null when stop_hook_active is false', () => {
    expect(getMatchingContextPattern({
      stop_hook_active: false,
      last_assistant_message: 'running low on context',
    })).toBeNull();
  });
});

describe('getAllMatchingContextPatterns', () => {
  it('returns empty array for no match', () => {
    expect(getAllMatchingContextPatterns({
      stop_hook_active: true,
      last_assistant_message: 'Task finished successfully.',
    })).toEqual([]);
  });

  it('returns multiple patterns when message contains several', () => {
    const result = getAllMatchingContextPatterns({
      stop_hook_active: true,
      last_assistant_message: 'The context window is nearly full and we are approaching the token limit.',
    });
    expect(result).toContain('context window');
    expect(result).toContain('token limit');
  });

  it('returns empty array when stop_hook_active is false', () => {
    expect(getAllMatchingContextPatterns({
      stop_hook_active: false,
      last_assistant_message: 'running low on context and hitting the context limit',
    })).toEqual([]);
  });
});
