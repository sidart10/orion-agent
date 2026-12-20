/**
 * Tests for cli/lib/para-inbox.mjs
 *
 * Validates PARA inbox and link operations:
 * - addToInbox (happy path, with all options, no vault error)
 * - processInboxItem (happy path, with target entity, not found)
 * - linkEntities (resource<->project, resource<->area, unsupported, entity not found)
 *
 * Uses an in-memory SQLite database (node:sqlite DatabaseSync).
 * Uses real temp directories for filesystem operations (ESM mocking is unreliable
 * for .mjs modules).
 */
import { describe, it, expect, beforeEach, beforeAll, afterEach, vi } from 'vitest';
import { createRequire } from 'module';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

// Mock para-entity.mjs since it may not exist yet (Phase 1 dependency)
// This IS a .mjs → .mjs mock but it's our own code mocked at the vitest level,
// and the importing module re-imports it through vitest's transform pipeline.
vi.mock('../../../../src-tauri/sidecar/cli/lib/para-entity.mjs', () => ({
  findEntityBySlugCli: vi.fn(),
}));

// Dynamic import of .mjs module (after mocks registered)
let mod: any;
let mockFindEntity: any;

beforeAll(async () => {
  mod = await import('../../../../src-tauri/sidecar/cli/lib/para-inbox.mjs');
  const entityMod = await import('../../../../src-tauri/sidecar/cli/lib/para-entity.mjs');
  mockFindEntity = vi.mocked(entityMod.findEntityBySlugCli);
});

// ---------------------------------------------------------------------------
// Schema setup
// ---------------------------------------------------------------------------

const CREATE_INBOX_TABLE = `
  CREATE TABLE IF NOT EXISTS para_inbox_items (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    source TEXT,
    priority_score INTEGER,
    processed INTEGER DEFAULT 0,
    path TEXT,
    metadata TEXT,
    created_at TEXT,
    updated_at TEXT
  )
`;

const CREATE_PROJECTS_TABLE = `
  CREATE TABLE IF NOT EXISTS para_projects (
    id TEXT PRIMARY KEY,
    name TEXT,
    slug TEXT,
    status TEXT DEFAULT 'active',
    created_at TEXT,
    updated_at TEXT,
    kind TEXT
  )
`;

const CREATE_AREAS_TABLE = `
  CREATE TABLE IF NOT EXISTS para_areas (
    id TEXT PRIMARY KEY,
    name TEXT,
    slug TEXT,
    status TEXT DEFAULT 'active',
    created_at TEXT,
    updated_at TEXT
  )
`;

const CREATE_RESOURCES_TABLE = `
  CREATE TABLE IF NOT EXISTS para_resources (
    id TEXT PRIMARY KEY,
    name TEXT,
    slug TEXT,
    status TEXT DEFAULT 'active',
    created_at TEXT,
    updated_at TEXT
  )
`;

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function createDb(): any {
  const db = new DatabaseSync(':memory:');
  db.exec(CREATE_INBOX_TABLE);
  db.exec(CREATE_PROJECTS_TABLE);
  db.exec(CREATE_AREAS_TABLE);
  db.exec(CREATE_RESOURCES_TABLE);
  return db;
}

/** Create a unique temp directory for each test */
function makeTempVault(): string {
  const dir = join(
    tmpdir(),
    `orion-inbox-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  mkdirSync(dir, { recursive: true });
  return dir;
}

function seedInboxItem(db: any, overrides: Record<string, any> = {}): string {
  const defaults = {
    id: 'inbox_test123456',
    type: 'task',
    source: 'conversation',
    priority_score: null,
    processed: 0,
    path: '/nonexistent/Inbox/2026-03-22T10-00-00-task-review-pr.md',
    metadata: JSON.stringify({ title: 'Review PR' }),
    created_at: '2026-03-22T10:00:00.000Z',
    updated_at: '2026-03-22T10:00:00.000Z',
  };
  const merged = { ...defaults, ...overrides };
  db.prepare(
    `INSERT INTO para_inbox_items (id, type, source, priority_score, processed, path, metadata, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    merged.id, merged.type, merged.source, merged.priority_score,
    merged.processed, merged.path, merged.metadata, merged.created_at, merged.updated_at,
  );
  return merged.id;
}

function seedProject(db: any, id: string, name: string): void {
  db.prepare(
    `INSERT INTO para_projects (id, name, slug, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', datetime('now'), datetime('now'))`
  ).run(id, name, name.toLowerCase().replace(/\s+/g, '-'));
}

function seedArea(db: any, id: string, name: string): void {
  db.prepare(
    `INSERT INTO para_areas (id, name, slug, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', datetime('now'), datetime('now'))`
  ).run(id, name, name.toLowerCase().replace(/\s+/g, '-'));
}

function seedResource(db: any, id: string, name: string): void {
  db.prepare(
    `INSERT INTO para_resources (id, name, slug, status, created_at, updated_at)
     VALUES (?, ?, ?, 'active', datetime('now'), datetime('now'))`
  ).run(id, name, name.toLowerCase().replace(/\s+/g, '-'));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('para-inbox.mjs', () => {
  let db: any;
  let vaultRoot: string;

  beforeEach(() => {
    db = createDb();
    vaultRoot = makeTempVault();
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (existsSync(vaultRoot)) {
      rmSync(vaultRoot, { recursive: true, force: true });
    }
  });

  // ========================================================================
  // addToInbox
  // ========================================================================

  describe('addToInbox', () => {
    it('creates an inbox item with type and content (happy path)', () => {
      const result = mod.addToInbox(db, {
        vaultRoot,
        type: 'task',
        content: 'Review the PR for feature X',
      });

      // Verify return shape
      expect(result.id).toMatch(/^inbox_/);
      expect(result.filename).toMatch(/task/);
      expect(result.filename).toMatch(/\.md$/);
      expect(result.path).toContain(join(vaultRoot, 'Inbox'));
      expect(result.type).toBe('task');

      // Verify DB record
      const row = db.prepare('SELECT * FROM para_inbox_items WHERE id = ?').get(result.id);
      expect(row).toBeTruthy();
      expect(row.type).toBe('task');
      expect(row.source).toBe('conversation');
      expect(row.processed).toBe(0);
      expect(row.path).toContain(join(vaultRoot, 'Inbox'));

      // Verify file was actually written
      expect(existsSync(result.path)).toBe(true);
      const fileContent = readFileSync(result.path, 'utf-8');
      expect(fileContent).toContain('Review the PR for feature X');
    });

    it('uses title, source, and priorityScore when provided', () => {
      const result = mod.addToInbox(db, {
        vaultRoot,
        type: 'idea',
        content: 'Build a widget system for dashboards',
        title: 'Widget Dashboard',
        source: 'brainstorm',
        priorityScore: 8,
      });

      expect(result.id).toMatch(/^inbox_/);
      expect(result.filename).toContain('widget-dashboard');

      // Verify DB record
      const row = db.prepare('SELECT * FROM para_inbox_items WHERE id = ?').get(result.id);
      expect(row.source).toBe('brainstorm');
      expect(row.priority_score).toBe(8);

      // Verify metadata includes title
      const metadata = JSON.parse(row.metadata);
      expect(metadata.title).toBe('Widget Dashboard');

      // Verify frontmatter includes source and priority_score
      const fileContent = readFileSync(result.path, 'utf-8');
      expect(fileContent).toContain('source: brainstorm');
      expect(fileContent).toContain('priority_score: 8');
    });

    it('throws when no vault is active (vaultRoot is falsy)', () => {
      expect(() => {
        mod.addToInbox(db, {
          vaultRoot: null,
          type: 'task',
          content: 'Some content',
        });
      }).toThrow('Cannot add to inbox: no active vault');
    });

    it('generates YAML frontmatter with id, type, and created_at', () => {
      const result = mod.addToInbox(db, {
        vaultRoot,
        type: 'note',
        content: 'Remember this important thing',
      });

      const fileContent = readFileSync(result.path, 'utf-8');

      // Should have YAML frontmatter delimiters
      expect(fileContent).toMatch(/^---\n/);
      expect(fileContent).toContain('\n---\n');
      // Should contain the id
      expect(fileContent).toContain(result.id);
      // Should contain the type
      expect(fileContent).toContain('type: note');
      // Should contain created_at
      expect(fileContent).toContain('created_at:');
      // Should contain the content after frontmatter
      expect(fileContent).toContain('Remember this important thing');
    });

    it('derives title from first line of content when not provided', () => {
      const result = mod.addToInbox(db, {
        vaultRoot,
        type: 'capture',
        content: 'Short title here\nMore details below',
      });

      expect(result.filename).toContain('short-title-here');
    });
  });

  // ========================================================================
  // processInboxItem
  // ========================================================================

  describe('processInboxItem', () => {
    it('marks an item as processed (happy path)', () => {
      // Create a real inbox file for this test
      const inboxDir = join(vaultRoot, 'Inbox');
      mkdirSync(inboxDir, { recursive: true });
      const itemPath = join(inboxDir, 'test-item.md');
      writeFileSync(itemPath, '# Test', 'utf-8');

      const itemId = seedInboxItem(db, { path: itemPath });

      const result = mod.processInboxItem(db, {
        vaultRoot,
        itemId,
      });

      expect(result.ok).toBe(true);
      expect(result.id).toBe(itemId);
      expect(result.processed).toBe(true);

      // Verify DB updated
      const row = db.prepare('SELECT processed FROM para_inbox_items WHERE id = ?').get(itemId);
      expect(row.processed).toBe(1);
    });

    it('files item to target entity when targetEntitySlug is provided', () => {
      // Create a real inbox file
      const inboxDir = join(vaultRoot, 'Inbox');
      mkdirSync(inboxDir, { recursive: true });
      const itemPath = join(inboxDir, 'test-item.md');
      writeFileSync(itemPath, '# Test Item Content', 'utf-8');

      const itemId = seedInboxItem(db, { path: itemPath });

      // Setup mock entity dir inside the vault
      const entityDir = join(vaultRoot, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      mockFindEntity.mockReturnValue({
        entityDir,
        entityType: 'project',
        slug: 'my-project',
      });

      const result = mod.processInboxItem(db, {
        vaultRoot,
        itemId,
        targetEntitySlug: 'my-project',
      });

      expect(result.ok).toBe(true);
      expect(result.filedTo).toBe('my-project');

      // File should have been moved
      expect(existsSync(itemPath)).toBe(false); // Original gone
      const movedPath = join(entityDir, 'inbox', 'test-item.md');
      expect(existsSync(movedPath)).toBe(true); // Moved to entity
      expect(readFileSync(movedPath, 'utf-8')).toBe('# Test Item Content');
    });

    it('throws when item is not found', () => {
      expect(() => {
        mod.processInboxItem(db, {
          vaultRoot,
          itemId: 'inbox_doesnotexist',
        });
      }).toThrow('No inbox item found');
    });
  });

  // ========================================================================
  // linkEntities
  // ========================================================================

  describe('linkEntities', () => {
    it('links a resource to a project (happy path)', () => {
      seedProject(db, 'proj_abc123def4', 'My Project');
      seedResource(db, 'res_xyz789ghij', 'My Resource');

      const result = mod.linkEntities(db, {
        fromId: 'res_xyz789ghij',
        toId: 'proj_abc123def4',
      });

      expect(result.fromId).toBe('res_xyz789ghij');
      expect(result.toId).toBe('proj_abc123def4');
      expect(result.relationship).toBe('related');
      expect(result.linkType).toBe('resource_project');

      // Verify junction table row
      const link = db.prepare(
        'SELECT * FROM para_resource_projects WHERE resource_id = ? AND project_id = ?'
      ).get('res_xyz789ghij', 'proj_abc123def4');
      expect(link).toBeTruthy();
      expect(link.relationship).toBe('related');
    });

    it('links a resource to an area (happy path)', () => {
      seedArea(db, 'area_abc123def4', 'My Area');
      seedResource(db, 'res_xyz789ghij', 'My Resource');

      const result = mod.linkEntities(db, {
        fromId: 'area_abc123def4',
        toId: 'res_xyz789ghij',
        relationship: 'supports',
      });

      expect(result.fromId).toBe('area_abc123def4');
      expect(result.toId).toBe('res_xyz789ghij');
      expect(result.relationship).toBe('supports');
      expect(result.linkType).toBe('resource_area');

      // Verify junction table row
      const link = db.prepare(
        'SELECT * FROM para_resource_areas WHERE resource_id = ? AND area_id = ?'
      ).get('res_xyz789ghij', 'area_abc123def4');
      expect(link).toBeTruthy();
      expect(link.relationship).toBe('supports');
    });

    it('throws for unsupported link type (project <-> area)', () => {
      seedProject(db, 'proj_abc123def4', 'My Project');
      seedArea(db, 'area_abc123def4', 'My Area');

      expect(() => {
        mod.linkEntities(db, {
          fromId: 'proj_abc123def4',
          toId: 'area_abc123def4',
        });
      }).toThrow('Unsupported link');
    });

    it('throws when entity is not found in DB', () => {
      // Only seed the resource, not the project
      seedResource(db, 'res_xyz789ghij', 'My Resource');

      expect(() => {
        mod.linkEntities(db, {
          fromId: 'res_xyz789ghij',
          toId: 'proj_doesnotexist',
        });
      }).toThrow(/not found|does not exist/i);
    });

    it('throws for unrecognized ID prefix', () => {
      expect(() => {
        mod.linkEntities(db, {
          fromId: 'unknown_abc',
          toId: 'res_xyz789ghij',
        });
      }).toThrow('Cannot determine entity type');
    });

    it('uses custom relationship when provided', () => {
      seedProject(db, 'proj_abc123def4', 'My Project');
      seedResource(db, 'res_xyz789ghij', 'My Resource');

      const result = mod.linkEntities(db, {
        fromId: 'proj_abc123def4',
        toId: 'res_xyz789ghij',
        relationship: 'reference',
      });

      expect(result.relationship).toBe('reference');

      const link = db.prepare(
        'SELECT relationship FROM para_resource_projects WHERE resource_id = ? AND project_id = ?'
      ).get('res_xyz789ghij', 'proj_abc123def4');
      expect(link.relationship).toBe('reference');
    });
  });
});
