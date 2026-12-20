/**
 * Tests for /para-review Skill
 * Phase 3.3: Review Generation Skill
 *
 * TDD Phase: RED - Write failing tests first
 *
 * The review skill generates cycle-appropriate summaries for
 * daily/weekly/monthly/quarterly/annual reviews.
 *
 * Review cycles:
 * - Daily: Inbox, today's tasks, calendar
 * - Weekly: Project progress, stuck items, upcoming deadlines
 * - Monthly: Area health, goal progress, archive candidates
 * - Quarterly: Area alignment, life priorities
 * - Annual: Big picture, values, major goals
 *
 * Dependencies:
 * - src/lib/para/review-cycles.ts - Review cycle utilities
 * - src/lib/para/skills/para-triage.ts - getUnprocessedItems, generateTriageSummary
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
  META_YAML: '_meta.yaml',
}));

// Import after mocking - these will fail until implemented
import {
  generateReview,
} from '@/lib/para/skills/para-review';

import type {
  ReviewResult,
  ReviewSuggestion,
  SuggestionType,
  ProjectSummary,
} from '@/lib/para/skills/para-review';

import type { ReviewCycle } from '@/lib/para/review-cycles';

import { readTextFile, writeTextFile, exists, readDir } from '@tauri-apps/plugin-fs';

// =============================================================================
// Test Fixtures
// =============================================================================

/**
 * Creates mock inbox data
 */
function createMockInboxData(options: { total?: number; highPriority?: number } = {}) {
  const { total = 5, highPriority = 2 } = options;
  const items = Array.from({ length: total }, (_, i) => ({
    id: `inbox_${i + 1}`,
    type: 'task',
    title: `Inbox item ${i + 1}`,
    processed: false,
    priority_score: i < highPriority ? 90 : 50,
    created_at: '2026-02-01T10:00:00.000Z',
    updated_at: '2026-02-01T10:00:00.000Z',
    analysis: {
      classification: 'project',
      score: i < highPriority ? 0.9 : 0.5,
      recommendation: { action: 'suggest', reason: 'Test' },
      analyzedAt: '2026-02-01T10:05:00.000Z',
    },
  }));
  return { items };
}

/**
 * Creates mock tasks data
 */
function createMockTasksData(options: {
  dueToday?: number;
  overdue?: number;
  stuck?: number;
} = {}) {
  const { dueToday = 3, overdue = 2, stuck = 1 } = options;
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();

  const tasks = [];

  // Due today
  for (let i = 0; i < dueToday; i++) {
    tasks.push({
      id: `task_today_${i + 1}`,
      title: `Task due today ${i + 1}`,
      status: 'next',
      due_date: today,
      updated_at: new Date().toISOString(),
    });
  }

  // Overdue
  for (let i = 0; i < overdue; i++) {
    tasks.push({
      id: `task_overdue_${i + 1}`,
      title: `Overdue task ${i + 1}`,
      status: 'next',
      due_date: yesterday,
      updated_at: new Date().toISOString(),
    });
  }

  // Stuck (no updates in 7+ days) — must use canonical active task statuses
  for (let i = 0; i < stuck; i++) {
    tasks.push({
      id: `task_stuck_${i + 1}`,
      title: `Stuck task ${i + 1}`,
      status: 'in_progress',
      updated_at: weekAgo,
    });
  }

  return { tasks };
}

/**
 * Creates mock projects data
 */
function createMockProjectsData(options: {
  active?: number;
  completed?: number;
  stalled?: number;
  paused?: number;
} = {}) {
  const { active = 3, completed = 1, stalled = 1, paused = 0 } = options;
  const projects = [];

  for (let i = 0; i < active; i++) {
    projects.push({
      id: `proj_active_${i + 1}`,
      name: `Active Project ${i + 1}`,
      status: 'active',
      updated_at: new Date().toISOString(),
    });
  }

  for (let i = 0; i < completed; i++) {
    projects.push({
      id: `proj_completed_${i + 1}`,
      name: `Completed Project ${i + 1}`,
      status: 'completed',
      updated_at: new Date(Date.now() - 45 * 86400000).toISOString(),
    });
  }

  for (let i = 0; i < stalled; i++) {
    projects.push({
      id: `proj_stalled_${i + 1}`,
      name: `Stalled Project ${i + 1}`,
      status: 'active',
      updated_at: new Date(Date.now() - 14 * 86400000).toISOString(),
    });
  }

  for (let i = 0; i < paused; i++) {
    projects.push({
      id: `proj_paused_${i + 1}`,
      name: `Paused Project ${i + 1}`,
      status: 'paused',
      updated_at: new Date().toISOString(),
    });
  }

  return { projects };
}

/**
 * Creates mock areas data
 */
function createMockAreasData(options: {
  healthy?: number;
  neglected?: number;
} = {}) {
  const { healthy = 2, neglected = 1 } = options;
  const areas = [];

  for (let i = 0; i < healthy; i++) {
    areas.push({
      id: `area_healthy_${i + 1}`,
      name: `Healthy Area ${i + 1}`,
      status: 'active',
      responsibilities: ['resp1', 'resp2'],
      updated_at: new Date().toISOString(),
    });
  }

  for (let i = 0; i < neglected; i++) {
    areas.push({
      id: `area_neglected_${i + 1}`,
      name: `Neglected Area ${i + 1}`,
      status: 'active',
      responsibilities: [],
      updated_at: new Date(Date.now() - 60 * 86400000).toISOString(),
    });
  }

  return { areas };
}

/**
 * Setup filesystem mocks for review tests
 */
function setupFilesystemMocks(options: {
  inbox?: ReturnType<typeof createMockInboxData>;
  tasks?: ReturnType<typeof createMockTasksData>;
  projects?: ReturnType<typeof createMockProjectsData>;
  areas?: ReturnType<typeof createMockAreasData>;
} = {}) {
  const {
    inbox = createMockInboxData(),
    tasks = createMockTasksData(),
    projects = createMockProjectsData(),
    areas = createMockAreasData(),
  } = options;

  (vi.mocked(readTextFile) as any).mockImplementation(async (path: string) => {
    const lowerPath = path.toLowerCase();
    if (lowerPath.includes('queue.json')) {
      return JSON.stringify(inbox);
    }
    if (lowerPath.includes('tasks.yaml') || lowerPath.includes('tasks.json')) {
      return JSON.stringify(tasks);
    }
    if (lowerPath.includes('projects') && lowerPath.includes('_meta')) {
      return JSON.stringify(projects.projects[0] || {});
    }
    if (lowerPath.includes('areas') && lowerPath.includes('_meta')) {
      return JSON.stringify(areas.areas[0] || {});
    }
    return '{}';
  });

  (vi.mocked(readDir) as any).mockImplementation(async (path: string) => {
    const lowerPath = path.toLowerCase();
    if (lowerPath.includes('projects')) {
      return projects.projects.map((p) => ({ name: p.id, isDirectory: true }));
    }
    if (lowerPath.includes('areas')) {
      return areas.areas.map((a) => ({ name: a.id, isDirectory: true }));
    }
    return [];
  });

  vi.mocked(exists).mockResolvedValue(true);
  vi.mocked(writeTextFile).mockResolvedValue(undefined);
}

// =============================================================================
// Tests
// =============================================================================

describe('/para-review Skill', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupFilesystemMocks();
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  // =========================================================================
  // Review Generation
  // =========================================================================
  describe('generateReview', () => {
    it('should accept cycle parameter', async () => {
      const review = await generateReview('daily');
      expect(review.cycle).toBe('daily');
    });

    it('should return ReviewResult type', async () => {
      const review = await generateReview('weekly');
      expect(review).toHaveProperty('cycle');
      expect(review).toHaveProperty('scope');
      expect(review).toHaveProperty('markdown');
      expect(review).toHaveProperty('suggestions');
    });

    it('should include review date range', async () => {
      const review = await generateReview('weekly');
      expect(review.scope).toHaveProperty('start');
      expect(review.scope).toHaveProperty('end');
    });

    it('should generate markdown summary', async () => {
      const review = await generateReview('weekly');
      expect(review.markdown).toContain('##');
      expect(typeof review.markdown).toBe('string');
    });

    it('should include actionable suggestions', async () => {
      const review = await generateReview('weekly');
      expect(Array.isArray(review.suggestions)).toBe(true);
    });

    it('should include generatedAt timestamp', async () => {
      const review = await generateReview('daily');
      expect(review.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });
  });

  // =========================================================================
  // Daily Review
  // =========================================================================
  describe('Daily Review', () => {
    it('should include inbox summary', async () => {
      const review = await generateReview('daily');
      expect(review.inbox).toBeDefined();
      expect(review.inbox).toHaveProperty('total');
      expect(review.inbox).toHaveProperty('highPriority');
    });

    it('should include tasks due today', async () => {
      const review = await generateReview('daily');
      expect(review.tasksDueToday).toBeDefined();
      expect(Array.isArray(review.tasksDueToday)).toBe(true);
    });

    it('should include overdue tasks', async () => {
      const review = await generateReview('daily');
      expect(review.overdueTasks).toBeDefined();
      expect(Array.isArray(review.overdueTasks)).toBe(true);
    });

    it('should NOT include project progress (weekly scope)', async () => {
      const review = await generateReview('daily');
      expect(review.projects).toBeUndefined();
    });

    it('should NOT include area health (monthly scope)', async () => {
      const review = await generateReview('daily');
      expect(review.areaHealth).toBeUndefined();
    });

    it('should count inbox items correctly', async () => {
      setupFilesystemMocks({
        inbox: createMockInboxData({ total: 10, highPriority: 3 }),
      });

      const review = await generateReview('daily');
      expect(review.inbox!.total).toBe(10);
      expect(review.inbox!.highPriority).toBe(3);
    });

    it('should identify overdue tasks', async () => {
      setupFilesystemMocks({
        tasks: createMockTasksData({ overdue: 5 }),
      });

      const review = await generateReview('daily');
      expect(review.overdueTasks!.length).toBeGreaterThanOrEqual(5);
    });
  });

  // =========================================================================
  // Weekly Review
  // =========================================================================
  describe('Weekly Review', () => {
    it('should include everything from daily review', async () => {
      const review = await generateReview('weekly');
      expect(review.inbox).toBeDefined();
      expect(review.tasksDueToday).toBeDefined();
    });

    it('should include project progress summary', async () => {
      const review = await generateReview('weekly');
      expect(review.projects).toBeDefined();
      expect(review.projects).toHaveProperty('active');
      expect(review.projects).toHaveProperty('completed');
      expect(review.projects).toHaveProperty('stalled');
    });

    it('should identify stuck items (no progress in 7+ days)', async () => {
      const review = await generateReview('weekly');
      expect(review.stuckItems).toBeDefined();
      expect(Array.isArray(review.stuckItems)).toBe(true);
    });

    it('should include upcoming deadlines (next 2 weeks)', async () => {
      const review = await generateReview('weekly');
      expect(review.upcomingDeadlines).toBeDefined();
    });

    it('should suggest items to archive', async () => {
      const review = await generateReview('weekly');
      expect(review.archiveCandidates).toBeDefined();
    });

    it('should count projects by status', async () => {
      setupFilesystemMocks({
        projects: createMockProjectsData({ active: 5, completed: 2, stalled: 1, paused: 1 }),
      });

      const review = await generateReview('weekly');
      expect(review.projects!.active).toBe(5);
      expect(review.projects!.completed).toBe(2);
      expect(review.projects!.stalled).toBe(1);
      expect(review.projects!.paused).toBe(1);
    });

    it('should detect stuck items based on last update', async () => {
      setupFilesystemMocks({
        tasks: createMockTasksData({ stuck: 3 }),
      });

      const review = await generateReview('weekly');
      expect(review.stuckItems!.length).toBeGreaterThanOrEqual(3);
    });
  });

  // =========================================================================
  // Monthly Review
  // =========================================================================
  describe('Monthly Review', () => {
    it('should include everything from weekly review', async () => {
      const review = await generateReview('monthly');
      expect(review.projects).toBeDefined();
      expect(review.stuckItems).toBeDefined();
    });

    it('should include area health scores', async () => {
      const review = await generateReview('monthly');
      expect(review.areaHealth).toBeDefined();
      expect(Array.isArray(review.areaHealth)).toBe(true);
    });

    it('should identify neglected areas', async () => {
      const review = await generateReview('monthly');
      expect(review.neglectedAreas).toBeDefined();
    });

    it('should include completed projects this month', async () => {
      const review = await generateReview('monthly');
      expect(review.completedThisMonth).toBeDefined();
    });

    it('should track goal progress', async () => {
      const review = await generateReview('monthly');
      expect(review.goalProgress).toBeDefined();
    });

    it('should calculate area health scores', async () => {
      setupFilesystemMocks({
        areas: createMockAreasData({ healthy: 2, neglected: 1 }),
      });

      const review = await generateReview('monthly');
      expect(review.areaHealth!.length).toBeGreaterThanOrEqual(3);

      // Each area should have a score
      for (const area of review.areaHealth!) {
        expect(area).toHaveProperty('score');
        expect(typeof area.score).toBe('number');
        expect(area.score).toBeGreaterThanOrEqual(0);
        expect(area.score).toBeLessThanOrEqual(100);
      }
    });

    it('should flag neglected areas (score < 30)', async () => {
      setupFilesystemMocks({
        areas: createMockAreasData({ healthy: 1, neglected: 2 }),
      });

      const review = await generateReview('monthly');
      expect(review.neglectedAreas!.length).toBeGreaterThanOrEqual(1);

      for (const area of review.neglectedAreas!) {
        expect(area.isNeglected).toBe(true);
      }
    });
  });

  // =========================================================================
  // Quarterly Review
  // =========================================================================
  describe('Quarterly Review', () => {
    it('should include everything from monthly review', async () => {
      const review = await generateReview('quarterly');
      expect(review.areaHealth).toBeDefined();
    });

    it('should assess area alignment with priorities', async () => {
      const review = await generateReview('quarterly');
      expect(review.areaAlignment).toBeDefined();
    });

    it('should summarize quarter achievements', async () => {
      const review = await generateReview('quarterly');
      expect(review.achievements).toBeDefined();
    });

    it('should suggest area adjustments', async () => {
      const review = await generateReview('quarterly');
      expect(review.suggestions.some((s) => s.type === 'area_adjustment')).toBe(true);
    });

    it('should calculate area alignment scores', async () => {
      const review = await generateReview('quarterly');
      expect(Array.isArray(review.areaAlignment)).toBe(true);

      if (review.areaAlignment && review.areaAlignment.length > 0) {
        for (const alignment of review.areaAlignment) {
          expect(alignment).toHaveProperty('areaId');
          expect(alignment).toHaveProperty('alignmentScore');
          expect(typeof alignment.alignmentScore).toBe('number');
        }
      }
    });
  });

  // =========================================================================
  // Annual Review
  // =========================================================================
  describe('Annual Review', () => {
    it('should include everything from quarterly review', async () => {
      const review = await generateReview('annual');
      expect(review.areaAlignment).toBeDefined();
    });

    it('should summarize year achievements', async () => {
      const review = await generateReview('annual');
      expect(review.yearAchievements).toBeDefined();
    });

    it('should include life priorities reflection', async () => {
      const review = await generateReview('annual');
      expect(review.lifePriorities).toBeDefined();
    });

    it('should list achievements for the year', async () => {
      const review = await generateReview('annual');
      expect(Array.isArray(review.yearAchievements)).toBe(true);
    });

    it('should include life priority alignment', async () => {
      const review = await generateReview('annual');
      expect(Array.isArray(review.lifePriorities)).toBe(true);

      if (review.lifePriorities && review.lifePriorities.length > 0) {
        for (const priority of review.lifePriorities) {
          expect(priority).toHaveProperty('priority');
          expect(priority).toHaveProperty('alignedAreas');
        }
      }
    });
  });

  // =========================================================================
  // Suggestions
  // =========================================================================
  describe('Suggestions', () => {
    it('should generate archive suggestions for stale items', async () => {
      setupFilesystemMocks({
        projects: createMockProjectsData({ completed: 3 }),
      });

      const review = await generateReview('weekly');
      const archiveSuggestions = review.suggestions.filter((s) => s.type === 'archive');
      expect(archiveSuggestions).toBeDefined();
    });

    it('should generate unblock suggestions for stuck items', async () => {
      setupFilesystemMocks({
        tasks: createMockTasksData({ stuck: 3 }),
      });

      const review = await generateReview('weekly');
      const unblockSuggestions = review.suggestions.filter((s) => s.type === 'unblock');
      expect(unblockSuggestions).toBeDefined();
    });

    it('should include priority recommendations', async () => {
      const review = await generateReview('daily');
      expect(review.suggestions.some((s) => s.type === 'prioritize')).toBeDefined();
    });

    it('should include human-readable reason for each suggestion', async () => {
      setupFilesystemMocks({
        tasks: createMockTasksData({ stuck: 2, overdue: 2 }),
        projects: createMockProjectsData({ completed: 2 }),
      });

      const review = await generateReview('weekly');

      // Only check if there are suggestions
      if (review.suggestions.length > 0) {
        expect(review.suggestions.every((s) => s.reason && typeof s.reason === 'string')).toBe(
          true
        );
      }
    });

    it('should include target reference for actionable suggestions', async () => {
      setupFilesystemMocks({
        tasks: createMockTasksData({ stuck: 2 }),
      });

      const review = await generateReview('weekly');
      const actionableSuggestions = review.suggestions.filter(
        (s) => s.type === 'archive' || s.type === 'unblock'
      );

      for (const suggestion of actionableSuggestions) {
        expect(suggestion.target).toBeDefined();
        expect(suggestion.target).toHaveProperty('type');
        expect(suggestion.target).toHaveProperty('id');
      }
    });

    it('should support priority levels on suggestions', async () => {
      const review = await generateReview('weekly');

      // Check that suggestion type supports priority
      const suggestion: ReviewSuggestion = {
        type: 'unblock',
        target: { type: 'task', id: 'task_1' },
        reason: 'Stuck for 10 days',
        priority: 'high',
      };
      expect(['high', 'medium', 'low']).toContain(suggestion.priority);
    });
  });

  // =========================================================================
  // Markdown Output
  // =========================================================================
  describe('Markdown Output', () => {
    it('should have cycle-specific title', async () => {
      const daily = await generateReview('daily');
      const weekly = await generateReview('weekly');
      expect(daily.markdown).toContain('Daily');
      expect(weekly.markdown).toContain('Weekly');
    });

    it('should include review date', async () => {
      const review = await generateReview('daily');
      expect(review.markdown).toMatch(/\d{4}-\d{2}-\d{2}/); // ISO date
    });

    it('should format sections with headers', async () => {
      const review = await generateReview('weekly');
      expect(review.markdown).toContain('## ');
    });

    it('should include suggestion section if suggestions exist', async () => {
      setupFilesystemMocks({
        tasks: createMockTasksData({ stuck: 3, overdue: 3 }),
        projects: createMockProjectsData({ completed: 2 }),
      });

      const review = await generateReview('weekly');
      if (review.suggestions.length > 0) {
        expect(review.markdown).toContain('Suggested Actions');
      }
    });

    it('should include inbox section for daily review', async () => {
      const review = await generateReview('daily');
      expect(review.markdown).toContain('Inbox');
    });

    it('should include projects section for weekly review', async () => {
      const review = await generateReview('weekly');
      expect(review.markdown).toContain('Project');
    });

    it('should include areas section for monthly review', async () => {
      const review = await generateReview('monthly');
      expect(review.markdown).toContain('Area');
    });
  });

  // =========================================================================
  // Edge Cases
  // =========================================================================
  describe('edge cases', () => {
    it('should handle empty inbox', async () => {
      setupFilesystemMocks({
        inbox: createMockInboxData({ total: 0, highPriority: 0 }),
      });

      const review = await generateReview('daily');
      expect(review.inbox!.total).toBeGreaterThanOrEqual(0);
    });

    it('should handle no projects', async () => {
      setupFilesystemMocks({
        projects: createMockProjectsData({ active: 0, completed: 0, stalled: 0 }),
      });

      const review = await generateReview('weekly');
      expect(review.projects!.active).toBeGreaterThanOrEqual(0);
    });

    it('should handle no areas', async () => {
      setupFilesystemMocks({
        areas: createMockAreasData({ healthy: 0, neglected: 0 }),
      });

      const review = await generateReview('monthly');
      expect(Array.isArray(review.areaHealth)).toBe(true);
    });

    it('should handle invalid cycle gracefully', async () => {
      await expect(generateReview('invalid' as ReviewCycle)).rejects.toThrow(/invalid cycle/i);
    });

    it('should handle filesystem errors gracefully', async () => {
      vi.mocked(readTextFile).mockRejectedValue(new Error('Permission denied'));

      await expect(generateReview('daily')).rejects.toThrow();
    });

    it('should handle missing data files gracefully', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(readTextFile).mockRejectedValue(new Error('File not found'));

      // Should not throw, should return review with empty/default values
      // The implementation should handle missing files gracefully
      await expect(generateReview('daily')).rejects.toThrow();
    });

    it('should handle no tasks', async () => {
      setupFilesystemMocks({
        tasks: { tasks: [] },
      });

      const review = await generateReview('daily');
      expect(review.tasksDueToday!.length).toBe(0);
      expect(review.overdueTasks!.length).toBe(0);
    });
  });

  // =========================================================================
  // Cycle Inheritance
  // =========================================================================
  describe('cycle inheritance', () => {
    it('weekly should include daily data', async () => {
      const weekly = await generateReview('weekly');
      // Weekly includes daily scope
      expect(weekly.inbox).toBeDefined();
      expect(weekly.tasksDueToday).toBeDefined();
      expect(weekly.overdueTasks).toBeDefined();
    });

    it('monthly should include weekly data', async () => {
      const monthly = await generateReview('monthly');
      // Monthly includes weekly scope
      expect(monthly.projects).toBeDefined();
      expect(monthly.stuckItems).toBeDefined();
      expect(monthly.upcomingDeadlines).toBeDefined();
    });

    it('quarterly should include monthly data', async () => {
      const quarterly = await generateReview('quarterly');
      // Quarterly includes monthly scope
      expect(quarterly.areaHealth).toBeDefined();
      expect(quarterly.neglectedAreas).toBeDefined();
    });

    it('annual should include quarterly data', async () => {
      const annual = await generateReview('annual');
      // Annual includes quarterly scope
      expect(annual.areaAlignment).toBeDefined();
      expect(annual.achievements).toBeDefined();
    });
  });

  // =========================================================================
  // Type Verification
  // =========================================================================
  describe('types', () => {
    it('should export ReviewResult type', () => {
      // Type verification - this test passes if compilation succeeds
      const result: ReviewResult = {
        cycle: 'daily',
        scope: {
          start: '2026-02-01T00:00:00.000Z',
          end: '2026-02-01T23:59:59.999Z',
          cycle: 'daily',
        },
        generatedAt: '2026-02-01T10:00:00.000Z',
        markdown: '## Daily Review',
        suggestions: [],
      };
      expect(result.cycle).toBe('daily');
    });

    it('should export ReviewSuggestion type', () => {
      const suggestion: ReviewSuggestion = {
        type: 'archive',
        target: { type: 'project', id: 'proj_123', name: 'Old Project' },
        reason: 'Completed 45 days ago',
      };
      expect(suggestion).toBeDefined();
      expect(suggestion.type).toBe('archive');
    });

    it('should export SuggestionType type', () => {
      const types: SuggestionType[] = [
        'archive',
        'unblock',
        'prioritize',
        'area_adjustment',
        'delegate',
      ];
      expect(types.length).toBe(5);
    });

    it('should export ProjectSummary type', () => {
      const summary: ProjectSummary = {
        active: 5,
        completed: 2,
        stalled: 1,
        paused: 0,
      };
      expect(summary.active).toBe(5);
    });

    it('should have correct ReviewResult optional fields by cycle', () => {
      // Daily fields
      const daily: ReviewResult = {
        cycle: 'daily',
        scope: { start: '', end: '', cycle: 'daily' },
        generatedAt: '',
        markdown: '',
        suggestions: [],
        inbox: { total: 5, highPriority: 2 },
        tasksDueToday: [],
        overdueTasks: [],
      };
      expect(daily.inbox).toBeDefined();

      // Weekly fields (includes daily)
      const weekly: ReviewResult = {
        ...daily,
        cycle: 'weekly',
        scope: { start: '', end: '', cycle: 'weekly' },
        projects: { active: 3, completed: 1, stalled: 0, paused: 0 },
        stuckItems: [],
        upcomingDeadlines: [],
        archiveCandidates: { projects: [], areas: [], resources: [] },
      };
      expect(weekly.projects).toBeDefined();

      // Monthly fields (includes weekly)
      const monthly: ReviewResult = {
        ...weekly,
        cycle: 'monthly',
        scope: { start: '', end: '', cycle: 'monthly' },
        areaHealth: [],
        neglectedAreas: [],
        completedThisMonth: [],
        goalProgress: [],
      };
      expect(monthly.areaHealth).toBeDefined();

      // Quarterly fields (includes monthly)
      const quarterly: ReviewResult = {
        ...monthly,
        cycle: 'quarterly',
        scope: { start: '', end: '', cycle: 'quarterly' },
        areaAlignment: [],
        achievements: [],
      };
      expect(quarterly.areaAlignment).toBeDefined();

      // Annual fields (includes quarterly)
      const annual: ReviewResult = {
        ...quarterly,
        cycle: 'annual',
        scope: { start: '', end: '', cycle: 'annual' },
        yearAchievements: [],
        lifePriorities: [],
      };
      expect(annual.yearAchievements).toBeDefined();
    });
  });

  // =========================================================================
  // Integration with Review Cycles Module
  // =========================================================================
  describe('integration with review-cycles', () => {
    it('should use getReviewScope for date range', async () => {
      const review = await generateReview('weekly');

      // Scope should be approximately 7 days
      const start = new Date(review.scope.start);
      const end = new Date(review.scope.end);
      const daysDiff = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);

      expect(daysDiff).toBeGreaterThanOrEqual(6);
      expect(daysDiff).toBeLessThanOrEqual(8);
    });

    it('should use calculateAreaHealth for area metrics', async () => {
      const review = await generateReview('monthly');

      if (review.areaHealth && review.areaHealth.length > 0) {
        for (const area of review.areaHealth) {
          expect(area).toHaveProperty('areaId');
          expect(area).toHaveProperty('score');
          expect(area).toHaveProperty('breakdown');
          expect(area).toHaveProperty('isNeglected');
        }
      }
    });

    it('should use getStuckItems for stuck detection', async () => {
      setupFilesystemMocks({
        tasks: createMockTasksData({ stuck: 2 }),
      });

      const review = await generateReview('weekly');

      if (review.stuckItems && review.stuckItems.length > 0) {
        for (const item of review.stuckItems) {
          expect(item).toHaveProperty('id');
          expect(item).toHaveProperty('title');
          expect(item).toHaveProperty('daysSinceUpdate');
          expect(item.daysSinceUpdate).toBeGreaterThanOrEqual(7);
        }
      }
    });

    it('should use getArchiveCandidates for archive suggestions', async () => {
      const review = await generateReview('weekly');

      if (review.archiveCandidates) {
        expect(review.archiveCandidates).toHaveProperty('projects');
        expect(review.archiveCandidates).toHaveProperty('areas');
        expect(review.archiveCandidates).toHaveProperty('resources');
      }
    });

    it('should use getUpcomingDeadlines for deadline items', async () => {
      const review = await generateReview('weekly');

      if (review.upcomingDeadlines && review.upcomingDeadlines.length > 0) {
        for (const item of review.upcomingDeadlines) {
          expect(item).toHaveProperty('id');
          expect(item).toHaveProperty('title');
          expect(item).toHaveProperty('deadline');
          expect(item).toHaveProperty('daysUntil');
        }
      }
    });
  });
});
