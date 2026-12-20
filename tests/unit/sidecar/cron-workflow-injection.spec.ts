/**
 * Cron Workflow Injection Tests
 *
 * Tests for the automation-as-skill workflow injection feature:
 *
 * buildAgentPrompt (executor.mjs) — converts payload.workflow into structured
 * agent prompt with XML tags and framing instructions.
 */

import { describe, it, expect } from 'vitest';

// =============================================================================
// Import buildAgentPrompt from executor
// =============================================================================

import { buildAgentPrompt } from '../../../src-tauri/sidecar/cron/executor.mjs';

// =============================================================================
// buildAgentPrompt tests
// =============================================================================

describe('buildAgentPrompt', () => {
  it('returns payload.message unchanged for legacy payload (no workflow)', () => {
    const payload = { message: 'Review my inbox every morning' };
    const result = buildAgentPrompt(payload);
    expect(result).toBe('Review my inbox every morning');
  });

  it('wraps workflow in <automation-workflow> XML tags', () => {
    const payload = {
      message: 'ignored',
      workflow: 'Step 1: Search emails\nStep 2: Summarize',
    };
    const result = buildAgentPrompt(payload);
    expect(result).toContain('<automation-workflow>');
    expect(result).toContain('</automation-workflow>');
    expect(result).toContain('Step 1: Search emails\nStep 2: Summarize');
  });

  it('includes "Follow each step exactly" framing for workflow payload', () => {
    const payload = {
      message: 'ignored',
      workflow: 'Step 1: Do something',
    };
    const result = buildAgentPrompt(payload);
    expect(result).toMatch(/follow each step exactly/i);
  });

  it('includes error handling instruction for workflow payload', () => {
    const payload = {
      message: 'ignored',
      workflow: 'Step 1: Fetch data\nStep 2: Send email',
    };
    const result = buildAgentPrompt(payload);
    expect(result).toMatch(/error handling/i);
  });

  it('falls back to message when workflow is empty string (falsy)', () => {
    const payload = { message: 'Fallback prompt text', workflow: '' };
    const result = buildAgentPrompt(payload);
    expect(result).toBe('Fallback prompt text');
  });

  it('uses workflow, not message, when both are present', () => {
    const payload = {
      message: 'This is the legacy message',
      workflow: 'Step 1: Use this workflow instead',
    };
    const result = buildAgentPrompt(payload);
    expect(result).toContain('Step 1: Use this workflow instead');
    expect(result).not.toContain('This is the legacy message');
  });
});
