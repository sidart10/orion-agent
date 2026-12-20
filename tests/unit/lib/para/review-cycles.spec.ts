/**
 * Tests for Review Cycle Logic
 * Phase 3.4: Reusable review cycle utilities for /para-review skill
 *
 * TDD Phase: RED - Write failing tests first
 *
 * Review Cycles:
 * | Cycle     | Frequency      | What's Reviewed                            |
 * |-----------|----------------|--------------------------------------------|
 * | Daily     | Every day      | Inbox, today's tasks, calendar             |
 * | Weekly    | Every week     | Project progress, stuck items, deadlines   |
 * | Monthly   | Every month    | Area health, goal progress, archive cands  |
 * | Quarterly | Every 3 months | Area alignment, life priorities            |
 * | Annual    | Every year     | Big picture, values, major goals           |
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Types that will be exported from the module
import type {
  ReviewCycle,
  ReviewScope,
  DataSource,
  AreaHealth,
  StuckItem,
  ArchiveCandidates,
  DeadlineItem,
} from '@/lib/para/review-cycles';

// Functions that will be exported from the module
import {
  getReviewScope,
  getReviewDataSources,
  calculateAreaHealth,
  getStuckItems,
  getArchiveCandidates,
  getUpcomingDeadlines,
  getOverdueTasks,
} from '@/lib/para/review-cycles';

// Import existing PARA types for test data
import type { AreaMeta } from '@/lib/para/schemas/area';
import type { Task } from '@/lib/para/schemas/task';
import type { ProjectMeta } from '@/lib/para/schemas/project';

// =============================================================================
// Test Data Factories
// =============================================================================

function createMockArea(overrides: Partial<AreaMeta> = {}): AreaMeta {
  const now = new Date().toISOString();
  return {
    id: 'area_test123456789',
    name: 'Test Area',
    status: 'active',
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function createMockTask(overrides: Partial<Task> = {}): Task {
  const now = new Date().toISOString();
  return {
    id: 'task_test123456789',
    title: 'Test Task',
    status: 'todo',
    priority: 3,
    tags: [],
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function createMockProject(overrides: Partial<ProjectMeta> = {}): ProjectMeta {
  const now = new Date().toISOString();
  return {
    id: 'proj_test123456789',
    name: 'Test Project',
    status: 'active',
    priority: 'medium',
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

// Helper to create dates relative to today
function daysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString();
}

function daysFromNow(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

function dateOnly(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

// =============================================================================
// Review Scope Tests
// =============================================================================

describe('Review Cycle Logic', () => {
  describe('getReviewScope', () => {
    it('should return date range for daily (same day)', () => {
      const scope = getReviewScope('daily');
      expect(scope.start).toBeDefined();
      expect(scope.end).toBeDefined();
      // Daily scope: start is midnight local time, end is now.
      // The span should be less than 24 hours.
      const start = new Date(scope.start);
      const end = new Date(scope.end);
      const hours = (end.getTime() - start.getTime()) / (1000 * 60 * 60);
      expect(hours).toBeGreaterThanOrEqual(0);
      expect(hours).toBeLessThanOrEqual(24);
    });

    it('should return date range for weekly (7 days)', () => {
      const scope = getReviewScope('weekly');
      const start = new Date(scope.start);
      const end = new Date(scope.end);
      const days = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      expect(days).toBe(7);
    });

    it('should return date range for monthly (roughly 30 days)', () => {
      const scope = getReviewScope('monthly');
      const start = new Date(scope.start);
      const end = new Date(scope.end);
      const days = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      // Monthly should be between 28-31 days
      expect(days).toBeGreaterThanOrEqual(28);
      expect(days).toBeLessThanOrEqual(31);
    });

    it('should return date range for quarterly (roughly 90 days)', () => {
      const scope = getReviewScope('quarterly');
      const start = new Date(scope.start);
      const end = new Date(scope.end);
      const days = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      // Quarterly should be between 89-92 days
      expect(days).toBeGreaterThanOrEqual(89);
      expect(days).toBeLessThanOrEqual(92);
    });

    it('should return date range for annual (roughly 365 days)', () => {
      const scope = getReviewScope('annual');
      const start = new Date(scope.start);
      const end = new Date(scope.end);
      const days = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
      // Annual should be between 364-366 days
      expect(days).toBeGreaterThanOrEqual(364);
      expect(days).toBeLessThanOrEqual(366);
    });

    it('should use today as end date by default', () => {
      const scope = getReviewScope('daily');
      const today = new Date().toISOString().slice(0, 10);
      expect(scope.end.slice(0, 10)).toBe(today);
    });

    it('should accept custom reference date', () => {
      const refDate = '2026-01-15';
      const scope = getReviewScope('weekly', { referenceDate: refDate });
      expect(scope.end.slice(0, 10)).toBe(refDate);
    });

    it('should include cycle type in returned scope', () => {
      const scope = getReviewScope('weekly');
      expect(scope.cycle).toBe('weekly');
    });

    it('should return ISO 8601 formatted dates', () => {
      const scope = getReviewScope('daily');
      // Should be parseable as dates
      expect(() => new Date(scope.start)).not.toThrow();
      expect(() => new Date(scope.end)).not.toThrow();
      // Should be valid ISO format
      expect(new Date(scope.start).toISOString()).toBeTruthy();
      expect(new Date(scope.end).toISOString()).toBeTruthy();
    });
  });

  // ===========================================================================
  // Data Sources Tests
  // ===========================================================================

  describe('getReviewDataSources', () => {
    it('should return inbox for all cycles', () => {
      const dailySources = getReviewDataSources('daily');
      const weeklySources = getReviewDataSources('weekly');
      const monthlySources = getReviewDataSources('monthly');
      const quarterlySources = getReviewDataSources('quarterly');
      const annualSources = getReviewDataSources('annual');

      expect(dailySources).toContain('inbox');
      expect(weeklySources).toContain('inbox');
      expect(monthlySources).toContain('inbox');
      expect(quarterlySources).toContain('inbox');
      expect(annualSources).toContain('inbox');
    });

    it('should return tasks for all cycles', () => {
      const sources = getReviewDataSources('daily');
      expect(sources).toContain('tasks');
    });

    it('should include projects for weekly and above', () => {
      const daily = getReviewDataSources('daily');
      const weekly = getReviewDataSources('weekly');
      const monthly = getReviewDataSources('monthly');

      expect(daily).not.toContain('projects');
      expect(weekly).toContain('projects');
      expect(monthly).toContain('projects');
    });

    it('should include areas for monthly and above', () => {
      const weekly = getReviewDataSources('weekly');
      const monthly = getReviewDataSources('monthly');
      const quarterly = getReviewDataSources('quarterly');

      expect(weekly).not.toContain('areas');
      expect(monthly).toContain('areas');
      expect(quarterly).toContain('areas');
    });

    it('should include goals for monthly and above', () => {
      const weekly = getReviewDataSources('weekly');
      const monthly = getReviewDataSources('monthly');

      expect(weekly).not.toContain('goals');
      expect(monthly).toContain('goals');
    });

    it('should include life_priorities for quarterly and above', () => {
      const monthly = getReviewDataSources('monthly');
      const quarterly = getReviewDataSources('quarterly');
      const annual = getReviewDataSources('annual');

      expect(monthly).not.toContain('life_priorities');
      expect(quarterly).toContain('life_priorities');
      expect(annual).toContain('life_priorities');
    });

    it('should return array of DataSource type', () => {
      const sources = getReviewDataSources('monthly');
      expect(Array.isArray(sources)).toBe(true);
      // Each source should be a valid DataSource
      const validSources: DataSource[] = ['inbox', 'tasks', 'projects', 'areas', 'goals', 'life_priorities'];
      sources.forEach(source => {
        expect(validSources).toContain(source);
      });
    });
  });

  // ===========================================================================
  // Area Health Tests
  // ===========================================================================

  describe('calculateAreaHealth', () => {
    it('should return score between 0 and 100', () => {
      const area = createMockArea();
      const tasks = [createMockTask({ area_id: area.id, status: 'done' })];

      const health = calculateAreaHealth(area, tasks);

      expect(health.score).toBeGreaterThanOrEqual(0);
      expect(health.score).toBeLessThanOrEqual(100);
    });

    it('should score based on task completion rate', () => {
      const area = createMockArea();

      // 80% completion
      const tasksHighCompletion = [
        createMockTask({ id: 'task_1', area_id: area.id, status: 'done' }),
        createMockTask({ id: 'task_2', area_id: area.id, status: 'done' }),
        createMockTask({ id: 'task_3', area_id: area.id, status: 'done' }),
        createMockTask({ id: 'task_4', area_id: area.id, status: 'done' }),
        createMockTask({ id: 'task_5', area_id: area.id, status: 'todo' }),
      ];

      // 20% completion
      const tasksLowCompletion = [
        createMockTask({ id: 'task_1', area_id: area.id, status: 'done' }),
        createMockTask({ id: 'task_2', area_id: area.id, status: 'todo' }),
        createMockTask({ id: 'task_3', area_id: area.id, status: 'todo' }),
        createMockTask({ id: 'task_4', area_id: area.id, status: 'blocked' }),
        createMockTask({ id: 'task_5', area_id: area.id, status: 'in_progress' }),
      ];

      const highCompletionHealth = calculateAreaHealth(area, tasksHighCompletion);
      const lowCompletionHealth = calculateAreaHealth(area, tasksLowCompletion);

      expect(highCompletionHealth.score).toBeGreaterThan(lowCompletionHealth.score);
    });

    it('should factor in recency of activity', () => {
      const tasks: Task[] = [];

      // Recent area (updated today)
      const recentArea = createMockArea({
        id: 'area_recent',
        updated_at: new Date().toISOString(),
      });

      // Stale area (not updated in 30 days)
      const staleArea = createMockArea({
        id: 'area_stale',
        updated_at: daysAgo(30),
      });

      const recentHealth = calculateAreaHealth(recentArea, tasks);
      const staleHealth = calculateAreaHealth(staleArea, tasks);

      expect(recentHealth.score).toBeGreaterThan(staleHealth.score);
    });

    it('should include health breakdown', () => {
      const area = createMockArea();
      const tasks = [createMockTask({ area_id: area.id })];

      const health = calculateAreaHealth(area, tasks);

      expect(health.breakdown).toBeDefined();
      expect(health.breakdown).toHaveProperty('taskCompletion');
      expect(health.breakdown).toHaveProperty('activityRecency');
      expect(health.breakdown).toHaveProperty('responsibilityTracking');
    });

    it('should identify neglected areas (score < 30)', () => {
      // Neglected: no tasks, stale, no responsibilities tracked
      const neglectedArea = createMockArea({
        id: 'area_neglected',
        updated_at: daysAgo(60),
        responsibilities: [],
      });

      const health = calculateAreaHealth(neglectedArea, []);

      expect(health.isNeglected).toBe(true);
      expect(health.score).toBeLessThan(30);
    });

    it('should not mark active areas as neglected', () => {
      const activeArea = createMockArea({
        updated_at: new Date().toISOString(),
        responsibilities: ['Responsibility 1', 'Responsibility 2'],
      });

      const tasks = [
        createMockTask({ area_id: activeArea.id, status: 'done' }),
        createMockTask({ area_id: activeArea.id, status: 'done' }),
      ];

      const health = calculateAreaHealth(activeArea, tasks);

      expect(health.isNeglected).toBe(false);
    });

    it('should include area ID in result', () => {
      const area = createMockArea({ id: 'area_specific123' });
      const health = calculateAreaHealth(area, []);

      expect(health.areaId).toBe('area_specific123');
    });

    it('should include area name in result when available', () => {
      const area = createMockArea({ name: 'Health & Fitness' });
      const health = calculateAreaHealth(area, []);

      expect(health.areaName).toBe('Health & Fitness');
    });

    it('should handle areas with responsibilities', () => {
      const areaWithResponsibilities = createMockArea({
        responsibilities: ['Exercise', 'Nutrition', 'Sleep'],
      });

      const areaWithoutResponsibilities = createMockArea({
        responsibilities: [],
      });

      const withHealth = calculateAreaHealth(areaWithResponsibilities, []);
      const withoutHealth = calculateAreaHealth(areaWithoutResponsibilities, []);

      // Having defined responsibilities should contribute positively
      expect(withHealth.breakdown.responsibilityTracking).toBeGreaterThan(
        withoutHealth.breakdown.responsibilityTracking
      );
    });
  });

  // ===========================================================================
  // Stuck Items Tests
  // ===========================================================================

  describe('getStuckItems', () => {
    it('should return tasks with no updates in N days', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', updated_at: daysAgo(10) }),
        createMockTask({ id: 'task_2', status: 'todo', updated_at: daysAgo(3) }),
        createMockTask({ id: 'task_3', status: 'in_progress', updated_at: daysAgo(14) }),
      ];

      const stuck = getStuckItems(tasks, { days: 7 });

      // Only tasks with updates 7+ days ago should be returned
      expect(stuck.length).toBe(2);
      stuck.forEach(item => {
        expect(item.daysSinceUpdate).toBeGreaterThanOrEqual(7);
      });
    });

    it('should default to 7 days threshold', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', updated_at: daysAgo(8) }),
        createMockTask({ id: 'task_2', status: 'todo', updated_at: daysAgo(5) }),
      ];

      const stuck = getStuckItems(tasks);

      // Should use default 7 days
      expect(stuck.length).toBe(1);
      expect(stuck[0].id).toBe('task_1');
    });

    it('should filter by status (active statuses only)', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', updated_at: daysAgo(10) }),
        createMockTask({ id: 'task_2', status: 'in_progress', updated_at: daysAgo(10) }),
        createMockTask({ id: 'task_3', status: 'blocked', updated_at: daysAgo(10) }),
        createMockTask({ id: 'task_4', status: 'done', updated_at: daysAgo(10) }),
      ];

      const stuck = getStuckItems(tasks, { days: 7 });

      // Canonical active (non-done) statuses are stuck; done is not
      expect(stuck.length).toBe(3);
      stuck.forEach(item => {
        expect(['todo', 'queued', 'in_progress', 'blocked']).toContain(item.status);
      });
    });

    it('should not include done tasks', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'done', updated_at: daysAgo(30) }),
        createMockTask({ id: 'task_2', status: 'todo', updated_at: daysAgo(30) }),
      ];

      const stuck = getStuckItems(tasks, { days: 7 });

      expect(stuck.every(t => t.status !== 'done')).toBe(true);
      expect(stuck.some(t => t.id === 'task_2')).toBe(true);
    });

    it('should sort by days stuck descending', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', updated_at: daysAgo(10) }),
        createMockTask({ id: 'task_2', status: 'todo', updated_at: daysAgo(30) }),
        createMockTask({ id: 'task_3', status: 'todo', updated_at: daysAgo(15) }),
      ];

      const stuck = getStuckItems(tasks, { days: 7 });

      // Should be sorted by most stuck first
      for (let i = 1; i < stuck.length; i++) {
        expect(stuck[i - 1].daysSinceUpdate).toBeGreaterThanOrEqual(stuck[i].daysSinceUpdate);
      }
    });

    it('should return StuckItem type with required fields', () => {
      const tasks = [createMockTask({ id: 'task_test', title: 'Test', status: 'todo', updated_at: daysAgo(10) })];

      const stuck = getStuckItems(tasks, { days: 7 });

      expect(stuck.length).toBe(1);
      expect(stuck[0]).toHaveProperty('id');
      expect(stuck[0]).toHaveProperty('title');
      expect(stuck[0]).toHaveProperty('type');
      expect(stuck[0]).toHaveProperty('status');
      expect(stuck[0]).toHaveProperty('updatedAt');
      expect(stuck[0]).toHaveProperty('daysSinceUpdate');
    });

    it('should return empty array when no tasks are stuck', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', updated_at: new Date().toISOString() }),
        createMockTask({ id: 'task_2', status: 'in_progress', updated_at: daysAgo(2) }),
      ];

      const stuck = getStuckItems(tasks, { days: 7 });

      expect(stuck).toEqual([]);
    });
  });

  // ===========================================================================
  // Archive Candidates Tests
  // ===========================================================================

  describe('getArchiveCandidates', () => {
    // Note: These tests will need mock data from filesystem or passed in
    // For now we test the interface and basic behavior

    it('should return completed projects older than threshold', () => {
      const projects = [
        createMockProject({ id: 'proj_1', status: 'completed', updated_at: daysAgo(45) }),
        createMockProject({ id: 'proj_2', status: 'completed', updated_at: daysAgo(15) }),
        createMockProject({ id: 'proj_3', status: 'active', updated_at: daysAgo(45) }),
      ];

      const candidates = getArchiveCandidates({ completedDaysAgo: 30 }, { projects });

      expect(candidates.projects.length).toBeGreaterThanOrEqual(1);
      expect(candidates.projects.every(p => p.status === 'completed')).toBe(true);
    });

    it('should return cancelled projects', () => {
      const projects = [
        createMockProject({ id: 'proj_1', status: 'cancelled', updated_at: daysAgo(10) }),
        createMockProject({ id: 'proj_2', status: 'active', updated_at: daysAgo(10) }),
      ];

      const candidates = getArchiveCandidates({}, { projects });

      expect(candidates.projects.some(p => p.status === 'cancelled')).toBe(true);
    });

    it('should return inactive resources (no access in N days)', () => {
      const resources = [
        { id: 'res_1', name: 'Old Manual', lastAccessed: daysAgo(120) },
        { id: 'res_2', name: 'Recent Doc', lastAccessed: daysAgo(30) },
      ];

      const candidates = getArchiveCandidates({ resourceInactiveDays: 90 }, { resources });

      expect(candidates.resources).toBeDefined();
      expect(candidates.resources.length).toBeGreaterThanOrEqual(1);
    });

    it('should return dormant areas', () => {
      const areas = [
        createMockArea({ id: 'area_1', status: 'dormant' }),
        createMockArea({ id: 'area_2', status: 'active' }),
      ];

      const candidates = getArchiveCandidates({}, { areas });

      expect(candidates.areas).toBeDefined();
      expect(candidates.areas.some(a => a.status === 'dormant')).toBe(true);
    });

    it('should default to 30 days for completed projects', () => {
      const projects = [
        createMockProject({ id: 'proj_1', status: 'completed', updated_at: daysAgo(35) }),
        createMockProject({ id: 'proj_2', status: 'completed', updated_at: daysAgo(20) }),
      ];

      const candidates = getArchiveCandidates({}, { projects });

      // Should only include project completed 35 days ago (> 30 default)
      expect(candidates.projects.some(p => p.id === 'proj_1')).toBe(true);
      expect(candidates.projects.some(p => p.id === 'proj_2')).toBe(false);
    });

    it('should return ArchiveCandidates type structure', () => {
      const candidates = getArchiveCandidates({}, {});

      expect(candidates).toHaveProperty('projects');
      expect(candidates).toHaveProperty('areas');
      expect(candidates).toHaveProperty('resources');
      expect(Array.isArray(candidates.projects)).toBe(true);
      expect(Array.isArray(candidates.areas)).toBe(true);
      expect(Array.isArray(candidates.resources)).toBe(true);
    });
  });

  // ===========================================================================
  // Upcoming Deadlines Tests
  // ===========================================================================

  describe('getUpcomingDeadlines', () => {
    it('should return tasks/projects with deadlines within N days', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', due_date: dateOnly(5) }),
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(20) }),
        createMockTask({ id: 'task_3', status: 'todo', due_date: dateOnly(10) }),
      ];

      const upcoming = getUpcomingDeadlines({ days: 14 }, { tasks });

      // Only tasks with deadlines within 14 days
      expect(upcoming.length).toBe(2);
      upcoming.forEach(d => {
        expect(d.daysUntil).toBeLessThanOrEqual(14);
      });
    });

    it('should sort by deadline ascending', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', due_date: dateOnly(10) }),
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(3) }),
        createMockTask({ id: 'task_3', status: 'todo', due_date: dateOnly(7) }),
      ];

      const upcoming = getUpcomingDeadlines({ days: 30 }, { tasks });

      for (let i = 1; i < upcoming.length; i++) {
        expect(upcoming[i - 1].deadline <= upcoming[i].deadline).toBe(true);
      }
    });

    it('should include overdue items when requested', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', due_date: dateOnly(-5) }), // 5 days overdue
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(5) }),
      ];

      const upcoming = getUpcomingDeadlines({ days: 14, includeOverdue: true }, { tasks });

      expect(upcoming.some(d => d.daysUntil < 0)).toBe(true);
    });

    it('should not include overdue items by default', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', due_date: dateOnly(-5) }),
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(5) }),
      ];

      const upcoming = getUpcomingDeadlines({ days: 14 }, { tasks });

      expect(upcoming.every(d => d.daysUntil >= 0)).toBe(true);
    });

    it('should not include done items', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'done', due_date: dateOnly(5) }),
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(5) }),
      ];

      const upcoming = getUpcomingDeadlines({ days: 14 }, { tasks });

      expect(upcoming.every(d => d.status !== 'done')).toBe(true);
    });

    it('should include projects with deadlines', () => {
      const projects = [
        createMockProject({
          id: 'proj_1',
          status: 'active',
          deadline: daysFromNow(10),
        }),
      ];

      const upcoming = getUpcomingDeadlines({ days: 14 }, { projects });

      expect(upcoming.some(d => d.type === 'project')).toBe(true);
    });

    it('should return DeadlineItem type with required fields', () => {
      const tasks = [createMockTask({ id: 'task_1', title: 'Test', status: 'todo', due_date: dateOnly(5) })];

      const upcoming = getUpcomingDeadlines({ days: 14 }, { tasks });

      expect(upcoming.length).toBe(1);
      expect(upcoming[0]).toHaveProperty('id');
      expect(upcoming[0]).toHaveProperty('title');
      expect(upcoming[0]).toHaveProperty('type');
      expect(upcoming[0]).toHaveProperty('deadline');
      expect(upcoming[0]).toHaveProperty('status');
      expect(upcoming[0]).toHaveProperty('daysUntil');
    });
  });

  // ===========================================================================
  // Overdue Tasks Tests
  // ===========================================================================

  describe('getOverdueTasks', () => {
    it('should return tasks past their deadline', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', due_date: dateOnly(-5) }),
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(5) }),
        createMockTask({ id: 'task_3', status: 'todo', due_date: dateOnly(-10) }),
      ];

      const overdue = getOverdueTasks({ tasks });

      expect(overdue.length).toBe(2);
      overdue.forEach(t => {
        expect(new Date(t.deadline) < new Date()).toBe(true);
      });
    });

    it('should not include tasks without deadlines', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo' }), // No due_date
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(-5) }),
      ];

      const overdue = getOverdueTasks({ tasks });

      expect(overdue.every(t => t.deadline !== undefined)).toBe(true);
      expect(overdue.length).toBe(1);
    });

    it('should sort by most overdue first', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', due_date: dateOnly(-5) }),
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(-15) }),
        createMockTask({ id: 'task_3', status: 'todo', due_date: dateOnly(-2) }),
      ];

      const overdue = getOverdueTasks({ tasks });

      // Most overdue (oldest deadline) should be first
      for (let i = 1; i < overdue.length; i++) {
        expect(overdue[i - 1].deadline <= overdue[i].deadline).toBe(true);
      }
    });

    it('should not include done tasks', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'done', due_date: dateOnly(-5) }),
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(-5) }),
      ];

      const overdue = getOverdueTasks({ tasks });

      expect(overdue.every(t => t.status !== 'done')).toBe(true);
    });

    it('should return empty array when no tasks are overdue', () => {
      const tasks = [
        createMockTask({ id: 'task_1', status: 'todo', due_date: dateOnly(5) }),
        createMockTask({ id: 'task_2', status: 'todo', due_date: dateOnly(10) }),
      ];

      const overdue = getOverdueTasks({ tasks });

      expect(overdue).toEqual([]);
    });
  });

  // ===========================================================================
  // Type Verification Tests
  // ===========================================================================

  describe('types', () => {
    it('should export ReviewCycle type', () => {
      const cycle: ReviewCycle = 'weekly';
      expect(['daily', 'weekly', 'monthly', 'quarterly', 'annual']).toContain(cycle);
    });

    it('should export ReviewScope type', () => {
      const scope: ReviewScope = { start: '2026-01-01', end: '2026-01-07', cycle: 'weekly' };
      expect(scope).toHaveProperty('start');
      expect(scope).toHaveProperty('end');
      expect(scope).toHaveProperty('cycle');
    });

    it('should export DataSource type', () => {
      const sources: DataSource[] = ['inbox', 'tasks', 'projects', 'areas', 'goals', 'life_priorities'];
      expect(sources.length).toBe(6);
    });

    it('should export AreaHealth type', () => {
      const health: AreaHealth = {
        areaId: 'area_test',
        score: 75,
        breakdown: { taskCompletion: 80, activityRecency: 70, responsibilityTracking: 75 },
        isNeglected: false,
      };
      expect(health).toBeDefined();
      expect(typeof health.score).toBe('number');
      expect(typeof health.isNeglected).toBe('boolean');
    });

    it('should export StuckItem type', () => {
      const stuck: StuckItem = {
        id: 'task_test',
        title: 'Test Task',
        type: 'task',
        status: 'todo',
        updatedAt: '2026-01-01T00:00:00Z',
        daysSinceUpdate: 10,
      };
      expect(stuck).toBeDefined();
      expect(stuck.type).toBe('task');
    });

    it('should export ArchiveCandidates type', () => {
      const candidates: ArchiveCandidates = {
        projects: [],
        areas: [],
        resources: [],
      };
      expect(candidates).toBeDefined();
      expect(Array.isArray(candidates.projects)).toBe(true);
    });

    it('should export DeadlineItem type', () => {
      const deadline: DeadlineItem = {
        id: 'task_test',
        title: 'Test Task',
        type: 'task',
        deadline: '2026-02-01',
        status: 'todo',
        daysUntil: 5,
      };
      expect(deadline).toBeDefined();
      expect(deadline.type).toBe('task');
    });
  });
});
