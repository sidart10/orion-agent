/**
 * Tests for Phase 3C: First-Turn Vector Recall Enhancement
 *
 * Tests the enhanced getMemoryContext() function in memory-recall.mjs:
 * 1. Backward compatibility — existing callers (2-arg) continue to work
 * 2. First-turn detection via getEnrichmentFromPriorTurn returning null
 * 3. vectorRecallFn invocation with 800ms timeout
 * 4. Merging of vector results with FTS results (dedup)
 * 5. Short prompts (<30 chars) skip vector recall
 * 6. Second+ turns (enrichment exists) skip vector recall
 * 7. Timeout and error handling for vectorRecallFn
 *
 * Uses direct imports since memory-recall.mjs exports pure functions.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir, homedir } from 'os';
import { execSync } from 'child_process';

// ---------------------------------------------------------------------------
// Helper: create test DB and insert chunks (same as memory-context-wiring)
// ---------------------------------------------------------------------------

function runNodeScript(script: string, tmpDir: string): void {
  const scriptPath = join(tmpDir, `_script_${Date.now()}_${Math.random().toString(36).slice(2)}.cjs`);
  writeFileSync(scriptPath, script);
  try {
    execSync(`node ${scriptPath}`, { encoding: 'utf-8', timeout: 5000 });
  } finally {
    try { rmSync(scriptPath); } catch { /* ignore */ }
  }
}

function createTestDb(dbPath: string, tmpDir: string): void {
  const backgroundTopics = [
    'kubernetes deployment scaling strategies for production clusters',
    'react hooks patterns and best practices for state management',
    'rust memory safety ownership borrowing lifetime annotations',
    'python machine learning scikit-learn tensorflow pytorch models',
    'typescript generics conditional types mapped utility types',
    'docker compose networking volumes multi-container applications',
    'aws lambda functions serverless architecture event triggers',
    'graphql schema design resolvers mutations subscriptions',
    'css grid layout flexbox responsive design media queries',
    'nodejs event loop callbacks promises async await patterns',
    'database indexing strategies btree hash covering indexes',
    'git branching workflow rebase merge squash cherry-pick',
    'redis caching patterns pub-sub streams sorted sets',
    'nginx configuration reverse proxy load balancing ssl',
    'oauth authentication flow tokens refresh pkce authorization',
    'websocket real-time bidirectional communication protocols',
    'continuous integration pipeline setup testing deployment',
    'microservices architecture service mesh circuit breaker',
    'api rate limiting throttling quota management strategies',
    'monitoring alerting prometheus grafana observability metrics',
  ];

  const script = `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(${JSON.stringify(dbPath)});
db.exec(\`
  CREATE TABLE IF NOT EXISTS memory_chunks (
    id TEXT PRIMARY KEY,
    entity_id TEXT,
    entity_type TEXT,
    source TEXT NOT NULL DEFAULT 'memory',
    path TEXT,
    start_line INTEGER NOT NULL DEFAULT 0,
    end_line INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    embedding_json TEXT,
    model TEXT NOT NULL DEFAULT 'multilingual-e5-small',
    hash TEXT NOT NULL,
    memory_type TEXT,
    tags TEXT,
    conversation_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
    text,
    id UNINDEXED,
    path UNINDEXED,
    source UNINDEXED,
    entity_id UNINDEXED,
    entity_type UNINDEXED,
    memory_type UNINDEXED,
    tokenize = 'porter'
  );
\`);
const topics = ${JSON.stringify(backgroundTopics)};
for (let i = 0; i < topics.length; i++) {
  db.prepare('INSERT INTO memory_chunks (id, source, text, hash) VALUES (?, ?, ?, ?)').run('bg-' + i, 'learning', topics[i], 'hbg' + i);
  db.prepare('INSERT INTO memory_fts (text, id, source) VALUES (?, ?, ?)').run(topics[i], 'bg-' + i, 'learning');
}
db.close();
`;
  runNodeScript(script, tmpDir);
}

function insertMemoryChunk(
  dbPath: string,
  tmpDir: string,
  chunk: {
    id: string;
    text: string;
    source?: string;
    entityId?: string;
    entityType?: string;
    memoryType?: string;
    hash?: string;
  },
): void {
  const params = {
    id: chunk.id,
    entityId: chunk.entityId || null,
    entityType: chunk.entityType || null,
    source: chunk.source || 'para',
    text: chunk.text,
    hash: chunk.hash || 'hash_' + chunk.id,
    memoryType: chunk.memoryType || null,
  };

  const script = `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(${JSON.stringify(dbPath)});
const params = ${JSON.stringify(params)};
db.prepare(
  "INSERT INTO memory_chunks (id, entity_id, entity_type, source, text, hash, memory_type, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))"
).run(params.id, params.entityId, params.entityType, params.source, params.text, params.hash, params.memoryType);
db.prepare(
  "INSERT INTO memory_fts (text, id, source, entity_id, entity_type, memory_type) VALUES (?, ?, ?, ?, ?, ?)"
).run(params.text, params.id, params.source, params.entityId, params.entityType, params.memoryType);
db.close();
`;
  runNodeScript(script, tmpDir);
}

// ---------------------------------------------------------------------------
// Dynamic import for the ESM module
// ---------------------------------------------------------------------------

let getMemoryContext: Function;
let getEnrichmentFromPriorTurn: Function;

beforeEach(async () => {
  // Dynamic import the ESM module
  const mod = await import(
    '../../../src-tauri/sidecar/hooks/context/memory-recall.mjs'
  );
  getMemoryContext = mod.getMemoryContext;
  getEnrichmentFromPriorTurn = mod.getEnrichmentFromPriorTurn;
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('First-Turn Vector Recall (Phase 3C)', () => {
  const testDir = join(tmpdir(), `orion-vector-recall-test-${process.pid}`);
  let dbPath: string;

  beforeEach(() => {
    mkdirSync(testDir, { recursive: true });
    dbPath = join(testDir, 'test-vector-recall.db');
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
    // Reset ORION_DB_PATH
    delete process.env.ORION_DB_PATH;
  });

  // =========================================================================
  // Backward compatibility — existing 2-arg callers
  // =========================================================================

  describe('backward compatibility', () => {
    it('getMemoryContext(prompt, projectDir) still works without third argument', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'compat-1',
        text: 'Authentication patterns using JWT tokens for secure API access',
        source: 'learning',
        hash: 'hcompat1',
      });

      process.env.ORION_DB_PATH = dbPath;
      const result = getMemoryContext('How does JWT authentication work?', null);

      expect(result).toContain('<memory-context relevance="fts">');
      expect(result).toContain('Authentication');
    });

    it('getMemoryContext(prompt, projectDir) returns null for empty prompt', () => {
      process.env.ORION_DB_PATH = dbPath;
      const result = getMemoryContext('', null);
      expect(result).toBeNull();
    });

    it('getMemoryContext(prompt, projectDir) returns null when no DB', () => {
      delete process.env.ORION_DB_PATH;
      const result = getMemoryContext('test query about things', null);
      expect(result).toBeNull();
    });
  });

  // =========================================================================
  // Third parameter acceptance
  // =========================================================================

  describe('optional third parameter { conversationId, vectorRecallFn }', () => {
    it('accepts an options object with conversationId and vectorRecallFn', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'opt-1',
        text: 'Tauri desktop application development with Rust backend integration',
        source: 'learning',
        hash: 'hopt1',
      });

      process.env.ORION_DB_PATH = dbPath;
      const vectorRecallFn = vi.fn().mockResolvedValue([]);

      // When vectorRecallFn is provided and it's the first turn, returns a Promise
      const result = await getMemoryContext(
        'How does Tauri desktop development work?',
        null,
        { conversationId: 'conv-test-1', vectorRecallFn },
      );

      expect(result).toContain('<memory-context');
    });
  });

  // =========================================================================
  // First-turn detection and vector recall invocation
  // =========================================================================

  describe('first-turn vector recall', () => {
    it('calls vectorRecallFn on first turn when no enrichment cache exists', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'ft-1',
        text: 'Database migration strategies for large-scale applications',
        source: 'learning',
        hash: 'hft1',
      });

      process.env.ORION_DB_PATH = dbPath;

      const vectorRecallFn = vi.fn().mockResolvedValue([
        { content: 'Vector result: schema migration best practices', source: 'learning' },
      ]);

      // No enrichment file exists for this conversationId = first turn
      const result = await getMemoryContext(
        'How should I approach database migration for this project?',
        null,
        { conversationId: 'conv-first-turn-test', vectorRecallFn },
      );

      // vectorRecallFn should have been called
      expect(vectorRecallFn).toHaveBeenCalledOnce();
      // It should be called with the prompt
      expect(vectorRecallFn).toHaveBeenCalledWith(
        'How should I approach database migration for this project?',
      );
    });

    it('merges vector results with FTS results', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'merge-1',
        text: 'SQLite indexing optimization techniques for full-text search',
        source: 'learning',
        hash: 'hmerge1',
      });

      process.env.ORION_DB_PATH = dbPath;

      const vectorRecallFn = vi.fn().mockResolvedValue([
        {
          content: 'Semantic result: database query optimization using prepared statements',
          source: 'learning',
        },
      ]);

      const result = await getMemoryContext(
        'How do I optimize SQLite indexing performance?',
        null,
        { conversationId: 'conv-merge-test', vectorRecallFn },
      );

      expect(result).toContain('<memory-context');
      // Should contain the FTS result
      expect(result).toContain('indexing');
      // Should also contain the merged vector result
      expect(result).toContain('Semantic result');
    });

    it('deduplicates vector results that overlap with FTS results', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'dedup-1',
        text: 'Redis caching patterns for session storage and rate limiting',
        source: 'learning',
        hash: 'hdedup1',
      });

      process.env.ORION_DB_PATH = dbPath;

      // Return a vector result with the same content prefix as the FTS result
      const vectorRecallFn = vi.fn().mockResolvedValue([
        {
          content: 'Redis caching patterns for session storage and rate limiting',
          source: 'learning',
        },
      ]);

      const result = await getMemoryContext(
        'Tell me about Redis caching patterns',
        null,
        { conversationId: 'conv-dedup-test', vectorRecallFn },
      );

      expect(result).toContain('<memory-context');
      // "Redis caching patterns" should appear only ONCE (deduped)
      const matches = result!.match(/Redis caching patterns/g);
      expect(matches?.length).toBe(1);
    });
  });

  // =========================================================================
  // Short prompt skip
  // =========================================================================

  describe('short prompt skip', () => {
    it('does NOT call vectorRecallFn for prompts shorter than 30 chars', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'short-1',
        text: 'Git workflow branching strategy for team development',
        source: 'learning',
        hash: 'hshort1',
      });

      process.env.ORION_DB_PATH = dbPath;
      const vectorRecallFn = vi.fn().mockResolvedValue([]);

      // "Git branching tips" is 18 chars — under the 30-char threshold
      const result = await getMemoryContext(
        'Git branching tips',
        null,
        { conversationId: 'conv-short-test', vectorRecallFn },
      );

      // vectorRecallFn should NOT have been called
      expect(vectorRecallFn).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Second+ turn skip (enrichment cache exists)
  // =========================================================================

  describe('second+ turn skip', () => {
    const enrichDir = join(homedir(), 'Orion', '.cache', 'memory-enrichment');
    const testConvId = `conv-second-turn-${process.pid}`;

    afterEach(() => {
      const filePath = join(enrichDir, `${testConvId}.json`);
      try { rmSync(filePath); } catch { /* ignore */ }
    });

    it('does NOT call vectorRecallFn when enrichment cache exists (second turn)', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'second-1',
        text: 'Deployment pipeline configuration for CI/CD automation',
        source: 'learning',
        hash: 'hsecond1',
      });

      process.env.ORION_DB_PATH = dbPath;

      // Create a valid enrichment file (simulates that turn 1 already ran)
      mkdirSync(enrichDir, { recursive: true });
      writeFileSync(
        join(enrichDir, `${testConvId}.json`),
        JSON.stringify({
          results: '- [learning] Prior turn enrichment data',
          ts: Date.now(),
        }),
      );

      const vectorRecallFn = vi.fn().mockResolvedValue([]);

      const result = await getMemoryContext(
        'How do I set up deployment pipeline configuration for this project?',
        null,
        { conversationId: testConvId, vectorRecallFn },
      );

      // vectorRecallFn should NOT be called — enrichment exists from prior turn
      expect(vectorRecallFn).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Timeout handling
  // =========================================================================

  describe('timeout handling', () => {
    it('returns FTS results when vectorRecallFn times out (>800ms)', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'timeout-1',
        text: 'Nginx reverse proxy configuration for load balancing web servers',
        source: 'learning',
        hash: 'htimeout1',
      });

      process.env.ORION_DB_PATH = dbPath;

      // Simulate a slow vector recall (takes 2s, exceeds 800ms timeout)
      const vectorRecallFn = vi.fn().mockImplementation(
        () => new Promise(resolve => setTimeout(() => resolve([
          { content: 'This should NOT appear — timed out', source: 'learning' },
        ]), 2000)),
      );

      const result = await getMemoryContext(
        'How do I configure Nginx reverse proxy for load balancing?',
        null,
        { conversationId: 'conv-timeout-test', vectorRecallFn },
      );

      // FTS results should still be returned
      expect(result).toContain('<memory-context');
      expect(result).toContain('Nginx');
      // The timed-out vector result should NOT be included
      expect(result).not.toContain('This should NOT appear');
    }, 10000);

    it('returns FTS results when vectorRecallFn throws an error', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'error-1',
        text: 'WebSocket real-time communication protocol implementation details',
        source: 'learning',
        hash: 'herror1',
      });

      process.env.ORION_DB_PATH = dbPath;

      const vectorRecallFn = vi.fn().mockRejectedValue(
        new Error('IPC bridge not available'),
      );

      const result = await getMemoryContext(
        'How does WebSocket real-time communication protocol work?',
        null,
        { conversationId: 'conv-error-test', vectorRecallFn },
      );

      // FTS results should still be returned despite vector recall error
      expect(result).toContain('<memory-context');
      expect(result).toContain('WebSocket');
    });
  });

  // =========================================================================
  // No vectorRecallFn provided — pure FTS behavior
  // =========================================================================

  describe('no vectorRecallFn provided', () => {
    it('works with conversationId but no vectorRecallFn (FTS only)', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'nofn-1',
        text: 'OAuth authentication flow using PKCE for mobile applications',
        source: 'learning',
        hash: 'hnofn1',
      });

      process.env.ORION_DB_PATH = dbPath;

      const result = getMemoryContext(
        'How does OAuth PKCE authentication work for mobile apps?',
        null,
        { conversationId: 'conv-nofn-test' },
      );

      expect(result).toContain('<memory-context');
      expect(result).toContain('OAuth');
    });
  });

  // =========================================================================
  // Vector result with 'text' field (alternative to 'content')
  // =========================================================================

  describe('vector result format handling', () => {
    it('handles vector results with text field instead of content', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'fmt-1',
        text: 'Monitoring system alerting configuration with Prometheus and Grafana',
        source: 'learning',
        hash: 'hfmt1',
      });

      process.env.ORION_DB_PATH = dbPath;

      // Some vector results use 'text' instead of 'content'
      const vectorRecallFn = vi.fn().mockResolvedValue([
        {
          text: 'Vector: alerting thresholds for production monitoring dashboards',
          source: 'learning',
        },
      ]);

      const result = await getMemoryContext(
        'How do I configure Prometheus monitoring and alerting for production systems?',
        null,
        { conversationId: 'conv-fmt-test', vectorRecallFn },
      );

      expect(result).toContain('<memory-context');
      // The vector result with 'text' field should be merged
      expect(result).toContain('alerting thresholds');
    });

    it('handles vector results with snippet field (Rust IPC format)', async () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'snippet-1',
        text: 'API rate limiting throttling quota management for production APIs',
        source: 'learning',
        hash: 'hsnippet1',
      });

      process.env.ORION_DB_PATH = dbPath;

      // Rust memory_search returns results with 'snippet' field
      const vectorRecallFn = vi.fn().mockResolvedValue([
        {
          snippet: 'Vector: token bucket algorithm for rate limiting distributed systems',
          source: 'learning',
        },
      ]);

      const result = await getMemoryContext(
        'How do I implement API rate limiting and throttling for production?',
        null,
        { conversationId: 'conv-snippet-test', vectorRecallFn },
      );

      expect(result).toContain('<memory-context');
      expect(result).toContain('token bucket');
    });
  });
});
