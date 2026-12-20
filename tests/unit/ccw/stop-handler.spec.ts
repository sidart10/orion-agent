/**
 * CCW Stop Handler Tests
 *
 * Tests the 2 surviving stop DETECTORS. The `handleStop` routing block that
 * used to live here went with `ccw/hooks/stop-handler.mjs` in Spec 9 Task 15:
 * its CCW-mode gate could never open (`activateMode` has no callers), and the
 * Claude Stop-hook that registered it was deleted in Task 12.
 *
 * The detectors themselves are NOT dead — `ccw/index.mjs` re-exports both.
 */

import { describe, it, expect } from 'vitest';

// Direct imports from .mjs — vitest handles ESM natively
import {
  isContextLimitStop,
  getMatchingContextPattern,
  getAllMatchingContextPatterns,
} from '../../../src-tauri/sidecar/ccw/hooks/context-limit-detector.mjs';

import {
  isUserAbort,
  shouldAllowContinuation,
  getMatchingAbortPattern,
  getAllMatchingAbortPatterns,
} from '../../../src-tauri/sidecar/ccw/hooks/user-abort-detector.mjs';


// =============================================================================
// context-limit-detector
// =============================================================================

describe('context-limit-detector', () => {
  it('returns false when stop_hook_active is false (user stopped)', () => {
    // Even if the message mentions context limits, user-initiated stops are not context limits
    expect(isContextLimitStop({
      stop_hook_active: false,
      last_assistant_message: 'I\'m running low on context and may not be able to continue.',
    })).toBe(false);
  });

  it('returns true when last_assistant_message contains context-limit pattern', () => {
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'I\'m running low on context and may not be able to continue much longer.',
    })).toBe(true);
  });

  it('returns false when last_assistant_message has no context-limit language', () => {
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'I\'ve completed all the tasks you asked for.',
    })).toBe(false);
  });

  it('returns false when last_assistant_message is empty', () => {
    expect(isContextLimitStop({ stop_hook_active: true })).toBe(false);
  });

  it('returns false when context is null', () => {
    expect(isContextLimitStop(null)).toBe(false);
  });

  it('returns false when context is undefined', () => {
    expect(isContextLimitStop(undefined)).toBe(false);
  });

  it('matches "context window" pattern', () => {
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'We\'re approaching the context window limit.',
    })).toBe(true);
  });

  it('matches "token limit" pattern', () => {
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'I\'m nearing the token limit for this conversation.',
    })).toBe(true);
  });

  it('matches "conversation is getting long" pattern', () => {
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'This conversation is getting long, we should wrap up.',
    })).toBe(true);
  });

  it('is case-insensitive for pattern matching', () => {
    expect(isContextLimitStop({
      stop_hook_active: true,
      last_assistant_message: 'I\'m RUNNING LOW ON CONTEXT right now.',
    })).toBe(true);
  });

  describe('getMatchingContextPattern', () => {
    it('returns first matching pattern', () => {
      const pattern = getMatchingContextPattern({
        stop_hook_active: true,
        last_assistant_message: 'We\'re approaching the context limit.',
      });
      expect(pattern).toBe('context limit');
    });

    it('returns null when stop_hook_active is false', () => {
      expect(getMatchingContextPattern({
        stop_hook_active: false,
        last_assistant_message: 'context limit reached',
      })).toBeNull();
    });

    it('returns null when no pattern matches', () => {
      expect(getMatchingContextPattern({
        stop_hook_active: true,
        last_assistant_message: 'All done!',
      })).toBeNull();
    });
  });

  describe('getAllMatchingContextPatterns', () => {
    it('returns all matching patterns from a message', () => {
      const patterns = getAllMatchingContextPatterns({
        stop_hook_active: true,
        last_assistant_message: 'The context window is full and we hit the context limit.',
      });
      expect(patterns).toContain('context window');
      expect(patterns).toContain('context limit');
      expect(patterns.length).toBeGreaterThanOrEqual(2);
    });

    it('returns empty array when stop_hook_active is false', () => {
      expect(getAllMatchingContextPatterns({
        stop_hook_active: false,
        last_assistant_message: 'context limit',
      })).toEqual([]);
    });
  });
});

// =============================================================================
// user-abort-detector
// =============================================================================

describe('user-abort-detector', () => {
  it('returns true when stop_hook_active is false', () => {
    expect(isUserAbort({ stop_hook_active: false })).toBe(true);
  });

  it('returns false when stop_hook_active is true', () => {
    expect(isUserAbort({ stop_hook_active: true })).toBe(false);
  });

  it('returns false when context is null', () => {
    expect(isUserAbort(null)).toBe(false);
  });

  it('returns false when context is undefined', () => {
    expect(isUserAbort(undefined)).toBe(false);
  });

  it('returns false when stop_hook_active is not present (defaults to true)', () => {
    // Missing field defaults to true (agent stopped normally)
    expect(isUserAbort({})).toBe(false);
  });

  it('returns true when stop_hook_active is explicitly false with a message', () => {
    expect(isUserAbort({
      stop_hook_active: false,
      last_assistant_message: 'I was working on...',
    })).toBe(true);
  });

  describe('shouldAllowContinuation', () => {
    it('blocks continuation when user aborted', () => {
      expect(shouldAllowContinuation({ stop_hook_active: false })).toBe(false);
    });

    it('allows continuation when agent stopped normally', () => {
      expect(shouldAllowContinuation({ stop_hook_active: true })).toBe(true);
    });
  });

  describe('getMatchingAbortPattern', () => {
    it('returns pattern when user aborted', () => {
      expect(getMatchingAbortPattern({ stop_hook_active: false })).toBe('stop_hook_active_false');
    });

    it('returns null when not a user abort', () => {
      expect(getMatchingAbortPattern({ stop_hook_active: true })).toBeNull();
    });
  });

  describe('getAllMatchingAbortPatterns', () => {
    it('returns array with pattern when user aborted', () => {
      expect(getAllMatchingAbortPatterns({ stop_hook_active: false })).toEqual(['stop_hook_active_false']);
    });

    it('returns empty array when not a user abort', () => {
      expect(getAllMatchingAbortPatterns({ stop_hook_active: true })).toEqual([]);
    });
  });
});
