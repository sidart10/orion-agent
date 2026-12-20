import { describe, expect, it } from 'vitest';
import {
  scoreVaultIndexChange,
} from '../../../../src-tauri/sidecar/vault-index/relevance-score.mjs';

describe('vault-index relevance score', () => {
  it('scores material changes and skips generated/internal paths', () => {
    const material = scoreVaultIndexChange({ path: 'Resources/research/new.md', kind: 'added' });
    expect(material.score).toBe(7);
    expect(material.action).toBe('enqueue-soon');
    expect(material.reasons).toEqual(expect.arrayContaining(['added', 'material:markdown']));
    expect(scoreVaultIndexChange({ path: 'Resources/research/new.md', kind: 'added', manual: true }).action).toBe('run-immediately');
    expect(scoreVaultIndexChange({ path: '.orion/logs/session.md', kind: 'added' }).action).toBe('skip');
    expect(scoreVaultIndexChange({ path: '.orion/vault-index-maintenance/queue/pending.json', kind: 'updated' }).action).toBe('skip');
  });
});
