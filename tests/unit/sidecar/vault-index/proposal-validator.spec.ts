import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { buildVaultIndexEvidencePacket } from '../../../../src-tauri/sidecar/vault-index/evidence-packet.mjs';
import { buildEvidenceOnlyProposal } from '../../../../src-tauri/sidecar/vault-index/proposal-runner.mjs';
import { scanVaultBundle } from '../../../../src-tauri/sidecar/vault-index/scanner.mjs';
import { validateVaultIndexProposal } from '../../../../src-tauri/sidecar/vault-index/proposal-validator.mjs';

const root = join(process.cwd(), 'tests', 'fixtures', 'vault-index-maintenance', 'resources-vault');

describe('vault-index proposal validator', () => {
  it('accepts bundle-relative paths backed by evidence ids', () => {
    const packet = buildVaultIndexEvidencePacket(scanVaultBundle(root, { path: 'Resources/research' }));
    const proposal = buildEvidenceOnlyProposal(packet);
    const validation = validateVaultIndexProposal(proposal, packet);
    expect(validation.valid).toBe(true);
  });

  it('rejects invented paths and session-log references', () => {
    const packet = buildVaultIndexEvidencePacket(scanVaultBundle(root, { path: 'Resources/research' }));
    const evidenceId = packet.entries[0].evidenceId;
    const validation = validateVaultIndexProposal({
      index: {
        summary: 'Uses .orion/logs evidence',
        sections: [{
          heading: 'Bad',
          items: [{
            title: 'Invented',
            path: './missing.md',
            description: 'from session logs',
            evidenceIds: [evidenceId],
          }],
        }],
      },
      log: { events: [] },
    }, packet);
    expect(validation.valid).toBe(false);
    expect(validation.errors.map((error: any) => error.code)).toContain('SESSION_LOG_REFERENCE');
    expect(validation.errors.map((error: any) => error.code)).toContain('UNKNOWN_PATH');
    const messages = validation.errors.map((error: any) => error.message).join('\n');
    expect(messages).toContain('forbidden');
    expect(messages).toContain('not present in evidence');
  });

  it('rejects generated log.md references even when present in legacy evidence', () => {
    const packet = buildVaultIndexEvidencePacket(scanVaultBundle(root, { path: 'Resources/research' }));
    const evidenceId = packet.entries[0].evidenceId;
    const legacyPacket = {
      ...packet,
      entries: [
        ...packet.entries,
        {
          evidenceId: 'file:log',
          kind: 'log',
          path: 'Resources/research/log.md',
          relativePath: 'Resources/research/log.md',
        },
      ],
    };
    const validation = validateVaultIndexProposal({
      index: {
        summary: 'Research notes.',
        sections: [{
          heading: 'Generated',
          items: [{
            title: 'Log',
            path: './log.md',
            description: 'Generated chronology.',
            evidenceIds: ['file:log'],
          }],
        }],
      },
      log: {
        events: [{
          eventId: 'sha256:event',
          date: '2026-07-07',
          kind: 'Updated',
          text: 'Updated generated log.',
          affectedPaths: ['Resources/research/log.md'],
          evidenceIds: [evidenceId],
        }],
      },
    }, legacyPacket, { includeLog: true });
    expect(validation.valid).toBe(false);
    expect(validation.errors.map((error: any) => error.code)).toContain('GENERATED_LOG_REFERENCE');
  });
});
