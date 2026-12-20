import { describe, expect, it } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildVaultIndexEvidencePacket } from '../../../../src-tauri/sidecar/vault-index/evidence-packet.mjs';
import { buildEvidenceOnlyProposal } from '../../../../src-tauri/sidecar/vault-index/proposal-runner.mjs';
import { applyVaultIndexRepair } from '../../../../src-tauri/sidecar/vault-index/reconcile.mjs';
import { scanVaultBundle } from '../../../../src-tauri/sidecar/vault-index/scanner.mjs';

const fixture = join(process.cwd(), 'tests', 'fixtures', 'vault-index-maintenance', 'resources-vault');

describe('vault-index repair', () => {
  it('dry-run writes nothing and write preserves user body outside managed region', () => {
    const root = mkdtempSync(join(tmpdir(), 'orion-vault-index-'));
    cpSync(fixture, root, { recursive: true });
    try {
      const scan = scanVaultBundle(root, { path: 'Resources/research' });
      const packet = buildVaultIndexEvidencePacket(scan);
      const proposal = buildEvidenceOnlyProposal(packet);
      const indexPath = join(root, 'Resources', 'research', 'index.md');
      const before = readFileSync(indexPath, 'utf-8');

      const dryRun = applyVaultIndexRepair({ vaultRoot: root, scan, evidencePacket: packet, proposal, dryRun: true });
      expect(dryRun.changes.length).toBe(1);
      expect(readFileSync(indexPath, 'utf-8')).toBe(before);

      const write = applyVaultIndexRepair({ vaultRoot: root, scan, evidencePacket: packet, proposal, dryRun: false });
      expect(write.written.length).toBe(1);
      const after = readFileSync(indexPath, 'utf-8');
      expect(after).toContain('# Research');
      expect(after).toContain('<!-- orion:contents:start');
      expect(after).toContain('GA4 BigQuery Export Notes');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
