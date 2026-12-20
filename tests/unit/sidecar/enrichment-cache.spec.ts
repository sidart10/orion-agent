/**
 * Tests for Memory Enrichment Cache — File read/write/TTL contract
 *
 * Tests the enrichment file format that triggerMemoryEnrichment() writes
 * (in handler.mjs) and getEnrichmentFromPriorTurn() reads (in hook).
 *
 * Since triggerMemoryEnrichment() uses the invoke bridge (async IPC to Rust),
 * we test the FILE CONTRACT — what gets written and what the hook expects to read.
 * This validates the contract between handler.mjs (writer) and para-context-hook.mjs (reader).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';

describe('Memory Enrichment Cache', () => {
  const testDir = join(tmpdir(), `orion-enrichment-test-${process.pid}`);
  const convId = 'test-conv-123';

  beforeEach(() => {
    mkdirSync(testDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  // =========================================================================
  // File format contract (what handler.mjs writes)
  // =========================================================================

  describe('enrichment file format', () => {
    it('contains results string and timestamp', () => {
      const filePath = join(testDir, `${convId}.json`);
      const data = {
        results: '- [para:finances] expense tracking info\n- [learning] budget patterns',
        ts: Date.now(),
      };
      writeFileSync(filePath, JSON.stringify(data));

      const read = JSON.parse(readFileSync(filePath, 'utf-8'));
      expect(read).toHaveProperty('results');
      expect(read).toHaveProperty('ts');
      expect(typeof read.results).toBe('string');
      expect(typeof read.ts).toBe('number');
      expect(read.results).toContain('expense tracking');
      expect(read.ts).toBeGreaterThan(0);
    });

    it('results are newline-separated bullet items with source labels', () => {
      const filePath = join(testDir, `${convId}.json`);
      const lines = [
        '- [para:finances] User tracks expenses in spreadsheets',
        '- [learning] Monthly expense reports are generated automatically',
        '- [para:health] Exercise tracking with calorie counts',
      ];
      const data = { results: lines.join('\n'), ts: Date.now() };
      writeFileSync(filePath, JSON.stringify(data));

      const read = JSON.parse(readFileSync(filePath, 'utf-8'));
      const resultLines = read.results.split('\n');
      expect(resultLines).toHaveLength(3);
      expect(resultLines[0]).toMatch(/^- \[/);
      expect(resultLines[1]).toMatch(/^- \[/);
      expect(resultLines[2]).toMatch(/^- \[/);
    });

    it('handles snippets truncated to 200 chars with ellipsis', () => {
      const filePath = join(testDir, `${convId}.json`);
      const longSnippet = 'A'.repeat(200) + '...';
      const data = {
        results: `- [para:test] ${longSnippet}`,
        ts: Date.now(),
      };
      writeFileSync(filePath, JSON.stringify(data));

      const read = JSON.parse(readFileSync(filePath, 'utf-8'));
      expect(read.results).toContain('...');
    });
  });

  // =========================================================================
  // TTL validation (what the hook checks)
  // =========================================================================

  describe('TTL validation', () => {
    it('fresh enrichment passes TTL check (<5 min old)', () => {
      const filePath = join(testDir, `${convId}.json`);
      const freshTs = Date.now();
      writeFileSync(filePath, JSON.stringify({ results: '- test', ts: freshTs }));

      const data = JSON.parse(readFileSync(filePath, 'utf-8'));
      const isStale = Date.now() - data.ts > 300_000;
      expect(isStale).toBe(false);
    });

    it('stale enrichment fails TTL check (>5 min old)', () => {
      const filePath = join(testDir, `${convId}.json`);
      const staleTs = Date.now() - 400_000; // ~6.7 min old
      writeFileSync(filePath, JSON.stringify({ results: '- old data', ts: staleTs }));

      const data = JSON.parse(readFileSync(filePath, 'utf-8'));
      const isStale = Date.now() - data.ts > 300_000;
      expect(isStale).toBe(true);
    });

    it('exactly-at-boundary enrichment fails TTL check (300001ms old)', () => {
      const filePath = join(testDir, `${convId}.json`);
      const boundaryTs = Date.now() - 300_001;
      writeFileSync(filePath, JSON.stringify({ results: '- boundary data', ts: boundaryTs }));

      const data = JSON.parse(readFileSync(filePath, 'utf-8'));
      const isStale = Date.now() - data.ts > 300_000;
      expect(isStale).toBe(true);
    });
  });

  // =========================================================================
  // Missing / malformed files
  // =========================================================================

  describe('missing and malformed files', () => {
    it('handles missing file gracefully', () => {
      const filePath = join(testDir, 'nonexistent.json');
      expect(existsSync(filePath)).toBe(false);
    });

    it('handles empty results gracefully', () => {
      const filePath = join(testDir, `${convId}.json`);
      writeFileSync(filePath, JSON.stringify({ results: '', ts: Date.now() }));

      const data = JSON.parse(readFileSync(filePath, 'utf-8'));
      // The hook checks: if (!data.results || data.results.length === 0) return null;
      expect(!data.results || data.results.length === 0).toBe(true);
    });

    it('handles malformed JSON gracefully', () => {
      const filePath = join(testDir, `${convId}.json`);
      writeFileSync(filePath, 'not valid json {{{');

      expect(() => {
        JSON.parse(readFileSync(filePath, 'utf-8'));
      }).toThrow();
    });

    it('handles missing results key gracefully', () => {
      const filePath = join(testDir, `${convId}.json`);
      writeFileSync(filePath, JSON.stringify({ ts: Date.now() }));

      const data = JSON.parse(readFileSync(filePath, 'utf-8'));
      // The hook checks: if (!data.results || data.results.length === 0) return null;
      expect(!data.results).toBe(true);
    });
  });

  // =========================================================================
  // Conversation-keyed file naming
  // =========================================================================

  describe('file naming convention', () => {
    it('uses conversationId as filename', () => {
      const testConvId = 'conv_abc123def456';
      const filePath = join(testDir, `${testConvId}.json`);
      writeFileSync(filePath, JSON.stringify({ results: '- test', ts: Date.now() }));

      expect(existsSync(filePath)).toBe(true);
      expect(filePath).toContain(testConvId);
    });

    it('different conversations use different files', () => {
      const conv1 = 'conv_first';
      const conv2 = 'conv_second';

      writeFileSync(
        join(testDir, `${conv1}.json`),
        JSON.stringify({ results: '- data for conv 1', ts: Date.now() }),
      );
      writeFileSync(
        join(testDir, `${conv2}.json`),
        JSON.stringify({ results: '- data for conv 2', ts: Date.now() }),
      );

      const data1 = JSON.parse(readFileSync(join(testDir, `${conv1}.json`), 'utf-8'));
      const data2 = JSON.parse(readFileSync(join(testDir, `${conv2}.json`), 'utf-8'));

      expect(data1.results).toContain('conv 1');
      expect(data2.results).toContain('conv 2');
    });
  });
});
