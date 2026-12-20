/**
 * Tests for /para-triage Skill
 * Phase 3.2: Inbox Triage Skill
 *
 * TDD Phase: RED - Write failing tests first
 *
 * The triage skill processes inbox items with analysis-assisted assignment.
 * It retrieves unprocessed items, allows user actions (accept/assign/defer/archive/skip),
 * and provides batch processing with summary generation.
 *
 * Dependencies:
 * - src/lib/para/inbox-analyzer.ts - Analysis and recommendations
 * - src/lib/para/confidence-scorer.ts - Thresholds (AUTO_ASSIGN > 0.8)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the Tauri FS plugin before importing the module under test
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: vi.fn(),
  writeTextFile: vi.fn(),
  readTextFile: vi.fn(),
  exists: vi.fn(),
  readDir: vi.fn(),
  remove: vi.fn(),
}));

// Mock the Tauri path API
vi.mock('@tauri-apps/api/path', () => ({
  join: vi.fn((...parts: string[]) => parts.join('/')),
  BaseDirectory: {
    Home: 1,
  },
}));

// Mock path service
vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  resolve: (...segments: string[]) => `/Users/test/Orion/${segments.join('/')}`,
}));

// Import after mocking - these will fail until implemented
import {
  getUnprocessedItems,
  processItem,
  generateTriageSummary,
  triageBatch,
  getInboxItem,
} from '@/lib/para/skills/para-triage';

import type {
  ProcessAction,
  ProcessOptions,
  ProcessResult,
  TriageSummary,
  InboxItemWithAnalysis,
  BatchResult,
} from '@/lib/para/skills/para-triage';

import { readTextFile, writeTextFile, exists, readDir } from '@tauri-apps/plugin-fs';

// =============================================================================
// Test Fixtures
// =============================================================================

/**
 * Creates a mock inbox item with analysis
 */
function createMockInboxItem(
  overrides: Partial<InboxItemWithAnalysis> = {}
): InboxItemWithAnalysis {
  return {
    id: 'inbox_test12345678',
    type: 'task',
    title: 'Test inbox item',
    content: 'This is a test item for triage',
    source: 'manual',
    priority_score: 50,
    processed: false,
    created_at: '2026-02-01T10:00:00.000Z',
    updated_at: '2026-02-01T10:00:00.000Z',
    analysis: {
      classification: 'project',
      score: 0.75,
      recommendation: {
        action: 'suggest',
        reason: 'Likely project. Consider adding to existing project.',
        targetContainer: {
          type: 'project',
          id: 'proj_q1_launch',
          name: 'Q1 Product Launch',
        },
      },
      analyzedAt: '2026-02-01T10:05:00.000Z',
    },
    ...overrides,
  };
}

/**
 * Creates multiple mock inbox items for batch testing
 */
function createMockInboxItems(count: number): InboxItemWithAnalysis[] {
  return Array.from({ length: count }, (_, i) =>
    createMockInboxItem({
      id: `inbox_item${String(i + 1).padStart(8, '0')}`,
      title: `Test item ${i + 1}`,
      analysis: {
        classification: i % 3 === 0 ? 'project' : i % 3 === 1 ? 'area' : 'resource',
        score: 0.5 + (i * 0.05),
        recommendation: {
          action: i > 5 ? 'auto_assign' : 'suggest',
          reason: `Recommendation for item ${i + 1}`,
        },
        analyzedAt: '2026-02-01T10:05:00.000Z',
      },
    })
  );
}

// =============================================================================
// Tests: Get Unprocessed Items
// =============================================================================

describe('/para-triage Skill', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  // =========================================================================
  // Get Unprocessed Items
  // =========================================================================
  describe('getUnprocessedItems', () => {
    it('should return items where processed=false', async () => {
      // Setup: Mock inbox with mixed processed/unprocessed items
      const mockItems = [
        createMockInboxItem({ id: 'inbox_1', processed: false }),
        createMockInboxItem({ id: 'inbox_2', processed: true }),
        createMockInboxItem({ id: 'inbox_3', processed: false }),
      ];

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: mockItems })
      );

      const items = await getUnprocessedItems();

      expect(items.every((i) => i.processed === false)).toBe(true);
      expect(items.length).toBe(2);
    });

    it('should sort by priority_score descending', async () => {
      const mockItems = [
        createMockInboxItem({ id: 'inbox_1', analysis: { ...createMockInboxItem().analysis!, score: 0.5 } }),
        createMockInboxItem({ id: 'inbox_2', analysis: { ...createMockInboxItem().analysis!, score: 0.9 } }),
        createMockInboxItem({ id: 'inbox_3', analysis: { ...createMockInboxItem().analysis!, score: 0.7 } }),
      ];

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: mockItems })
      );

      const items = await getUnprocessedItems();

      for (let i = 1; i < items.length; i++) {
        const prev = items[i - 1].analysis?.score ?? 0;
        const curr = items[i].analysis?.score ?? 0;
        expect(prev).toBeGreaterThanOrEqual(curr);
      }
    });

    it('should include analysis results if present', async () => {
      const mockItems = [
        createMockInboxItem({
          analysis: {
            classification: 'project',
            score: 0.85,
            recommendation: {
              action: 'auto_assign',
              reason: 'High confidence project',
              targetContainer: {
                type: 'project',
                id: 'proj_test',
                name: 'Test Project',
              },
            },
            analyzedAt: '2026-02-01T10:05:00.000Z',
          },
        }),
      ];

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: mockItems })
      );

      const items = await getUnprocessedItems();
      const analyzed = items.find((i) => i.analysis);

      if (analyzed) {
        expect(analyzed.analysis!.classification).toBeDefined();
        expect(analyzed.analysis!.recommendation).toBeDefined();
      }
    });

    it('should return empty array if no unprocessed items', async () => {
      // When inbox is empty
      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [] })
      );

      const items = await getUnprocessedItems();

      expect(Array.isArray(items)).toBe(true);
      expect(items.length).toBe(0);
    });

    it('should limit results when specified', async () => {
      const mockItems = createMockInboxItems(10);

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: mockItems })
      );

      const items = await getUnprocessedItems({ limit: 5 });

      expect(items.length).toBeLessThanOrEqual(5);
    });

    it('should handle items without analysis gracefully', async () => {
      const mockItems = [
        createMockInboxItem({ id: 'inbox_1', analysis: undefined }),
        createMockInboxItem({ id: 'inbox_2' }),
      ];

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: mockItems })
      );

      const items = await getUnprocessedItems();

      expect(items.length).toBe(2);
    });
  });

  // =========================================================================
  // Process Single Item
  // =========================================================================
  describe('processItem', () => {
    const itemId = 'inbox_test12345678';

    beforeEach(() => {
      // Setup: Mock an existing unprocessed item
      const mockItem = createMockInboxItem({ id: itemId, processed: false });
      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [mockItem] })
      );
      vi.mocked(writeTextFile).mockResolvedValue(undefined);
      vi.mocked(exists).mockResolvedValue(true);
    });

    describe('accept action', () => {
      it('should auto-assign when user accepts recommendation', async () => {
        const result = await processItem(itemId, { action: 'accept' });

        expect(result.status).toBe('assigned');
        expect(result.assignedTo).toBeDefined();
      });

      it('should mark item as processed', async () => {
        await processItem(itemId, { action: 'accept' });

        const item = await getInboxItem(itemId);
        expect(item.processed).toBe(true);
      });

      it('should record assignment timestamp', async () => {
        const result = await processItem(itemId, { action: 'accept' });

        expect(result.processedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      });

      it('should use recommended target container', async () => {
        const result = await processItem(itemId, { action: 'accept' });

        expect(result.assignedTo).toEqual({
          type: 'project',
          id: 'proj_q1_launch',
          name: 'Q1 Product Launch',
        });
      });
    });

    describe('assign action (manual)', () => {
      it('should assign to specified project', async () => {
        // Mock that target project exists
        vi.mocked(exists).mockResolvedValue(true);

        const result = await processItem(itemId, {
          action: 'assign',
          targetType: 'project',
          targetId: 'proj_q1_launch',
        });

        expect(result.assignedTo!.type).toBe('project');
        expect(result.assignedTo!.id).toBe('proj_q1_launch');
      });

      it('should assign to specified area', async () => {
        vi.mocked(exists).mockResolvedValue(true);

        const result = await processItem(itemId, {
          action: 'assign',
          targetType: 'area',
          targetId: 'area_health',
        });

        expect(result.assignedTo!.type).toBe('area');
      });

      it('should add task to target container via SQLite', async () => {
        vi.mocked(exists).mockResolvedValue(true);

        const result = await processItem(itemId, {
          action: 'assign',
          targetType: 'project',
          targetId: 'proj_test',
        });

        expect(result.taskCreated).toBe(true);
      });

      it('should mark item as processed after manual assign', async () => {
        vi.mocked(exists).mockResolvedValue(true);

        await processItem(itemId, {
          action: 'assign',
          targetType: 'project',
          targetId: 'proj_test',
        });

        const item = await getInboxItem(itemId);
        expect(item.processed).toBe(true);
      });
    });

    describe('create_new action', () => {
      it('should create new project and assign', async () => {
        vi.mocked(exists).mockResolvedValue(false); // Project doesn't exist yet

        const result = await processItem(itemId, {
          action: 'create_new',
          newContainer: {
            type: 'project',
            name: 'New Project',
            deadline: '2026-04-01',
          },
        });

        expect(result.newContainerId).toBeDefined();
        expect(result.newContainerId).toMatch(/^proj_/);
      });

      it('should create new area and assign', async () => {
        vi.mocked(exists).mockResolvedValue(false);

        const result = await processItem(itemId, {
          action: 'create_new',
          newContainer: {
            type: 'area',
            name: 'New Area',
            reviewCycle: 'weekly',
          },
        });

        expect(result.newContainerId).toMatch(/^area_/);
      });

      it('should mark item as processed after creating container', async () => {
        vi.mocked(exists).mockResolvedValue(false);

        await processItem(itemId, {
          action: 'create_new',
          newContainer: {
            type: 'project',
            name: 'New Project',
          },
        });

        const item = await getInboxItem(itemId);
        expect(item.processed).toBe(true);
      });

      it('should assign item to newly created container', async () => {
        vi.mocked(exists).mockResolvedValue(false);

        const result = await processItem(itemId, {
          action: 'create_new',
          newContainer: {
            type: 'project',
            name: 'Brand New Project',
          },
        });

        expect(result.status).toBe('assigned');
        expect(result.assignedTo).toBeDefined();
        expect(result.assignedTo!.name).toBe('Brand New Project');
      });
    });

    describe('defer action', () => {
      it('should keep item in inbox but lower priority', async () => {
        const result = await processItem(itemId, { action: 'defer' });

        expect(result.status).toBe('deferred');
      });

      it('should set deferUntil date if specified', async () => {
        const result = await processItem(itemId, {
          action: 'defer',
          deferUntil: '2026-02-10',
        });

        expect(result.deferUntil).toBe('2026-02-10');
      });

      it('should NOT mark as processed', async () => {
        await processItem(itemId, { action: 'defer' });

        const item = await getInboxItem(itemId);
        expect(item.processed).toBe(false);
      });

      it('should update item with defer metadata', async () => {
        await processItem(itemId, {
          action: 'defer',
          deferUntil: '2026-02-10',
        });

        // Verify writeTextFile was called with updated item
        expect(writeTextFile).toHaveBeenCalled();
      });
    });

    describe('archive action', () => {
      it('should mark item as archived', async () => {
        const result = await processItem(itemId, { action: 'archive' });

        expect(result.status).toBe('archived');
      });

      it('should mark as processed', async () => {
        await processItem(itemId, { action: 'archive' });

        const item = await getInboxItem(itemId);
        expect(item.processed).toBe(true);
      });

      it('should record archive reason if provided', async () => {
        const result = await processItem(itemId, {
          action: 'archive',
          reason: 'No longer relevant',
        });

        expect(result.archiveReason).toBe('No longer relevant');
      });

      it('should move item to archive location', async () => {
        await processItem(itemId, { action: 'archive' });

        // Should have written to archive
        expect(writeTextFile).toHaveBeenCalled();
      });
    });

    describe('skip action', () => {
      it('should skip item without processing', async () => {
        const result = await processItem(itemId, { action: 'skip' });

        expect(result.status).toBe('skipped');
      });

      it('should NOT mark as processed', async () => {
        await processItem(itemId, { action: 'skip' });

        const item = await getInboxItem(itemId);
        expect(item.processed).toBe(false);
      });

      it('should not modify the item', async () => {
        const beforeItem = await getInboxItem(itemId);

        await processItem(itemId, { action: 'skip' });

        const afterItem = await getInboxItem(itemId);
        expect(afterItem.updated_at).toBe(beforeItem.updated_at);
      });
    });
  });

  // =========================================================================
  // Triage Summary
  // =========================================================================
  describe('generateTriageSummary', () => {
    beforeEach(() => {
      const mockItems = createMockInboxItems(10);
      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: mockItems })
      );
    });

    it('should return total unprocessed count', async () => {
      const summary = await generateTriageSummary();

      expect(summary.total).toBeDefined();
      expect(typeof summary.total).toBe('number');
    });

    it('should break down by suggested category', async () => {
      const summary = await generateTriageSummary();

      expect(summary.byCategory).toBeDefined();
      expect(summary.byCategory).toHaveProperty('project');
      expect(summary.byCategory).toHaveProperty('area');
      expect(summary.byCategory).toHaveProperty('resource');
      expect(summary.byCategory).toHaveProperty('unknown');
    });

    it('should identify high-priority items (score > 0.8)', async () => {
      const summary = await generateTriageSummary();

      expect(summary.highPriority).toBeDefined();
      expect(typeof summary.highPriority).toBe('number');
    });

    it('should identify items ready for auto-assign', async () => {
      const summary = await generateTriageSummary();

      expect(summary.readyForAutoAssign).toBeDefined();
      expect(typeof summary.readyForAutoAssign).toBe('number');
    });

    it('should generate markdown summary', async () => {
      const summary = await generateTriageSummary();

      expect(summary.markdown).toBeDefined();
      expect(summary.markdown).toContain('##');
    });

    it('should handle empty inbox', async () => {
      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [] })
      );

      const summary = await generateTriageSummary();

      expect(summary.total).toBe(0);
      expect(summary.byCategory.project).toBe(0);
      expect(summary.byCategory.area).toBe(0);
      expect(summary.byCategory.resource).toBe(0);
      expect(summary.byCategory.unknown).toBe(0);
    });

    it('should accurately count categories', async () => {
      // Create items with known categories
      const mockItems = [
        createMockInboxItem({ id: 'inbox_1', analysis: { ...createMockInboxItem().analysis!, classification: 'project' } }),
        createMockInboxItem({ id: 'inbox_2', analysis: { ...createMockInboxItem().analysis!, classification: 'project' } }),
        createMockInboxItem({ id: 'inbox_3', analysis: { ...createMockInboxItem().analysis!, classification: 'area' } }),
        createMockInboxItem({ id: 'inbox_4', analysis: undefined }), // unknown
      ];

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: mockItems })
      );

      const summary = await generateTriageSummary();

      expect(summary.byCategory.project).toBe(2);
      expect(summary.byCategory.area).toBe(1);
      expect(summary.byCategory.unknown).toBe(1);
    });
  });

  // =========================================================================
  // Batch Processing
  // =========================================================================
  describe('triageBatch', () => {
    beforeEach(() => {
      const mockItems = [
        createMockInboxItem({ id: 'inbox_1', processed: false }),
        createMockInboxItem({ id: 'inbox_2', processed: false }),
        createMockInboxItem({ id: 'inbox_3', processed: false }),
        createMockInboxItem({ id: 'another_valid', processed: false }),
      ];

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: mockItems })
      );
      vi.mocked(writeTextFile).mockResolvedValue(undefined);
      vi.mocked(exists).mockResolvedValue(true);
    });

    it('should process multiple items', async () => {
      const results = await triageBatch([
        { itemId: 'inbox_1', action: 'accept' },
        { itemId: 'inbox_2', action: 'defer' },
        { itemId: 'inbox_3', action: 'archive' },
      ]);

      expect(results.results.length).toBe(3);
    });

    it('should return summary of actions taken', async () => {
      const results = await triageBatch([
        { itemId: 'inbox_1', action: 'accept' },
        { itemId: 'inbox_2', action: 'defer' },
        { itemId: 'inbox_3', action: 'archive' },
      ]);

      expect(results.summary).toBeDefined();
      expect(results.summary.assigned).toBeDefined();
      expect(results.summary.deferred).toBeDefined();
      expect(results.summary.archived).toBeDefined();
    });

    it('should continue on individual item errors', async () => {
      // If one item fails, others should still process
      const results = await triageBatch([
        { itemId: 'inbox_1', action: 'accept' },
        { itemId: 'invalid_item', action: 'accept' }, // Doesn't exist
        { itemId: 'another_valid', action: 'accept' },
      ]);

      expect(results.errors.length).toBe(1);
      expect(results.processed).toBe(2);
    });

    it('should report total processed count', async () => {
      const results = await triageBatch([
        { itemId: 'inbox_1', action: 'accept' },
        { itemId: 'inbox_2', action: 'accept' },
      ]);

      expect(results.processed).toBe(2);
    });

    it('should handle empty batch', async () => {
      const results = await triageBatch([]);

      expect(results.processed).toBe(0);
      expect(results.errors.length).toBe(0);
    });

    it('should preserve order of results', async () => {
      const results = await triageBatch([
        { itemId: 'inbox_1', action: 'accept' },
        { itemId: 'inbox_2', action: 'defer' },
        { itemId: 'inbox_3', action: 'archive' },
      ]);

      expect(results.results[0].itemId).toBe('inbox_1');
      expect(results.results[1].itemId).toBe('inbox_2');
      expect(results.results[2].itemId).toBe('inbox_3');
    });
  });

  // =========================================================================
  // Edge Cases
  // =========================================================================
  describe('edge cases', () => {
    it('should handle item not found', async () => {
      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [] })
      );

      await expect(
        processItem('nonexistent', { action: 'accept' })
      ).rejects.toThrow(/not found/i);
    });

    it('should handle already processed item', async () => {
      const processedItem = createMockInboxItem({
        id: 'inbox_processed',
        processed: true,
      });

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [processedItem] })
      );

      // First process
      await expect(
        processItem('inbox_processed', { action: 'accept' })
      ).rejects.toThrow(/already processed/i);
    });

    it('should handle invalid target container', async () => {
      const mockItem = createMockInboxItem({ id: 'inbox_test' });
      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [mockItem] })
      );

      // Target doesn't exist
      vi.mocked(exists).mockResolvedValue(false);

      await expect(
        processItem('inbox_test', {
          action: 'assign',
          targetType: 'project',
          targetId: 'nonexistent',
        })
      ).rejects.toThrow(/target.*not found/i);
    });

    it('should handle filesystem errors gracefully', async () => {
      vi.mocked(readTextFile).mockRejectedValue(new Error('Permission denied'));

      await expect(getUnprocessedItems()).rejects.toThrow();
    });

    it('should handle malformed queue data', async () => {
      vi.mocked(readTextFile).mockResolvedValue('not valid json');

      await expect(getUnprocessedItems()).rejects.toThrow();
    });

    it('should handle missing analysis on accept action', async () => {
      const itemWithoutAnalysis = createMockInboxItem({
        id: 'inbox_no_analysis',
        analysis: undefined,
      });

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [itemWithoutAnalysis] })
      );

      // Accept without a recommendation should fail or use default behavior
      await expect(
        processItem('inbox_no_analysis', { action: 'accept' })
      ).rejects.toThrow(/no recommendation/i);
    });
  });

  // =========================================================================
  // Type Verification
  // =========================================================================
  describe('types', () => {
    it('should export ProcessAction type', () => {
      const action: ProcessAction = 'accept';
      expect(['accept', 'assign', 'create_new', 'defer', 'archive', 'skip']).toContain(
        action
      );
    });

    it('should export ProcessOptions type', () => {
      const options: ProcessOptions = {
        action: 'assign',
        targetType: 'project',
        targetId: 'proj_123',
      };
      expect(options).toBeDefined();
      expect(options.action).toBe('assign');
    });

    it('should export ProcessResult type with all required fields', () => {
      const result: ProcessResult = {
        status: 'assigned',
        processedAt: '2026-02-01T10:00:00.000Z',
        assignedTo: {
          type: 'project',
          id: 'proj_123',
          name: 'Test Project',
        },
      };
      expect(result.status).toBe('assigned');
    });

    it('should export TriageSummary type with all required fields', () => {
      const summary: TriageSummary = {
        total: 10,
        byCategory: {
          project: 5,
          area: 3,
          resource: 1,
          unknown: 1,
        },
        highPriority: 2,
        readyForAutoAssign: 1,
        markdown: '## Summary',
      };
      expect(summary.total).toBe(10);
    });

    it('should export BatchResult type', () => {
      const result: BatchResult = {
        processed: 3,
        errors: [],
        results: [],
        summary: {
          assigned: 2,
          deferred: 1,
          archived: 0,
          skipped: 0,
        },
      };
      expect(result.processed).toBe(3);
    });

    it('should export InboxItemWithAnalysis type', () => {
      const item: InboxItemWithAnalysis = createMockInboxItem();
      expect(item.id).toBeDefined();
      expect(item.analysis).toBeDefined();
    });
  });

  // =========================================================================
  // Integration with Existing Modules
  // =========================================================================
  describe('integration with existing modules', () => {
    it('should use THRESHOLDS.AUTO_ASSIGN from confidence-scorer', async () => {
      // Items with score > 0.8 should be marked as ready for auto-assign
      const highScoreItem = createMockInboxItem({
        id: 'inbox_high',
        analysis: {
          ...createMockInboxItem().analysis!,
          score: 0.85,
          recommendation: { action: 'auto_assign', reason: 'High confidence' },
        },
      });

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [highScoreItem] })
      );

      const summary = await generateTriageSummary();
      expect(summary.readyForAutoAssign).toBeGreaterThanOrEqual(1);
    });

    it('should respect classification from inbox-analyzer', async () => {
      const analyzedItem = createMockInboxItem({
        analysis: {
          classification: 'area',
          score: 0.75,
          recommendation: {
            action: 'suggest',
            reason: 'Matches ongoing area',
            targetContainer: {
              type: 'area',
              id: 'area_health',
              name: 'Health & Fitness',
            },
          },
          analyzedAt: '2026-02-01T10:05:00.000Z',
        },
      });

      vi.mocked(readTextFile).mockResolvedValue(
        JSON.stringify({ items: [analyzedItem] })
      );

      const items = await getUnprocessedItems();
      expect(items[0].analysis!.classification).toBe('area');
    });
  });
});
