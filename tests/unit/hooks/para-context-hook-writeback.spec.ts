/**
 * Tests for PARA Context Hook — Knowledge Write-Back Nudge
 *
 * The write-back nudge fires in evaluateConditions() when:
 * - A high-confidence classification match exists (not inbox type)
 * - input.messageNumber >= 3
 *
 * The nudge text contains "Write To" and "persist it" from the
 * knowledge-writeback.md reminder template.
 */

import { describe, it, expect } from 'vitest';

// Dynamic import to avoid module-level side effects
async function loadModule() {
  return await import('../../../src-tauri/sidecar/hooks/para-context-hook.mjs');
}

describe('knowledge write-back nudge', () => {
  it('appears for high-confidence match after message #3', async () => {
    const mod = await loadModule();
    const state = {
      exists: true,
      entities: [],
      activeProjects: [],
      approachingDeadlines: [],
      staleProjects: [],
      completedNotArchived: [],
      overdueReviews: [],
    };
    const input = { prompt: 'test', messageNumber: '5' };
    const classifications = [
      {
        entity: { type: 'project', name: 'Alpha', path: '/tmp/alpha', slug: 'alpha' },
        confidence: 'high',
        matchCount: 3,
      },
    ];

    const result = mod.evaluateConditions(state, input, classifications);
    const hasWriteback = result.some(
      (r: string) => r.includes('persist it') || r.includes('Write To') || r.includes('knowledge'),
    );
    expect(hasWriteback).toBe(true);
  });

  it('no nudge on messages 1-2', async () => {
    const mod = await loadModule();
    const state = {
      exists: true,
      entities: [],
      activeProjects: [],
      approachingDeadlines: [],
      staleProjects: [],
      completedNotArchived: [],
      overdueReviews: [],
    };
    const input = { prompt: 'test', messageNumber: '2' };
    const classifications = [
      {
        entity: { type: 'project', name: 'Alpha', path: '/tmp/alpha', slug: 'alpha' },
        confidence: 'high',
        matchCount: 3,
      },
    ];

    const result = mod.evaluateConditions(state, input, classifications);
    const hasWriteback = result.some(
      (r: string) => r.includes('persist it') || r.includes('Write To') || r.includes('knowledge'),
    );
    expect(hasWriteback).toBe(false);
  });

  it('no nudge for inbox items', async () => {
    const mod = await loadModule();
    const state = {
      exists: true,
      entities: [],
      activeProjects: [],
      approachingDeadlines: [],
      staleProjects: [],
      completedNotArchived: [],
      overdueReviews: [],
    };
    const input = { prompt: 'test', messageNumber: '5' };
    const classifications = [
      {
        entity: { type: 'inbox', name: 'quick-note', path: '/tmp/inbox/quick-note', slug: 'quick-note' },
        confidence: 'high',
        matchCount: 3,
      },
    ];

    const result = mod.evaluateConditions(state, input, classifications);
    const hasWriteback = result.some(
      (r: string) => r.includes('persist it') || r.includes('Write To') || r.includes('knowledge'),
    );
    expect(hasWriteback).toBe(false);
  });

  it('no nudge for low/medium confidence matches', async () => {
    const mod = await loadModule();
    const state = {
      exists: true,
      entities: [],
      activeProjects: [],
      approachingDeadlines: [],
      staleProjects: [],
      completedNotArchived: [],
      overdueReviews: [],
    };
    const input = { prompt: 'test', messageNumber: '5' };
    const classifications = [
      {
        entity: { type: 'project', name: 'Alpha', path: '/tmp/alpha', slug: 'alpha' },
        confidence: 'medium',
        matchCount: 2,
      },
    ];

    const result = mod.evaluateConditions(state, input, classifications);
    const hasWriteback = result.some(
      (r: string) => r.includes('persist it') || r.includes('Write To') || r.includes('knowledge'),
    );
    expect(hasWriteback).toBe(false);
  });
});
