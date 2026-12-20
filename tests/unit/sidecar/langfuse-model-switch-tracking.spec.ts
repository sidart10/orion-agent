/**
 * Langfuse Model Switch Tracking Tests
 *
 * Tests for model switch tracking that enriches Langfuse trace metadata
 * when Pi agents switch models mid-query (via switch_model tool).
 *
 * Follows the same module-level accumulator pattern as file tracking
 * (trackFileTouched/getFilesTouched/resetFilesTracking).
 */

import { describe, it, expect, beforeEach } from 'vitest';

import {
  trackModelSwitch,
  getModelSwitches,
  resetModelSwitchTracking,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Model Switch Tracking', () => {
  beforeEach(() => {
    resetModelSwitchTracking();
  });

  describe('trackModelSwitch', () => {
    it('should record a model switch with all fields', () => {
      trackModelSwitch({
        fromProvider: 'google',
        fromModel: 'gemini-2.5-pro',
        toProvider: 'openai',
        toModel: 'gpt-4o',
        source: 'set',
      });

      const switches = getModelSwitches();
      expect(switches).toHaveLength(1);
      expect(switches[0]).toMatchObject({
        fromProvider: 'google',
        fromModel: 'gemini-2.5-pro',
        toProvider: 'openai',
        toModel: 'gpt-4o',
        source: 'set',
      });
    });

    it('should include a timestamp on each entry', () => {
      const before = new Date().toISOString();

      trackModelSwitch({
        fromProvider: 'google',
        fromModel: 'gemini-2.5-flash',
        toProvider: 'openai',
        toModel: 'gpt-4o',
        source: 'set',
      });

      const after = new Date().toISOString();
      const switches = getModelSwitches();

      expect(switches[0].timestamp).toBeDefined();
      expect(switches[0].timestamp >= before).toBe(true);
      expect(switches[0].timestamp <= after).toBe(true);
    });

    it('should handle null fromProvider and fromModel', () => {
      trackModelSwitch({
        fromProvider: null,
        fromModel: null,
        toProvider: 'anthropic',
        toModel: 'claude-sonnet-4-20250514',
        source: 'set',
      });

      const switches = getModelSwitches();
      expect(switches[0].fromProvider).toBeNull();
      expect(switches[0].fromModel).toBeNull();
    });

    it('should accumulate multiple switches in order', () => {
      trackModelSwitch({
        fromProvider: 'google',
        fromModel: 'gemini-2.5-pro',
        toProvider: 'openai',
        toModel: 'gpt-4o',
        source: 'set',
      });

      trackModelSwitch({
        fromProvider: 'openai',
        fromModel: 'gpt-4o',
        toProvider: 'google',
        toModel: 'gemini-2.5-flash',
        source: 'set',
      });

      const switches = getModelSwitches();
      expect(switches).toHaveLength(2);
      expect(switches[0].toProvider).toBe('openai');
      expect(switches[1].toProvider).toBe('google');
    });

    it('should NOT deduplicate identical switches', () => {
      const entry = {
        fromProvider: 'google',
        fromModel: 'gemini-2.5-pro',
        toProvider: 'openai',
        toModel: 'gpt-4o',
        source: 'set',
      };

      trackModelSwitch(entry);
      trackModelSwitch(entry);

      const switches = getModelSwitches();
      expect(switches).toHaveLength(2);
    });
  });

  describe('getModelSwitches', () => {
    it('should return empty array when no switches tracked', () => {
      const switches = getModelSwitches();
      expect(switches).toEqual([]);
    });

    it('should return the same array reference (not a copy)', () => {
      // Unlike files (Set→spread), switches use a plain array.
      // This is intentional — the array is reset per query, so
      // immutability is not required.
      trackModelSwitch({
        fromProvider: 'a',
        fromModel: 'b',
        toProvider: 'c',
        toModel: 'd',
        source: 'set',
      });

      const ref1 = getModelSwitches();
      const ref2 = getModelSwitches();
      expect(ref1).toBe(ref2);
    });
  });

  describe('resetModelSwitchTracking', () => {
    it('should clear all tracked switches', () => {
      trackModelSwitch({
        fromProvider: 'google',
        fromModel: 'gemini-2.5-pro',
        toProvider: 'openai',
        toModel: 'gpt-4o',
        source: 'set',
      });

      expect(getModelSwitches()).toHaveLength(1);

      resetModelSwitchTracking();

      expect(getModelSwitches()).toEqual([]);
    });

    it('should allow new tracking after reset', () => {
      trackModelSwitch({
        fromProvider: 'google',
        fromModel: 'gemini-2.5-pro',
        toProvider: 'openai',
        toModel: 'gpt-4o',
        source: 'set',
      });

      resetModelSwitchTracking();

      trackModelSwitch({
        fromProvider: 'openai',
        fromModel: 'gpt-4o',
        toProvider: 'google',
        toModel: 'gemini-2.5-flash',
        source: 'set',
      });

      const switches = getModelSwitches();
      expect(switches).toHaveLength(1);
      expect(switches[0].toModel).toBe('gemini-2.5-flash');
    });

    it('should be idempotent (calling twice is safe)', () => {
      resetModelSwitchTracking();
      resetModelSwitchTracking();
      expect(getModelSwitches()).toEqual([]);
    });
  });

  describe('cross-query isolation', () => {
    it('should not leak switches between simulated queries', () => {
      // Simulate query 1
      resetModelSwitchTracking();
      trackModelSwitch({
        fromProvider: 'google',
        fromModel: 'gemini-2.5-pro',
        toProvider: 'openai',
        toModel: 'gpt-4o',
        source: 'set',
      });
      const query1Switches = getModelSwitches();
      expect(query1Switches).toHaveLength(1);

      // Simulate query 2 start (reset)
      resetModelSwitchTracking();
      const query2Switches = getModelSwitches();
      expect(query2Switches).toEqual([]);
    });
  });
});
