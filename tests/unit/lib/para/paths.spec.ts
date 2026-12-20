/**
 * Tests for PARA Path Constants and Helpers
 * Story 4.1a: Create PARA Root Directory Structure
 *
 * Updated for vault-aware paths: getOrionPaths() now returns
 * absolute vault-scoped paths via getOrionRoot().
 *
 * The global mock in tests/setup.tsx mocks getOrionRoot() to
 * return '/mock/home/Orion'.
 */
import { describe, it, expect } from 'vitest';

// These imports will fail until we implement the module
import {
  ORION_ROOT,
  ORION_SYSTEM_DIR,
  getOrionPaths,
  type OrionPaths,
} from '@/lib/para/paths';

// The global mock in setup.tsx sets getOrionRoot() => '/mock/home/Orion'
const MOCK_ROOT = '/mock/home/Orion';

describe('PARA Path Constants (Story 4.1a)', () => {
  describe('Constants', () => {
    it('should define ORION_ROOT as "Orion"', () => {
      expect(ORION_ROOT).toBe('Orion');
    });

    it('should define ORION_SYSTEM_DIR as ".orion"', () => {
      expect(ORION_SYSTEM_DIR).toBe('.orion');
    });
  });

  describe('getOrionPaths', () => {
    it('should return OrionPaths with absolute vault root', () => {
      const paths: OrionPaths = getOrionPaths();
      expect(paths.root).toBe(MOCK_ROOT);
    });

    it('should return OrionPaths with system directory path', () => {
      const paths: OrionPaths = getOrionPaths();
      expect(paths.system).toBe(`${MOCK_ROOT}/.orion`);
    });

    it('should return OrionPaths with projects directory path', () => {
      const paths: OrionPaths = getOrionPaths();
      expect(paths.projects).toBe(`${MOCK_ROOT}/Projects`);
    });

    it('should return OrionPaths with areas directory path', () => {
      const paths: OrionPaths = getOrionPaths();
      expect(paths.areas).toBe(`${MOCK_ROOT}/Areas`);
    });

    it('should return OrionPaths with resources directory path', () => {
      const paths: OrionPaths = getOrionPaths();
      expect(paths.resources).toBe(`${MOCK_ROOT}/Resources`);
    });

    it('should return OrionPaths with archive directory path', () => {
      const paths: OrionPaths = getOrionPaths();
      expect(paths.archive).toBe(`${MOCK_ROOT}/Archive`);
    });

    it('should return OrionPaths with inbox directory path', () => {
      const paths: OrionPaths = getOrionPaths();
      expect(paths.inbox).toBe(`${MOCK_ROOT}/Inbox`);
    });

    it('should have all required PARA directories', () => {
      const paths: OrionPaths = getOrionPaths();

      // All paths should be defined
      expect(paths.root).toBeDefined();
      expect(paths.system).toBeDefined();
      expect(paths.projects).toBeDefined();
      expect(paths.areas).toBeDefined();
      expect(paths.resources).toBeDefined();
      expect(paths.archive).toBeDefined();
      expect(paths.inbox).toBeDefined();
    });
  });

  describe('OrionPaths type structure', () => {
    it('should match expected type shape', () => {
      const paths = getOrionPaths();

      // Type checking - all fields should be strings
      expect(typeof paths.root).toBe('string');
      expect(typeof paths.system).toBe('string');
      expect(typeof paths.projects).toBe('string');
      expect(typeof paths.areas).toBe('string');
      expect(typeof paths.resources).toBe('string');
      expect(typeof paths.archive).toBe('string');
      expect(typeof paths.inbox).toBe('string');
    });
  });
});
