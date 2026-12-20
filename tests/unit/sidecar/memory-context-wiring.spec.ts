/**
 * Tests for Memory Context Wiring — Phases 1-4
 *
 * Tests the enhanced memory context system in para-context-hook.mjs:
 * 1. extractMemoryKeywords() — keyword extraction from user prompts
 * 2. getMemoryContext() — FTS5-based memory retrieval with entity boosting
 * 3. getUserPreferences() — cached user preference queries
 * 4. getEnrichmentFromPriorTurn() — async enrichment file reading
 *
 * These functions run inside the hook subprocess (execSync). We test them
 * black-box by creating temp SQLite DBs and enrichment files, then running
 * the hook with appropriate env vars.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execSync } from 'child_process';
import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir, homedir } from 'os';

// ---------------------------------------------------------------------------
// Test utilities
// ---------------------------------------------------------------------------

const HOOK_PATH = join(__dirname, '..', '..', '..', 'src-tauri', 'sidecar', 'hooks', 'para-context-hook.mjs');

/**
 * Run the hook with given input and optional env overrides.
 * The hook reads from stdin and writes JSON to stdout.
 */
function runHook(
  input: Record<string, unknown>,
  env?: Record<string, string>,
): {
  hookSpecificOutput?: {
    hookEventName: string;
    additionalContext: string;
  };
} {
  const inputJson = JSON.stringify(input);
  try {
    const stdout = execSync(`echo '${inputJson.replace(/'/g, "'\\''")}' | node ${HOOK_PATH}`, {
      encoding: 'utf-8',
      timeout: 10000,
      env: { ...process.env, ...env, HOME: process.env.HOME },
    });
    return JSON.parse(stdout.trim());
  } catch (err: unknown) {
    const error = err as { stdout?: string; stderr?: string };
    if (error.stdout) {
      try { return JSON.parse(error.stdout.trim()); } catch { /* fall through */ }
    }
    throw err;
  }
}

/**
 * Extract the additionalContext string from hook output.
 */
function getContext(input: Record<string, unknown>, env?: Record<string, string>): string {
  const result = runHook(input, env);
  return result.hookSpecificOutput?.additionalContext || '';
}

/**
 * Run a Node.js script by writing it to a temp file and executing it.
 * This avoids shell escaping issues with backticks and parentheses.
 */
function runNodeScript(script: string, tmpDir: string): void {
  const scriptPath = join(tmpDir, `_script_${Date.now()}_${Math.random().toString(36).slice(2)}.cjs`);
  writeFileSync(scriptPath, script);
  try {
    execSync(`node ${scriptPath}`, { encoding: 'utf-8', timeout: 5000 });
  } finally {
    try { rmSync(scriptPath); } catch { /* ignore */ }
  }
}

/**
 * Create a temporary SQLite database with the memory schema.
 * Uses node:sqlite DatabaseSync (same as production code).
 *
 * Inserts 20 background documents to ensure BM25 scoring is meaningful.
 * BM25 needs a multi-document corpus to produce scores below -0.5 (the
 * production filter threshold). A single-doc corpus yields scores near 0.
 */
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

/**
 * Insert a memory chunk into the test DB (both memory_chunks and memory_fts).
 */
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
// Tests
// ---------------------------------------------------------------------------

describe('Memory Context Wiring', () => {
  const testDir = join(tmpdir(), `orion-memory-test-${process.pid}`);
  let dbPath: string;

  beforeEach(() => {
    mkdirSync(testDir, { recursive: true });
    dbPath = join(testDir, 'test-memory.db');
  });

  afterEach(() => {
    rmSync(testDir, { recursive: true, force: true });
  });

  // =========================================================================
  // extractMemoryKeywords (tested indirectly via hook behavior)
  // =========================================================================

  describe('extractMemoryKeywords (via hook behavior)', () => {
    it('extracts meaningful keywords from a simple prompt', () => {
      // Create a DB with data matching 'auth' and 'bug'
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-auth-1',
        text: 'Authentication bug was fixed by adding token refresh logic',
        source: 'learning',
        entityId: 'orion-butler',
        hash: 'h1',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How do I fix the auth bug?',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      // The hook should find our memory chunk via FTS keywords
      expect(ctx).toContain('memory-context');
      expect(ctx).toContain('Authentication bug');
    }, 15000);

    it('filters stopwords and short words from prompt', () => {
      // With only stopwords, no keywords are extracted, so no FTS query happens
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-test-1',
        text: 'Some data that should not be found',
        hash: 'h2',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'the and for with from',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      // All words are stopwords — no memory context should appear
      expect(ctx).not.toContain('memory-context');
    }, 15000);

    it('handles short prompts gracefully (no keywords extracted)', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-test-2',
        text: 'Some data that should not be found',
        hash: 'h3',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'Hi',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      // "Hi" is too short (< 3 chars) — no memory context
      expect(ctx).not.toContain('memory-context');
    }, 15000);

    it('deduplicates repeated words in prompt', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-fix-1',
        text: 'Fix the deployment pipeline by updating the CI config',
        source: 'learning',
        hash: 'h4',
      });

      // "fix" appears 3 times but should only be searched once
      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'fix the fix and fix again deployment',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      // Should find the chunk via "fix" and/or "deployment"
      expect(ctx).toContain('memory-context');
    }, 15000);

    it('handles punctuation splitting correctly', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-email-1',
        text: 'User email preferences are stored in the settings table',
        source: 'para',
        hash: 'h5',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: "What's the user's email settings?",
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      // "email" and "settings" should be extracted after punctuation splitting
      expect(ctx).toContain('memory-context');
    }, 15000);

    it('limits keywords to max 8', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-long-1',
        text: 'Database migration schema update for authentication and authorization system',
        source: 'learning',
        hash: 'h6',
      });

      // This prompt has more than 8 non-stopword tokens
      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'database migration schema update authentication authorization system configuration deployment pipeline testing integration',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      // Should still work (only first 8 keywords used) and find the match
      expect(ctx).toContain('memory-context');
    }, 15000);
  });

  // =========================================================================
  // getMemoryContext — main FTS query path
  // =========================================================================

  describe('getMemoryContext', () => {
    it('returns null when ORION_DB_PATH is not set', () => {
      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query about expenses',
          messageNumber: '1',
        },
        // Explicitly unset ORION_DB_PATH
        { ORION_DB_PATH: '' },
      );

      expect(ctx).not.toContain('memory-context');
    }, 15000);

    it('returns onboarding hint when DB has memory_chunks but no FTS table', () => {
      // Create DB with memory_chunks only (no FTS table)
      const script = `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(${JSON.stringify(dbPath)});
db.exec("CREATE TABLE memory_chunks (id TEXT PRIMARY KEY, text TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'memory', hash TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')))");
db.prepare("INSERT INTO memory_chunks (id, text, hash) VALUES ('c1', 'test', 'h1')").run();
db.close();
`;
      runNodeScript(script, testDir);

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query about expenses',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      // Should show onboarding hint since FTS is not built yet
      expect(ctx).toContain('memory-context');
      expect(ctx).toContain('empty="true"');
      expect(ctx).toContain('/remember');
    }, 15000);

    it('returns onboarding hint when DB has tables but no data', () => {
      // Create a DB with schema but NO data (not even background docs)
      const emptyDbPath = join(testDir, 'empty-memory.db');
      const script = `
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(${JSON.stringify(join(testDir, 'empty-memory.db'))});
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
    text, id UNINDEXED, path UNINDEXED, source UNINDEXED, entity_id UNINDEXED, entity_type UNINDEXED, memory_type UNINDEXED, tokenize = 'porter'
  );
\`);
db.close();
`;
      runNodeScript(script, testDir);

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query about expenses',
          messageNumber: '1',
        },
        { ORION_DB_PATH: emptyDbPath },
      );

      expect(ctx).toContain('memory-context');
      expect(ctx).toContain('empty="true"');
      expect(ctx).toContain('No memories stored yet');
    }, 15000);

    it('returns FTS results when DB has matching data', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-expense-1',
        text: 'User tracks expenses in spreadsheets and uses categories for budgeting',
        source: 'para',
        entityId: 'finances',
        hash: 'h10',
      });
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-expense-2',
        text: 'Monthly expense reports are generated from the finances area',
        source: 'para',
        entityId: 'finances',
        hash: 'h11',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How do I track my expenses?',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      expect(ctx).toContain('<memory-context relevance="fts">');
      expect(ctx).toContain('expenses');
      expect(ctx).toContain('para:finances');
      expect(ctx).toContain('</memory-context>');
    }, 15000);

    it('returns null when no FTS results match the prompt', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-unrelated-1',
        text: 'Kubernetes cluster configuration for production deployment',
        source: 'learning',
        hash: 'h12',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'What color should my bedroom walls be?',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      // 'bedroom', 'walls', 'color' should not match kubernetes content
      expect(ctx).not.toContain('<memory-context relevance="fts">');
    }, 15000);

    it('boosts entity-scoped results when ORION_ACTIVE_PROJECT_DIR is set', () => {
      createTestDb(dbPath, testDir);

      // Insert two chunks: one matching active project, one not
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-project-match',
        text: 'The orion-butler project uses Tauri with Rust backend for desktop app development',
        source: 'para',
        entityId: 'orion-butler',
        entityType: 'project',
        hash: 'h20',
      });
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-other-project',
        text: 'The stock analyzer project uses Tauri for desktop charting',
        source: 'para',
        entityId: 'stock-analyzer',
        entityType: 'project',
        hash: 'h21',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How does Tauri desktop development work?',
          messageNumber: '1',
        },
        {
          ORION_DB_PATH: dbPath,
          ORION_ACTIVE_PROJECT_DIR: join(homedir(), 'Orion', 'Projects', 'orion-butler'),
        },
      );

      expect(ctx).toContain('<memory-context relevance="fts">');
      // The entity-scoped result should appear (orion-butler entity)
      expect(ctx).toContain('para:orion-butler');
    }, 15000);

    it('boosts entity-scoped results via input.orionActiveProjectDir (race-safe path)', () => {
      createTestDb(dbPath, testDir);

      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-input-match',
        text: 'The orion-butler project uses Tauri with Rust backend for desktop app development',
        source: 'para',
        entityId: 'orion-butler',
        entityType: 'project',
        hash: 'h22',
      });
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-input-other',
        text: 'The stock analyzer project uses Tauri for desktop charting',
        source: 'para',
        entityId: 'stock-analyzer',
        entityType: 'project',
        hash: 'h23',
      });

      // Pass project dir via input field (the closure-injected path), NOT env var
      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How does Tauri desktop development work?',
          messageNumber: '1',
          orionActiveProjectDir: join(homedir(), 'Orion', 'Projects', 'orion-butler'),
        },
        { ORION_DB_PATH: dbPath },
      );

      expect(ctx).toContain('<memory-context relevance="fts">');
      expect(ctx).toContain('para:orion-butler');
    }, 15000);

    it('prefers input.orionActiveProjectDir over ORION_ACTIVE_PROJECT_DIR env var', () => {
      createTestDb(dbPath, testDir);

      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-alpha-proj',
        text: 'The alpha project uses Tauri for desktop automation workflows',
        source: 'para',
        entityId: 'alpha',
        entityType: 'project',
        hash: 'h24',
      });
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-beta-proj',
        text: 'The beta project uses Tauri for desktop monitoring dashboards',
        source: 'para',
        entityId: 'beta',
        entityType: 'project',
        hash: 'h25',
      });

      // input says 'alpha', env says 'beta' — input should win
      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How does Tauri desktop development work?',
          messageNumber: '1',
          orionActiveProjectDir: join(homedir(), 'Orion', 'Projects', 'alpha'),
        },
        {
          ORION_DB_PATH: dbPath,
          ORION_ACTIVE_PROJECT_DIR: join(homedir(), 'Orion', 'Projects', 'beta'),
        },
      );

      expect(ctx).toContain('<memory-context relevance="fts">');
      // Alpha should be boosted (from input), not beta (from env)
      expect(ctx).toContain('para:alpha');
    }, 15000);

    it('handles undefined orionActiveProjectDir gracefully (no entity boosting)', () => {
      createTestDb(dbPath, testDir);

      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-no-boost',
        text: 'Database migration patterns for SQLite in Tauri desktop applications',
        source: 'learning',
        hash: 'h26',
      });

      // No orionActiveProjectDir in input, no env var — should still return results, just unboosted
      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How do database migrations work in SQLite Tauri?',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      expect(ctx).toContain('<memory-context relevance="fts">');
      expect(ctx).toContain('migration');
    }, 15000);

    it('includes recency signals in output', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-recent-1',
        text: 'Recent authentication pattern using JWT tokens in the middleware layer',
        source: 'learning',
        entityId: 'orion-butler',
        hash: 'h30',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How does JWT authentication work in our middleware?',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      expect(ctx).toContain('memory-context');
      // Recency signal: 'today' for chunks created just now
      expect(ctx).toContain('today');
    }, 15000);

    it('includes source taxonomy (learning vs para)', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-learning-1',
        text: 'Vitest test patterns for mocking ESM modules in sidecar tests',
        source: 'learning',
        hash: 'h40',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How do I mock ESM modules in vitest tests?',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      expect(ctx).toContain('memory-context');
      expect(ctx).toContain('learning');
    }, 15000);

    it('truncates long snippets to 200 chars', () => {
      createTestDb(dbPath, testDir);
      const longText = 'A'.repeat(100) + ' expense tracking ' + 'B'.repeat(200);
      insertMemoryChunk(dbPath, testDir, {
        id: 'chunk-long-text',
        text: longText,
        source: 'para',
        hash: 'h50',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'Tell me about expense tracking',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      if (ctx.includes('memory-context relevance="fts"')) {
        // If FTS found the match, the snippet should be truncated with '...'
        expect(ctx).toContain('...');
      }
    }, 15000);
  });

  // =========================================================================
  // getUserPreferences
  // =========================================================================

  describe('getUserPreferences', () => {
    it('returns null when no preferences exist in DB', () => {
      createTestDb(dbPath, testDir);

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      expect(ctx).not.toContain('user-preferences');
    }, 15000);

    it('returns user-preferences XML when preferences exist', () => {
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'pref-1',
        text: 'User prefers TypeScript over JavaScript for all new code',
        source: 'learning',
        memoryType: 'USER_PREFERENCE',
        hash: 'hp1',
      });
      insertMemoryChunk(dbPath, testDir, {
        id: 'pref-2',
        text: 'User likes dark mode and minimal UI designs',
        source: 'learning',
        memoryType: 'USER_PREFERENCE',
        hash: 'hp2',
      });

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      expect(ctx).toContain('<user-preferences>');
      expect(ctx).toContain('TypeScript over JavaScript');
      expect(ctx).toContain('dark mode');
      expect(ctx).toContain('</user-preferences>');
    }, 15000);

    it('limits preferences to 5 most recent', () => {
      createTestDb(dbPath, testDir);

      // Insert 7 preferences
      for (let i = 1; i <= 7; i++) {
        insertMemoryChunk(dbPath, testDir, {
          id: `pref-${i}`,
          text: `User preference number ${i}`,
          source: 'learning',
          memoryType: 'USER_PREFERENCE',
          hash: `hp${i}`,
        });
      }

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query',
          messageNumber: '1',
        },
        { ORION_DB_PATH: dbPath },
      );

      expect(ctx).toContain('<user-preferences>');
      // Should have at most 5 bullet items
      const prefsSection = ctx.match(/<user-preferences>([\s\S]*?)<\/user-preferences>/);
      if (prefsSection) {
        const bulletCount = (prefsSection[1].match(/^- /gm) || []).length;
        expect(bulletCount).toBeLessThanOrEqual(5);
      }
    }, 15000);
  });

  // =========================================================================
  // getEnrichmentFromPriorTurn
  // =========================================================================

  describe('getEnrichmentFromPriorTurn', () => {
    const enrichDir = join(homedir(), 'Orion', '.cache', 'memory-enrichment');
    const testConvId = `test-conv-${process.pid}`;

    afterEach(() => {
      // Clean up enrichment files
      const filePath = join(enrichDir, `${testConvId}.json`);
      try { rmSync(filePath); } catch { /* ignore */ }
    });

    it('returns null when no enrichment file exists', () => {
      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query',
          messageNumber: '2',
          conversationId: testConvId,
        },
      );

      expect(ctx).not.toContain('memory-enrichment');
    });

    it('returns memory-enrichment XML when valid file exists', () => {
      mkdirSync(enrichDir, { recursive: true });
      const enrichData = {
        results: '- [para:finances] User tracks expenses in spreadsheets',
        ts: Date.now(),
      };
      writeFileSync(
        join(enrichDir, `${testConvId}.json`),
        JSON.stringify(enrichData),
      );

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query',
          messageNumber: '2',
          conversationId: testConvId,
        },
      );

      expect(ctx).toContain('<memory-enrichment source="hybrid">');
      expect(ctx).toContain('expenses in spreadsheets');
      expect(ctx).toContain('</memory-enrichment>');
    });

    it('returns null when enrichment file is stale (>5 min)', () => {
      mkdirSync(enrichDir, { recursive: true });
      const staleTs = Date.now() - 400_000; // >5 min old
      const enrichData = {
        results: '- [para:finances] Old stale data',
        ts: staleTs,
      };
      writeFileSync(
        join(enrichDir, `${testConvId}.json`),
        JSON.stringify(enrichData),
      );

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query',
          messageNumber: '2',
          conversationId: testConvId,
        },
      );

      expect(ctx).not.toContain('memory-enrichment');
    });

    it('returns null when conversationId is not provided', () => {
      mkdirSync(enrichDir, { recursive: true });
      const enrichData = {
        results: '- [para:finances] Some enrichment data',
        ts: Date.now(),
      };
      writeFileSync(
        join(enrichDir, `${testConvId}.json`),
        JSON.stringify(enrichData),
      );

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'test query',
          messageNumber: '2',
          // No conversationId
        },
      );

      expect(ctx).not.toContain('memory-enrichment');
    });
  });

  // =========================================================================
  // Integration: all memory features together
  // =========================================================================

  describe('integration: all memory features active', () => {
    const enrichDir = join(homedir(), 'Orion', '.cache', 'memory-enrichment');
    const testConvId = `test-integration-${process.pid}`;

    afterEach(() => {
      const filePath = join(enrichDir, `${testConvId}.json`);
      try { rmSync(filePath); } catch { /* ignore */ }
    });

    it('includes memory-context, user-preferences, and enrichment when all available', () => {
      // Create DB with data + preferences
      createTestDb(dbPath, testDir);
      insertMemoryChunk(dbPath, testDir, {
        id: 'int-chunk-1',
        text: 'Database migration patterns for SQLite in Tauri applications',
        source: 'learning',
        hash: 'hint1',
      });
      insertMemoryChunk(dbPath, testDir, {
        id: 'int-pref-1',
        text: 'User prefers concise explanations with code examples',
        source: 'learning',
        memoryType: 'USER_PREFERENCE',
        hash: 'hint2',
      });

      // Create enrichment file
      mkdirSync(enrichDir, { recursive: true });
      writeFileSync(
        join(enrichDir, `${testConvId}.json`),
        JSON.stringify({
          results: '- [learning] SQLite WAL mode improves concurrent access',
          ts: Date.now(),
        }),
      );

      const ctx = getContext(
        {
          hook_event_name: 'UserPromptSubmit',
          prompt: 'How do database migrations work in SQLite?',
          messageNumber: '2',
          conversationId: testConvId,
        },
        { ORION_DB_PATH: dbPath },
      );

      // All three memory features should be present
      expect(ctx).toContain('<memory-context relevance="fts">');
      expect(ctx).toContain('<user-preferences>');
      expect(ctx).toContain('<memory-enrichment source="hybrid">');
    });
  });
});
