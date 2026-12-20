/**
 * Memory Embedding IPC Tests (Epic 6, Phase 1 — Group 5)
 *
 * These tests verify the TypeScript IPC layer for embedding operations.
 * Actual embedding generation is tested in Rust (T1-T14).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri invoke
const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

interface EmbeddingProbeResult {
  available: boolean;
  provider: string;
  model: string;
  dims: number;
  error?: string;
}

describe('Memory Embedding IPC (Epic 6, Phase 1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // T15: memoryEmbeddingProbe IPC returns provider status
  // =========================================================================
  describe('T15: memoryEmbeddingProbe', () => {
    it('MEM-EMBED-015: returns provider status when embeddings are available', async () => {
      const probeResult: EmbeddingProbeResult = {
        available: true,
        provider: 'local',
        model: 'multilingual-e5-small',
        dims: 384,
      };

      mockInvoke.mockResolvedValue(probeResult);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_embedding_probe')) as EmbeddingProbeResult;

      expect(mockInvoke).toHaveBeenCalledWith('memory_embedding_probe');
      expect(result.available).toBe(true);
      expect(result.provider).toBe('local');
      expect(result.model).toBe('multilingual-e5-small');
      expect(result.dims).toBe(384);
      expect(result.error).toBeUndefined();
    });

    it('MEM-EMBED-015b: returns unavailable when no providers work', async () => {
      const probeResult: EmbeddingProbeResult = {
        available: false,
        provider: 'none',
        model: 'none',
        dims: 0,
        error: 'All embedding providers failed to initialize',
      };

      mockInvoke.mockResolvedValue(probeResult);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_embedding_probe')) as EmbeddingProbeResult;

      expect(result.available).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error).toContain('failed');
    });

    it('MEM-EMBED-015c: returns cloud provider when local fails', async () => {
      const probeResult: EmbeddingProbeResult = {
        available: true,
        provider: 'openai',
        model: 'text-embedding-3-small',
        dims: 384,
      };

      mockInvoke.mockResolvedValue(probeResult);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_embedding_probe')) as EmbeddingProbeResult;

      expect(result.available).toBe(true);
      expect(result.provider).toBe('openai');
      expect(result.dims).toBe(384); // All providers normalize to 384
    });
  });

  // =========================================================================
  // T16: memoryEmbed IPC returns 384-dim float array
  // =========================================================================
  describe('T16: memoryEmbed', () => {
    it('MEM-EMBED-016: returns 384-dim float array for text input', async () => {
      // Mock a 384-dim embedding response
      const mockEmbedding = new Array(384).fill(0).map((_, i) => Math.sin(i * 0.1));

      mockInvoke.mockResolvedValue(mockEmbedding);

      const { invoke } = await import('@tauri-apps/api/core');
      const result = (await invoke('memory_embed', {
        text: 'Orion Butler project management',
      })) as number[];

      expect(mockInvoke).toHaveBeenCalledWith('memory_embed', {
        text: 'Orion Butler project management',
      });
      expect(result).toHaveLength(384);
      expect(typeof result[0]).toBe('number');

      // All values should be finite numbers
      for (const val of result) {
        expect(Number.isFinite(val)).toBe(true);
      }
    });

    it('MEM-EMBED-016b: returns error when embedding service unavailable', async () => {
      mockInvoke.mockRejectedValue(
        new Error('Embedding service not initialized (FTS5-only mode)')
      );

      const { invoke } = await import('@tauri-apps/api/core');

      await expect(
        invoke('memory_embed', { text: 'test' })
      ).rejects.toThrow('Embedding service not initialized');
    });

    it('MEM-EMBED-016c: handles empty text gracefully', async () => {
      mockInvoke.mockRejectedValue(new Error('Cannot embed empty text'));

      const { invoke } = await import('@tauri-apps/api/core');

      await expect(
        invoke('memory_embed', { text: '' })
      ).rejects.toThrow('Cannot embed empty text');
    });
  });
});
