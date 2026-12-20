import { describe, it, expect, vi, beforeEach } from 'vitest';

describe('Embed After Store', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('isKnowledgeStoreCommand', () => {
    it('returns true for Bash with orion knowledge store command', async () => {
      const { isKnowledgeStoreCommand } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      expect(
        isKnowledgeStoreCommand(
          'Bash',
          { command: 'orion knowledge store "test" --type TIP' },
          false
        )
      ).toBe(true);
    });

    it('returns false for non-Bash tools', async () => {
      const { isKnowledgeStoreCommand } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      expect(
        isKnowledgeStoreCommand(
          'Write',
          { command: 'orion knowledge store "test"' },
          false
        )
      ).toBe(false);
    });

    it('returns false when Bash command is not knowledge store', async () => {
      const { isKnowledgeStoreCommand } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      expect(
        isKnowledgeStoreCommand(
          'Bash',
          { command: 'orion knowledge search "test"' },
          false
        )
      ).toBe(false);
      expect(
        isKnowledgeStoreCommand('Bash', { command: 'ls -la' }, false)
      ).toBe(false);
    });

    it('returns false when tool errored', async () => {
      const { isKnowledgeStoreCommand } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      expect(
        isKnowledgeStoreCommand(
          'Bash',
          { command: 'orion knowledge store "test"' },
          true
        )
      ).toBe(false);
    });

    it('handles missing input gracefully', async () => {
      const { isKnowledgeStoreCommand } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      expect(isKnowledgeStoreCommand('Bash', null as any, false)).toBe(false);
      expect(isKnowledgeStoreCommand('Bash', undefined as any, false)).toBe(false);
      expect(isKnowledgeStoreCommand('Bash', {}, false)).toBe(false);
    });
  });

  describe('triggerEmbedPending', () => {
    it('calls invoke with memory_embed_pending and logs on success', async () => {
      const { triggerEmbedPending } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      const mockInvoke = vi
        .fn()
        .mockResolvedValue({ embedded: 1, totalPending: 1 });
      const mockLog = vi.fn();

      await triggerEmbedPending(mockInvoke, mockLog);

      expect(mockInvoke).toHaveBeenCalledWith('memory_embed_pending', {
        batchSize: 5,
      });
      expect(mockLog).toHaveBeenCalledWith(
        expect.stringContaining('Embedded 1')
      );
    });

    it('logs skip when fastembed unavailable', async () => {
      const { triggerEmbedPending } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      const mockInvoke = vi
        .fn()
        .mockResolvedValue({ embedded: 0, skipped: true });
      const mockLog = vi.fn();

      await triggerEmbedPending(mockInvoke, mockLog);

      expect(mockLog).toHaveBeenCalledWith(
        expect.stringContaining('fastembed not available')
      );
    });

    it('catches errors gracefully', async () => {
      const { triggerEmbedPending } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      const mockInvoke = vi.fn().mockRejectedValue(new Error('timeout'));
      const mockLog = vi.fn();

      // Should NOT throw
      await triggerEmbedPending(mockInvoke, mockLog);

      expect(mockLog).toHaveBeenCalledWith(
        expect.stringContaining('Error (non-fatal)')
      );
    });

    it('does not log when no pending chunks', async () => {
      const { triggerEmbedPending } = await import(
        '../../../src-tauri/sidecar/memory/embed-after-store.mjs'
      );
      const mockInvoke = vi
        .fn()
        .mockResolvedValue({ embedded: 0, totalPending: 0 });
      const mockLog = vi.fn();

      await triggerEmbedPending(mockInvoke, mockLog);

      expect(mockLog).not.toHaveBeenCalled();
    });
  });
});
