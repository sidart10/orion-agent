import { describe, expect, it } from 'vitest';
import { proposeVaultIndexMaintenance } from '../../../../src-tauri/sidecar/vault-index/proposal-runner.mjs';

describe('vault-index proposal runner', () => {
  it('uses an injected no-tools model boundary and validates structured output', async () => {
    const evidencePacket = {
      bundle: { path: 'Resources/research', name: 'Research' },
      entries: [{ evidenceId: 'file:a', path: 'Resources/research/ga4.md', kind: 'markdown' }],
      events: [],
      deniedCounts: {},
    };
    let seenTools: unknown = null;
    let seenSchema: unknown = null;
    const result = await proposeVaultIndexMaintenance({
      evidencePacket,
      timeoutMs: 1000,
      modelClient: async (request) => {
        seenTools = request.tools;
        seenSchema = request.schema;
        expect(request.messages.system).toContain('Vault Index Maintenance');
        return {
          schemaVersion: 'vault-index-proposal/v1',
          index: {
            summary: 'Research notes.',
            sections: [
              {
                heading: 'Documents',
                items: [
                  {
                    title: 'GA4',
                    path: './ga4.md',
                    description: 'Schema note.',
                    evidenceIds: ['file:a'],
                  },
                ],
              },
            ],
          },
          log: { events: [] },
        };
      },
    });

    expect(seenTools).toEqual([]);
    expect(seenSchema).toBe('vault-index-maintenance-proposal-v1');
    expect(result.index.summary).toBe('Research notes.');
    expect(result.index.sections[0].items[0].evidenceIds).toEqual(['file:a']);
  });
});
