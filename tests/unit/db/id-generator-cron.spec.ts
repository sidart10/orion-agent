/**
 * Tests for Cron Job ID Prefixes
 *
 * TDD Phase: RED - Write failing tests first.
 * These tests will FAIL because cronJob and cronRun prefixes don't exist in ID_PREFIXES yet.
 *
 * New prefixes:
 *   - cronJob: 'cjob'
 *   - cronRun: 'crun'
 *
 * Total prefix count after implementation: 15 (13 existing + 2 new)
 */
import { describe, it, expect } from 'vitest';
import {
  generateId,
  validateId,
  getIdPrefix,
  ID_PREFIXES,
} from '@/db/schema';

describe('Cron Job ID Prefixes', () => {
  describe('ID_PREFIXES constant', () => {
    it('has cronJob prefix mapped to cjob', () => {
      expect(ID_PREFIXES.cronJob).toBe('cjob');
    });

    it('has cronRun prefix mapped to crun', () => {
      expect(ID_PREFIXES.cronRun).toBe('crun');
    });

    it('has 17 total prefixes (13 existing + 2 cron + 1 artifact + 1 pageVersion)', () => {
      const prefixCount = Object.keys(ID_PREFIXES).length;
      expect(prefixCount).toBe(17);
    });

    it('still has all 13 existing prefixes', () => {
      // Ensure adding cron prefixes did not break existing ones
      expect(ID_PREFIXES.conversation).toBe('conv');
      expect(ID_PREFIXES.message).toBe('msg');
      expect(ID_PREFIXES.session).toBe('sess');
      expect(ID_PREFIXES.project).toBe('proj');
      expect(ID_PREFIXES.area).toBe('area');
      expect(ID_PREFIXES.contact).toBe('cont');
      expect(ID_PREFIXES.template).toBe('tmpl');
      expect(ID_PREFIXES.note).toBe('note');
      expect(ID_PREFIXES.procedure).toBe('proc');
      expect(ID_PREFIXES.preference).toBe('pref');
      expect(ID_PREFIXES.inboxItem).toBe('inbox');
      expect(ID_PREFIXES.task).toBe('task');
      expect(ID_PREFIXES.resource).toBe('res');
    });
  });

  describe('generateId for cron types', () => {
    it('generates cronJob ID with cjob_ prefix', () => {
      const id = generateId('cronJob');
      expect(id).toMatch(/^cjob_[a-z0-9]{12}$/);
    });

    it('generates cronRun ID with crun_ prefix', () => {
      const id = generateId('cronRun');
      expect(id).toMatch(/^crun_[a-z0-9]{12}$/);
    });

    it('generates unique cronJob IDs', () => {
      const ids = new Set<string>();
      for (let i = 0; i < 50; i++) {
        ids.add(generateId('cronJob'));
      }
      expect(ids.size).toBe(50);
    });

    it('generates unique cronRun IDs', () => {
      const ids = new Set<string>();
      for (let i = 0; i < 50; i++) {
        ids.add(generateId('cronRun'));
      }
      expect(ids.size).toBe(50);
    });
  });

  describe('validateId for cron types', () => {
    it('validates correct cronJob IDs', () => {
      expect(validateId('cjob_a1b2c3d4e5f6', 'cronJob')).toBe(true);
      expect(validateId('cjob_000000000000', 'cronJob')).toBe(true);
      expect(validateId('cjob_zzzzzzzzzzzz', 'cronJob')).toBe(true);
    });

    it('validates correct cronRun IDs', () => {
      expect(validateId('crun_a1b2c3d4e5f6', 'cronRun')).toBe(true);
      expect(validateId('crun_000000000000', 'cronRun')).toBe(true);
      expect(validateId('crun_zzzzzzzzzzzz', 'cronRun')).toBe(true);
    });

    it('rejects cronJob IDs with wrong prefix', () => {
      expect(validateId('crun_a1b2c3d4e5f6', 'cronJob')).toBe(false);
      expect(validateId('conv_a1b2c3d4e5f6', 'cronJob')).toBe(false);
      expect(validateId('proj_a1b2c3d4e5f6', 'cronJob')).toBe(false);
    });

    it('rejects cronRun IDs with wrong prefix', () => {
      expect(validateId('cjob_a1b2c3d4e5f6', 'cronRun')).toBe(false);
      expect(validateId('conv_a1b2c3d4e5f6', 'cronRun')).toBe(false);
      expect(validateId('msg_a1b2c3d4e5f6', 'cronRun')).toBe(false);
    });

    it('rejects cronJob IDs with wrong length', () => {
      expect(validateId('cjob_a1b2c3d4e5f', 'cronJob')).toBe(false);  // 11 chars (too short)
      expect(validateId('cjob_a1b2c3d4e5f6g', 'cronJob')).toBe(false); // 13 chars (too long)
    });

    it('rejects cronRun IDs with wrong length', () => {
      expect(validateId('crun_a1b2c3d4e5f', 'cronRun')).toBe(false);  // 11 chars (too short)
      expect(validateId('crun_a1b2c3d4e5f6g', 'cronRun')).toBe(false); // 13 chars (too long)
    });

    it('rejects invalid formats for cron types', () => {
      expect(validateId('invalid', 'cronJob')).toBe(false);
      expect(validateId('', 'cronJob')).toBe(false);
      expect(validateId('cjob-a1b2c3d4e5f6', 'cronJob')).toBe(false); // wrong separator
      expect(validateId('invalid', 'cronRun')).toBe(false);
      expect(validateId('', 'cronRun')).toBe(false);
      expect(validateId('crun-a1b2c3d4e5f6', 'cronRun')).toBe(false); // wrong separator
    });
  });

  describe('getIdPrefix for cron types', () => {
    it('extracts cjob prefix from cronJob IDs', () => {
      expect(getIdPrefix('cjob_a1b2c3d4e5f6')).toBe('cjob');
    });

    it('extracts crun prefix from cronRun IDs', () => {
      expect(getIdPrefix('crun_a1b2c3d4e5f6')).toBe('crun');
    });
  });
});
