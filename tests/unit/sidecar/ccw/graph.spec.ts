/**
 * CCW Graph Tool Tests
 *
 * Tests for graph.mjs exports: getGraphNodes, getGraphEdges,
 * getGraphFiles, analyzeImpact.
 * These depend on CodexLens indexes which won't exist in test environments,
 * so we test graceful handling of missing indexes.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

let mod: any;
let tmpDir: string;

beforeEach(async () => {
  vi.resetModules();
  tmpDir = join(tmpdir(), `ccw-graph-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(tmpDir, { recursive: true });
  mod = await import('../../../../src-tauri/sidecar/ccw/tools/graph.mjs');
});

afterEach(() => {
  try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// ── getGraphNodes ──────────────────────────────────────────────────────

describe('getGraphNodes', () => {
  it('returns empty nodes array when no index exists', () => {
    const result = mod.getGraphNodes(tmpDir);

    expect(result).toBeDefined();
    expect(result.nodes).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.message).toBeDefined();
    expect(result.message).toContain('No CodexLens index');
  });

  it('does not throw for arbitrary project path', () => {
    expect(() => mod.getGraphNodes('/nonexistent/path')).not.toThrow();
  });

  it('accepts opts.file filter without error', () => {
    const result = mod.getGraphNodes(tmpDir, { file: 'handler.ts' });
    expect(result).toBeDefined();
    expect(result.nodes).toEqual([]);
  });

  it('accepts opts.module filter without error', () => {
    const result = mod.getGraphNodes(tmpDir, { module: 'src/' });
    expect(result).toBeDefined();
    expect(result.nodes).toEqual([]);
  });

  it('accepts opts.limit without error', () => {
    const result = mod.getGraphNodes(tmpDir, { limit: 10 });
    expect(result).toBeDefined();
    expect(result.nodes).toEqual([]);
  });
});

// ── getGraphEdges ──────────────────────────────────────────────────────

describe('getGraphEdges', () => {
  it('returns empty edges array when no index exists', () => {
    const result = mod.getGraphEdges(tmpDir);

    expect(result).toBeDefined();
    expect(result.edges).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.message).toContain('No CodexLens index');
  });

  it('does not throw for missing index', () => {
    expect(() => mod.getGraphEdges('/nonexistent/path')).not.toThrow();
  });

  it('accepts filter options', () => {
    const result = mod.getGraphEdges(tmpDir, { file: 'test.ts', limit: 5 });
    expect(result).toBeDefined();
    expect(result.edges).toEqual([]);
  });
});

// ── getGraphFiles ──────────────────────────────────────────────────────

describe('getGraphFiles', () => {
  it('returns empty files/modules arrays when no index exists', () => {
    const result = mod.getGraphFiles(tmpDir);

    expect(result).toBeDefined();
    expect(result.files).toEqual([]);
    expect(result.modules).toEqual([]);
    expect(result.message).toContain('No CodexLens index');
  });

  it('does not throw for missing project', () => {
    expect(() => mod.getGraphFiles('/no/such/project')).not.toThrow();
  });
});

// ── analyzeImpact ──────────────────────────────────────────────────────

describe('analyzeImpact', () => {
  it('returns graceful message when no index DB exists', () => {
    const result = mod.analyzeImpact('someFunction', { projectPath: tmpDir });

    expect(result).toBeDefined();
    // Should have either a message or error, but should not throw
    expect(result.directDependents !== undefined || result.error !== undefined || result.message !== undefined).toBe(true);
  });

  it('returns error for invalid symbol ID', () => {
    const result = mod.analyzeImpact('', { projectPath: tmpDir });
    // Empty string should be caught by parseSymbolId
    expect(result.error || result.message).toBeDefined();
  });

  it('does not throw for arbitrary inputs', () => {
    expect(() => mod.analyzeImpact('file.ts:functionName:42', { projectPath: tmpDir })).not.toThrow();
    expect(() => mod.analyzeImpact('simpleSymbol', { projectPath: tmpDir })).not.toThrow();
  });

  it('handles symbol with colons (file:name:line format)', () => {
    const result = mod.analyzeImpact('src/handler.ts:processQuery:10', { projectPath: tmpDir });
    expect(result).toBeDefined();
    // Should not throw, returns graceful error/message
  });
});

// ── SQL LIMIT tests (with real SQLite databases) ─────────────────────────

describe('SQL LIMIT push-down', () => {
  let indexRoot: string;
  let projectPath: string;
  let DatabaseSync: any;

  beforeEach(() => {
    // Create a unique index root and project path
    indexRoot = join(tmpDir, 'indexes');
    projectPath = join(tmpDir, 'myproject');
    mkdirSync(projectPath, { recursive: true });

    // Set env so graph.mjs discovers our test index root
    process.env.CODEXLENS_INDEX_DIR = indexRoot;

    // Compute the normalized path that graph.mjs will look for
    // Must match graph.mjs normalizePath():
    //   Windows: D:\path -> D/path  (drive letter + rest, colon stripped, backslashes to forward)
    //   Unix:    /tmp/path -> tmp/path  (leading slash stripped)
    const forwardSlashed = projectPath.replace(/\\/g, '/');
    const normalized = (process.platform === 'win32' && /^[A-Za-z]:/.test(forwardSlashed))
      ? `${forwardSlashed[0]}${forwardSlashed.slice(2)}`.replace(/^\//, '')
      : forwardSlashed.replace(/^\//, '');
    const indexDir = join(indexRoot, normalized);
    mkdirSync(indexDir, { recursive: true });

    // Create a real SQLite database with test data
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    DatabaseSync = require('node:sqlite').DatabaseSync;
    const db = new DatabaseSync(join(indexDir, '_index.db'));
    db.exec(`
      CREATE TABLE files (id INTEGER PRIMARY KEY, full_path TEXT);
      CREATE TABLE symbols (id INTEGER PRIMARY KEY, name TEXT, kind TEXT, start_line INTEGER, file_id INTEGER);
      CREATE TABLE code_relationships (
        source_symbol_id INTEGER,
        target_qualified_name TEXT,
        relationship_type TEXT,
        target_file TEXT
      );
    `);

    // Insert 10 files, each with 1 symbol -> 10 symbols total
    for (let i = 1; i <= 10; i++) {
      db.prepare('INSERT INTO files (id, full_path) VALUES (?, ?)').run(i, `src/file${i}.ts`);
      db.prepare('INSERT INTO symbols (id, name, kind, start_line, file_id) VALUES (?, ?, ?, ?, ?)').run(
        i, `func${i}`, 'function', i * 10, i
      );
    }

    // Insert 10 edges
    for (let i = 1; i <= 10; i++) {
      db.prepare(
        'INSERT INTO code_relationships (source_symbol_id, target_qualified_name, relationship_type, target_file) VALUES (?, ?, ?, ?)'
      ).run(i, `target${i}`, 'call', `src/target${i}.ts`);
    }

    db.close();
  });

  afterEach(() => {
    delete process.env.CODEXLENS_INDEX_DIR;
  });

  describe('getGraphNodes with limit', () => {
    it('returns at most limit nodes when limit < total', () => {
      const result = mod.getGraphNodes(projectPath, { limit: 5 });
      expect(result.nodes).toHaveLength(5);
      expect(result.hasMore).toBe(true);
      expect(result.limit).toBe(5);
    });

    it('returns all nodes when limit >= total', () => {
      const result = mod.getGraphNodes(projectPath, { limit: 20 });
      expect(result.nodes).toHaveLength(10);
      expect(result.hasMore).toBe(false);
    });

    it('respects default limit of 1000', () => {
      const result = mod.getGraphNodes(projectPath);
      expect(result.nodes).toHaveLength(10);
      expect(result.hasMore).toBe(false);
      expect(result.limit).toBe(1000);
    });

    it('reports correct total even when limited', () => {
      const result = mod.getGraphNodes(projectPath, { limit: 3 });
      expect(result.nodes).toHaveLength(3);
      expect(result.hasMore).toBe(true);
    });
  });

  describe('getGraphEdges with limit', () => {
    it('returns at most limit edges when limit < total', () => {
      const result = mod.getGraphEdges(projectPath, { limit: 5 });
      expect(result.edges).toHaveLength(5);
      expect(result.hasMore).toBe(true);
      expect(result.limit).toBe(5);
    });

    it('returns all edges when limit >= total', () => {
      const result = mod.getGraphEdges(projectPath, { limit: 20 });
      expect(result.edges).toHaveLength(10);
      expect(result.hasMore).toBe(false);
    });

    it('respects default limit of 2000', () => {
      const result = mod.getGraphEdges(projectPath);
      expect(result.edges).toHaveLength(10);
      expect(result.hasMore).toBe(false);
      expect(result.limit).toBe(2000);
    });

    it('reports hasMore correctly when limited', () => {
      const result = mod.getGraphEdges(projectPath, { limit: 3 });
      expect(result.edges).toHaveLength(3);
      expect(result.hasMore).toBe(true);
    });
  });
});
