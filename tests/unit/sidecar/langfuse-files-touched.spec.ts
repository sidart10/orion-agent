/**
 * Langfuse Files Touched Tracking Tests
 *
 * TDD RED Phase: Tests for file path tracking from Read/Write/Edit tools
 * to populate Langfuse trace metadata.
 *
 * These tests will FAIL because:
 * - The module 'src-tauri/sidecar/observability/langfuse-helpers.mjs' does not exist yet
 *
 * File tracking provides:
 * - Extraction of file paths from tool inputs
 * - Deduplication of paths
 * - Read vs Write distinction
 * - Summary for trace metadata
 */

import { describe, it, expect, beforeEach } from 'vitest';

// This import will FAIL - module doesn't exist yet
import {
  extractFilePath,
  trackFileTouched,
  getFilesTouched,
  resetFilesTracking,
  getFilesTouchedSummary,
} from '../../../src-tauri/sidecar/observability/langfuse-helpers.mjs';

describe('Files Touched Tracking', () => {
  beforeEach(() => {
    resetFilesTracking();
  });

  describe('extractFilePath', () => {
    it('should extract file_path from Read tool input', () => {
      const input = { file_path: '/Users/test/file.ts' };
      const result = extractFilePath('Read', input);
      expect(result).toBe('/Users/test/file.ts');
    });

    it('should extract file_path from Write tool input', () => {
      const input = { file_path: '/src/index.ts', content: 'hello' };
      const result = extractFilePath('Write', input);
      expect(result).toBe('/src/index.ts');
    });

    it('should extract file_path from Edit tool input', () => {
      const input = { file_path: '/config.json', old_string: 'a', new_string: 'b' };
      const result = extractFilePath('Edit', input);
      expect(result).toBe('/config.json');
    });

    it('should extract command from Bash tool input', () => {
      const input = { command: 'npm run test' };
      const result = extractFilePath('Bash', input);
      expect(result).toBeNull(); // Bash doesn't have file_path
    });

    it('should return null for missing file_path', () => {
      const input = { other: 'field' };
      const result = extractFilePath('Read', input);
      expect(result).toBeNull();
    });

    it('should return null for null input', () => {
      const result = extractFilePath('Read', null);
      expect(result).toBeNull();
    });

    it('should handle Glob tool pattern', () => {
      const input = { pattern: '**/*.ts', path: '/src' };
      const result = extractFilePath('Glob', input);
      // Glob uses 'path' not 'file_path'
      expect(result).toBe('/src');
    });

    it('should handle Grep tool with path', () => {
      const input = { pattern: 'TODO', path: '/src/utils' };
      const result = extractFilePath('Grep', input);
      expect(result).toBe('/src/utils');
    });
  });

  describe('trackFileTouched', () => {
    it('should track a read file', () => {
      trackFileTouched('/test/file.ts', 'read');
      const files = getFilesTouched();

      expect(files.read).toContain('/test/file.ts');
    });

    it('should track a written file', () => {
      trackFileTouched('/test/output.ts', 'write');
      const files = getFilesTouched();

      expect(files.write).toContain('/test/output.ts');
    });

    it('should deduplicate repeated file reads', () => {
      trackFileTouched('/same/file.ts', 'read');
      trackFileTouched('/same/file.ts', 'read');
      trackFileTouched('/same/file.ts', 'read');

      const files = getFilesTouched();
      expect(files.read.filter((f: string) => f === '/same/file.ts').length).toBe(1);
    });

    it('should track same file as both read and write', () => {
      trackFileTouched('/src/component.tsx', 'read');
      trackFileTouched('/src/component.tsx', 'write');

      const files = getFilesTouched();
      expect(files.read).toContain('/src/component.tsx');
      expect(files.write).toContain('/src/component.tsx');
    });

    it('should track multiple different files', () => {
      trackFileTouched('/file1.ts', 'read');
      trackFileTouched('/file2.ts', 'read');
      trackFileTouched('/file3.ts', 'write');

      const files = getFilesTouched();
      expect(files.read).toHaveLength(2);
      expect(files.write).toHaveLength(1);
    });
  });

  describe('getFilesTouched', () => {
    it('should return empty arrays when no files tracked', () => {
      const files = getFilesTouched();

      expect(files.read).toEqual([]);
      expect(files.write).toEqual([]);
    });

    it('should return immutable arrays', () => {
      trackFileTouched('/test.ts', 'read');

      const files1 = getFilesTouched();
      files1.read.push('/hacked.ts');

      const files2 = getFilesTouched();
      expect(files2.read).not.toContain('/hacked.ts');
    });
  });

  describe('resetFilesTracking', () => {
    it('should clear all tracked files', () => {
      trackFileTouched('/a.ts', 'read');
      trackFileTouched('/b.ts', 'write');

      resetFilesTracking();

      const files = getFilesTouched();
      expect(files.read).toEqual([]);
      expect(files.write).toEqual([]);
    });
  });

  describe('getFilesTouchedSummary', () => {
    it('should return formatted summary string', () => {
      trackFileTouched('/src/index.ts', 'read');
      trackFileTouched('/src/utils.ts', 'read');
      trackFileTouched('/src/output.ts', 'write');

      const summary = getFilesTouchedSummary();

      expect(summary).toContain('2 files read');
      expect(summary).toContain('1 file written');
    });

    it('should handle singular/plural correctly', () => {
      trackFileTouched('/single.ts', 'read');

      const summary = getFilesTouchedSummary();
      expect(summary).toContain('1 file read');
      expect(summary).not.toContain('files read');
    });

    it('should return empty summary when no files', () => {
      const summary = getFilesTouchedSummary();
      expect(summary).toBe('0 files touched');
    });

    it('should list file names when count is small', () => {
      trackFileTouched('/src/a.ts', 'read');
      trackFileTouched('/src/b.ts', 'write');

      const summary = getFilesTouchedSummary();
      expect(summary).toContain('a.ts');
      expect(summary).toContain('b.ts');
    });

    it('should truncate when many files touched', () => {
      for (let i = 0; i < 20; i++) {
        trackFileTouched(`/src/file${i}.ts`, 'read');
      }

      const summary = getFilesTouchedSummary();
      expect(summary).toContain('20 files read');
      expect(summary).toContain('...');
    });
  });

  describe('edge cases', () => {
    it('should handle paths with spaces', () => {
      trackFileTouched('/path with spaces/file.ts', 'read');

      const files = getFilesTouched();
      expect(files.read).toContain('/path with spaces/file.ts');
    });

    it('should handle Windows-style paths', () => {
      trackFileTouched('C:\\Users\\test\\file.ts', 'read');

      const files = getFilesTouched();
      expect(files.read).toContain('C:\\Users\\test\\file.ts');
    });

    it('should handle relative paths', () => {
      trackFileTouched('./relative/path.ts', 'read');
      trackFileTouched('../parent/path.ts', 'write');

      const files = getFilesTouched();
      expect(files.read).toContain('./relative/path.ts');
      expect(files.write).toContain('../parent/path.ts');
    });

    it('should handle empty path gracefully', () => {
      expect(() => trackFileTouched('', 'read')).not.toThrow();
    });
  });
});
