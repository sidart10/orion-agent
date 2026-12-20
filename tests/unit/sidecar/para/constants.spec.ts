/**
 * Tests for para/constants.mjs
 *
 * Validates PARA constants, slug generation, and ID generation.
 */
import { describe, it, expect } from 'vitest';
import {
  PARA_CATEGORIES,
  ENTITY_TYPES,
  SLUG_REGEX,
  DATE_REGEX,
  toSlug,
  generateId,
} from '../../../../src-tauri/sidecar/para/constants.mjs';

describe('para/constants', () => {
  describe('PARA_CATEGORIES', () => {
    it('contains all 5 uppercase PARA categories', () => {
      expect(PARA_CATEGORIES).toEqual(['Projects', 'Areas', 'Resources', 'Archive', 'Inbox']);
    });

    it('categories are all uppercase-first', () => {
      for (const cat of PARA_CATEGORIES) {
        expect(cat[0]).toBe(cat[0].toUpperCase());
      }
    });
  });

  describe('ENTITY_TYPES', () => {
    it('defines project, area, resource types', () => {
      expect(Object.keys(ENTITY_TYPES)).toEqual(['project', 'area', 'resource']);
    });

    it('project uses Projects directory', () => {
      expect(ENTITY_TYPES.project.dir).toBe('Projects');
      expect(ENTITY_TYPES.project.prefix).toBe('proj_');
      expect(ENTITY_TYPES.project.statuses).toContain('active');
      expect(ENTITY_TYPES.project.statuses).toContain('completed');
    });

    it('area uses Areas directory', () => {
      expect(ENTITY_TYPES.area.dir).toBe('Areas');
      expect(ENTITY_TYPES.area.prefix).toBe('area_');
      expect(ENTITY_TYPES.area.statuses).toContain('active');
      expect(ENTITY_TYPES.area.statuses).toContain('dormant');
    });

    it('resource uses Resources directory', () => {
      expect(ENTITY_TYPES.resource.dir).toBe('Resources');
      expect(ENTITY_TYPES.resource.prefix).toBe('res_');
      expect(ENTITY_TYPES.resource.statuses).toContain('active');
      expect(ENTITY_TYPES.resource.statuses).toContain('archived');
    });
  });

  describe('SLUG_REGEX', () => {
    it('matches valid slugs', () => {
      expect(SLUG_REGEX.test('my-project')).toBe(true);
      expect(SLUG_REGEX.test('hello-world')).toBe(true);
      expect(SLUG_REGEX.test('test123')).toBe(true);
      expect(SLUG_REGEX.test('a1')).toBe(true);
    });

    it('rejects invalid slugs', () => {
      expect(SLUG_REGEX.test('-leading')).toBe(false);
      expect(SLUG_REGEX.test('trailing-')).toBe(false);
      expect(SLUG_REGEX.test('UPPERCASE')).toBe(false);
      expect(SLUG_REGEX.test('has spaces')).toBe(false);
    });
  });

  describe('DATE_REGEX', () => {
    it('matches YYYY-MM-DD format', () => {
      expect(DATE_REGEX.test('2026-03-06')).toBe(true);
      expect(DATE_REGEX.test('2025-01-15')).toBe(true);
    });

    it('rejects invalid dates', () => {
      expect(DATE_REGEX.test('03-06-2026')).toBe(false);
      expect(DATE_REGEX.test('2026/03/06')).toBe(false);
      expect(DATE_REGEX.test('March 6')).toBe(false);
    });
  });

  describe('toSlug', () => {
    it('converts names to kebab-case', () => {
      expect(toSlug('My New Project')).toBe('my-new-project');
      expect(toSlug('Hello World!')).toBe('hello-world');
    });

    it('handles special characters', () => {
      expect(toSlug('Test & Validate')).toBe('test-validate');
      expect(toSlug('100% Complete')).toBe('100-complete');
    });

    it('strips leading and trailing hyphens', () => {
      expect(toSlug('  Hello  ')).toBe('hello');
      expect(toSlug('---test---')).toBe('test');
    });

    it('collapses multiple hyphens', () => {
      expect(toSlug('one   two   three')).toBe('one-two-three');
    });
  });

  describe('generateId', () => {
    it('produces ID with correct prefix', () => {
      const id = generateId('proj_');
      expect(id.startsWith('proj_')).toBe(true);
    });

    it('produces 12-char random suffix', () => {
      const id = generateId('proj_');
      // prefix length + 12 random chars
      expect(id.length).toBe('proj_'.length + 12);
    });

    it('generates unique IDs', () => {
      const ids = new Set(Array.from({ length: 100 }, () => generateId('test_')));
      expect(ids.size).toBe(100);
    });

    it('uses only alphanumeric characters', () => {
      const id = generateId('x_');
      const suffix = id.slice(2);
      expect(/^[A-Za-z0-9]+$/.test(suffix)).toBe(true);
    });
  });
});
