import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { buildVaultIndexEvidencePacket } from '../../../../src-tauri/sidecar/vault-index/evidence-packet.mjs';
import { scanVaultBundle } from '../../../../src-tauri/sidecar/vault-index/scanner.mjs';

const root = join(process.cwd(), 'tests', 'fixtures', 'vault-index-maintenance', 'resources-vault');

describe('vault-index evidence packet', () => {
  it('summarizes denied sources without leaking denied contents', () => {
    const scan = scanVaultBundle(root, { path: 'Resources/research' });
    const packet = buildVaultIndexEvidencePacket(scan);

    expect(packet.evidenceHash).toMatch(/^sha256:/);
    expect(packet.denied.count).toBeGreaterThan(0);
    expect(packet.sessionLogExclusion.excluded).toBe(true);
    expect(JSON.stringify(packet)).not.toContain('synthetic session log');
    expect(JSON.stringify(packet)).not.toContain('not-a-real-key');
    expect(JSON.stringify(packet.denied.examples)).not.toContain('private.pem');
  });

  it('does not expose generated log.md as model evidence', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'orion-vault-index-evidence-'));
    cpSync(root, tempRoot, { recursive: true });
    try {
      writeFileSync(
        join(tempRoot, 'Resources', 'research', 'log.md'),
        '# Research Log\n\n<!-- orion:log-event id="evt" evidence="sha256:x" -->\n- generated chronology\n',
      );
      const packet = buildVaultIndexEvidencePacket(scanVaultBundle(tempRoot, { path: 'Resources/research' }));
      expect(packet.entries.map((entry: any) => entry.path)).not.toContain('Resources/research/log.md');
      expect(packet.snippets.map((snippet: any) => snippet.path)).not.toContain('Resources/research/log.md');
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });
});
