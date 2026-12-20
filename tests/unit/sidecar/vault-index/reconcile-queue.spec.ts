import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  enqueueVaultIndexMaintenance,
  readReconcileQueue,
} from '../../../../src-tauri/sidecar/vault-index/reconcile-queue.mjs';

describe('vault-index reconcile queue', () => {
  it('skips generated index writes and enqueues material content changes', () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-vault-index-queue-'));
    try {
      const generated = enqueueVaultIndexMaintenance(root, 'Resources/research', [
        { kind: 'generated_vault_index_write', path: 'Resources/research/index.md' },
      ]);
      expect(generated.enqueued).toBe(false);
      expect(generated.scored.action).toBe('noop');
      expect(readReconcileQueue(root).items).toEqual([]);

      const material = enqueueVaultIndexMaintenance(root, 'Resources/research', [
        { kind: 'file_added', path: 'Resources/research/ga4.md' },
      ]);
      expect(material.enqueued).toBe(true);
      expect(material.scored.action).toBe('enqueue-soon');
      expect(material.scored.reasons).toEqual(expect.arrayContaining(['file_added', 'material:markdown']));
      expect(readReconcileQueue(root).items[0]).toMatchObject({
        bundlePath: 'Resources/research',
        action: 'enqueue-soon',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
