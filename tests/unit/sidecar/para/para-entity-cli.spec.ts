/**
 * Tests for cli/lib/para-entity.mjs
 *
 * Validates PARA entity CLI operations:
 * - findEntityBySlugCli
 * - createEntity
 * - updateEntity
 * - archiveEntity
 *
 * Uses a real temp directory for filesystem operations and an in-memory
 * SQLite database (node:sqlite DatabaseSync) for DB verification.
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'module';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { parse as parseYaml } from 'yaml';

/**
 * Read an entity manifest's frontmatter as data, both-format:
 * OKF `index.md` (`---\n<frontmatter>---\n<body>`) → parse the fence;
 * legacy `_meta.yaml` (no fence) → parse whole-file.
 */
function readManifestData(filePath: string): any {
  const raw = readFileSync(filePath, 'utf-8');
  const fm = raw.match(/^---\n([\s\S]*?)\n---/);
  return parseYaml(fm ? fm[1] : raw);
}

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

// Dynamic import of .mjs module
let mod: any;

beforeAll(async () => {
  mod = await import('../../../../src-tauri/sidecar/cli/lib/para-entity.mjs');
});

// ---------------------------------------------------------------------------
// Schema setup (matches Rust CREATE TABLE statements)
// ---------------------------------------------------------------------------

const CREATE_PARA_PROJECTS = `
  CREATE TABLE IF NOT EXISTS para_projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    path TEXT,
    description TEXT,
    metadata TEXT,
    created_at TEXT,
    updated_at TEXT,
    kind TEXT,
    priority TEXT,
    deadline TEXT,
    area_id TEXT,
    owner TEXT,
    goal TEXT,
    start_date TEXT,
    estimated_completion TEXT,
    progress INTEGER,
    tags TEXT,
    heartbeat_cadence TEXT
  )
`;

const CREATE_PARA_AREAS = `
  CREATE TABLE IF NOT EXISTS para_areas (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    path TEXT,
    description TEXT,
    metadata TEXT,
    created_at TEXT,
    updated_at TEXT,
    review_cadence TEXT,
    heartbeat_cadence TEXT,
    tags TEXT,
    responsibility TEXT,
    goals TEXT
  )
`;

const CREATE_PARA_RESOURCES = `
  CREATE TABLE IF NOT EXISTS para_resources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT DEFAULT 'active',
    path TEXT,
    description TEXT,
    metadata TEXT,
    created_at TEXT,
    updated_at TEXT,
    category TEXT,
    tags TEXT,
    type TEXT,
    source_url TEXT
  )
`;

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

// entity_changes — matches src-tauri/src/memory/schema.rs. archiveEntity writes
// a best-effort audit row here (source='cli_archive').
const CREATE_ENTITY_CHANGES = `
  CREATE TABLE IF NOT EXISTS entity_changes (
    id TEXT PRIMARY KEY,
    entity_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    field_name TEXT,
    old_value TEXT,
    new_value TEXT,
    change_type TEXT NOT NULL,
    detected_at TEXT NOT NULL DEFAULT (datetime('now')),
    source TEXT NOT NULL DEFAULT 'system',
    conversation_id TEXT
  )
`;

// para_tasks (minimal) — the archive open-tasks seam gates on + cascades to it.
const CREATE_PARA_TASKS = `
  CREATE TABLE IF NOT EXISTS para_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    status TEXT NOT NULL,
    project_id TEXT,
    is_archived INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  )
`;

function createDb(): any {
  const db = new DatabaseSync(':memory:');
  db.exec(CREATE_PARA_PROJECTS);
  db.exec(CREATE_PARA_AREAS);
  db.exec(CREATE_PARA_RESOURCES);
  db.exec(CREATE_PARA_TASKS);
  db.exec(CREATE_ENTITY_CHANGES);
  return db;
}

// A DB WITHOUT the entity_changes table — proves the audit write is best-effort
// (an absent table must NOT break the archive).
function createDbWithoutAudit(): any {
  const db = new DatabaseSync(':memory:');
  db.exec(CREATE_PARA_PROJECTS);
  db.exec(CREATE_PARA_AREAS);
  db.exec(CREATE_PARA_RESOURCES);
  db.exec(CREATE_PARA_TASKS);
  return db;
}

function insertTask(db: any, id: string, status: string, projectId: string, isArchived = 0) {
  db.prepare(
    `INSERT INTO para_tasks (id, title, status, project_id, is_archived, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, id, status, projectId, isArchived, new Date().toISOString());
}

function createTestDir(): string {
  const dir = join(
    tmpdir(),
    `orion-entity-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
  for (const sub of ['Projects', 'Areas', 'Resources', 'Archive', 'Inbox']) {
    mkdirSync(join(dir, sub), { recursive: true });
  }
  return dir;
}

function cleanTestDir(dir: string) {
  if (existsSync(dir)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('para-entity CLI operations', () => {
  let testDir: string;
  let db: any;

  beforeEach(() => {
    testDir = createTestDir();
    db = createDb();
  });

  afterEach(() => {
    db.close();
    cleanTestDir(testDir);
  });

  // ── findEntityBySlugCli ────────────────────────────────────────────────

  describe('findEntityBySlugCli', () => {
    it('finds entity in Projects/', () => {
      const slug = 'my-project';
      const projDir = join(testDir, 'Projects', slug);
      mkdirSync(projDir, { recursive: true });
      writeFileSync(join(projDir, '_meta.yaml'), 'id: proj_abc123\nname: My Project\n');

      const result = mod.findEntityBySlugCli(slug, testDir);
      expect(result.entityDir).toBe(projDir);
      expect(result.type).toBe('project');
      expect(result.category).toBe('Projects');
      expect(result.currentMeta.id).toBe('proj_abc123');
    });

    it('finds entity in Areas/', () => {
      const slug = 'health';
      const areaDir = join(testDir, 'Areas', slug);
      mkdirSync(areaDir, { recursive: true });
      writeFileSync(join(areaDir, '_meta.yaml'), 'id: area_xyz789\nname: Health\n');

      const result = mod.findEntityBySlugCli(slug, testDir);
      expect(result.entityDir).toBe(areaDir);
      expect(result.type).toBe('area');
      expect(result.category).toBe('Areas');
    });

    it('finds entity in Resources/', () => {
      const slug = 'design-ref';
      const resDir = join(testDir, 'Resources', slug);
      mkdirSync(resDir, { recursive: true });
      writeFileSync(join(resDir, '_meta.yaml'), 'id: res_aaa111\nname: Design Ref\n');

      const result = mod.findEntityBySlugCli(slug, testDir);
      expect(result.entityDir).toBe(resDir);
      expect(result.type).toBe('resource');
      expect(result.category).toBe('Resources');
    });

    it('finds entity in Archive/', () => {
      const slug = 'old-stuff';
      const archDir = join(testDir, 'Archive', slug);
      mkdirSync(archDir, { recursive: true });
      writeFileSync(join(archDir, '_meta.yaml'), 'id: proj_old\nname: Old Stuff\n');

      const result = mod.findEntityBySlugCli(slug, testDir);
      expect(result.entityDir).toBe(archDir);
      expect(result.type).toBe('archive');
      expect(result.category).toBe('Archive');
    });

    it('throws when entity not found', () => {
      expect(() => mod.findEntityBySlugCli('nonexistent', testDir)).toThrow(
        'Entity not found: nonexistent',
      );
    });

    it('throws when no vaultRoot provided', () => {
      expect(() => mod.findEntityBySlugCli('test', null)).toThrow('vaultRoot is required');
    });

    it('handles entity directory without _meta.yaml', () => {
      const slug = 'empty-project';
      mkdirSync(join(testDir, 'Projects', slug), { recursive: true });

      const result = mod.findEntityBySlugCli(slug, testDir);
      expect(result.entityDir).toBe(join(testDir, 'Projects', slug));
      expect(result.type).toBe('project');
      expect(result.currentMeta).toEqual({});
    });
  });

  // ── createEntity ──────────────────────────────────────────────────────

  describe('createEntity', () => {
    it('creates a project with OKF index.md and CLAUDE.md', () => {
      const result = mod.createEntity(db, {
        type: 'project',
        name: 'My New Project',
        vaultRoot: testDir,
      });

      expect(result.slug).toBe('my-new-project');
      expect(result.name).toBe('My New Project');
      expect(result.id).toMatch(/^proj_/);
      expect(result.path).toBe(join(testDir, 'Projects', 'my-new-project'));

      // Verify filesystem: OKF single manifest is index.md — never legacy _meta.yaml.
      expect(existsSync(join(result.path, 'index.md'))).toBe(true);
      expect(existsSync(join(result.path, '_meta.yaml'))).toBe(false);
      expect(existsSync(join(result.path, 'CLAUDE.md'))).toBe(true);

      // Verify index.md frontmatter content
      const meta = readManifestData(join(result.path, 'index.md'));
      expect(meta.name).toBe('My New Project');
      expect(meta.id).toMatch(/^proj_/);
      expect(meta.status).toBe('active');
      expect(meta.type).toBe('project');

      // Verify DB row
      const row = db.prepare('SELECT * FROM para_projects WHERE id = ?').get(result.id);
      expect(row).toBeTruthy();
      expect(row.name).toBe('My New Project');
      expect(row.status).toBe('active');
      expect(row.path).toBe(result.path);
    });

    it('creates an area with correct DB table', () => {
      const result = mod.createEntity(db, {
        type: 'area',
        name: 'Health & Fitness',
        vaultRoot: testDir,
      });

      expect(result.slug).toBe('health-fitness');
      expect(result.id).toMatch(/^area_/);
      expect(result.path).toBe(join(testDir, 'Areas', 'health-fitness'));

      // Verify DB row in areas table
      const row = db.prepare('SELECT * FROM para_areas WHERE id = ?').get(result.id);
      expect(row).toBeTruthy();
      expect(row.name).toBe('Health & Fitness');
    });

    it('creates a resource with correct DB table', () => {
      const result = mod.createEntity(db, {
        type: 'resource',
        name: 'Design References',
        vaultRoot: testDir,
      });

      expect(result.slug).toBe('design-references');
      expect(result.id).toMatch(/^res_/);
      expect(result.path).toBe(join(testDir, 'Resources', 'design-references'));

      // Verify DB row in resources table
      const row = db.prepare('SELECT * FROM para_resources WHERE id = ?').get(result.id);
      expect(row).toBeTruthy();
      expect(row.name).toBe('Design References');
    });

    it('creates a project with metadata fields', () => {
      const result = mod.createEntity(db, {
        type: 'project',
        name: 'Complex Project',
        metadata: {
          priority: 'high',
          goal: 'Ship v2.0',
          description: 'A complex project',
          tags: 'frontend,backend',
        },
        vaultRoot: testDir,
      });

      // Verify DB row has metadata fields
      const row = db.prepare('SELECT * FROM para_projects WHERE id = ?').get(result.id);
      expect(row.priority).toBe('high');
      expect(row.goal).toBe('Ship v2.0');
      expect(row.description).toBe('A complex project');
      expect(row.tags).toBe('frontend,backend');
    });

    it('creates a project with template "full" including .claude/rules/', () => {
      const result = mod.createEntity(db, {
        type: 'project',
        name: 'Full Template Project',
        template: 'full',
        vaultRoot: testDir,
      });

      // Verify seed rules exist
      const rulesDir = join(result.path, '.claude', 'rules');
      expect(existsSync(join(rulesDir, 'conventions.md'))).toBe(true);
      expect(existsSync(join(rulesDir, 'architecture.md'))).toBe(true);
      expect(existsSync(join(rulesDir, 'debug-notes.md'))).toBe(true);
      expect(existsSync(join(rulesDir, 'test-conventions.md'))).toBe(true);
    });

    it('does not create .claude/rules/ for non-project types with template', () => {
      const result = mod.createEntity(db, {
        type: 'area',
        name: 'Test Area',
        template: 'full',
        vaultRoot: testDir,
      });

      expect(existsSync(join(result.path, '.claude'))).toBe(false);
    });

    it('throws on duplicate entity', () => {
      mod.createEntity(db, { type: 'project', name: 'Duplicate', vaultRoot: testDir });

      expect(() =>
        mod.createEntity(db, { type: 'project', name: 'Duplicate', vaultRoot: testDir }),
      ).toThrow('Entity already exists: duplicate');
    });

    it('throws when no vault is available', () => {
      expect(() =>
        mod.createEntity(db, { type: 'project', name: 'No Vault', vaultRoot: null }),
      ).toThrow('Cannot create entity: no active vault');
    });

    it('throws on invalid entity type', () => {
      expect(() =>
        mod.createEntity(db, { type: 'invalid', name: 'Bad', vaultRoot: testDir }),
      ).toThrow('Invalid entity type: invalid');
    });

    it('stores area-specific metadata in DB', () => {
      const result = mod.createEntity(db, {
        type: 'area',
        name: 'Work',
        metadata: {
          responsibility: 'Career development',
          reviewCadence: 'weekly',
        },
        vaultRoot: testDir,
      });

      const row = db.prepare('SELECT * FROM para_areas WHERE id = ?').get(result.id);
      expect(row.responsibility).toBe('Career development');
      expect(row.review_cadence).toBe('weekly');
    });

    it('stores resource-specific metadata in DB', () => {
      const result = mod.createEntity(db, {
        type: 'resource',
        name: 'API Docs',
        metadata: {
          category: 'documentation',
          sourceUrl: 'https://docs.example.com',
          resourceType: 'reference',
        },
        vaultRoot: testDir,
      });

      const row = db.prepare('SELECT * FROM para_resources WHERE id = ?').get(result.id);
      expect(row.category).toBe('documentation');
      expect(row.source_url).toBe('https://docs.example.com');
      expect(row.type).toBe('reference');
    });
  });

  // ── updateEntity ──────────────────────────────────────────────────────

  describe('updateEntity', () => {
    it('updates the index.md manifest and DB for a project', () => {
      // Create entity first
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'Update Test',
        vaultRoot: testDir,
      });

      const result = mod.updateEntity(
        db,
        'update-test',
        { name: 'Updated Name', priority: 'high' },
        testDir,
      );

      expect(result.slug).toBe('update-test');
      expect(result.name).toBe('Updated Name');

      // Verify the manifest was updated in place (still index.md — no dual manifest).
      expect(existsSync(join(created.path, '_meta.yaml'))).toBe(false);
      const meta = readManifestData(join(created.path, 'index.md'));
      expect(meta.name).toBe('Updated Name');
      expect(meta.updated_at).toBeTruthy();

      // Verify DB was updated
      const row = db.prepare('SELECT * FROM para_projects WHERE id = ?').get(created.id);
      expect(row.name).toBe('Updated Name');
      expect(row.priority).toBe('high');
    });

    it('throws when entity not found', () => {
      expect(() => mod.updateEntity(db, 'nonexistent', { name: 'Nope' }, testDir)).toThrow(
        'Entity not found: nonexistent',
      );
    });

    it('updates multiple fields at once', () => {
      mod.createEntity(db, {
        type: 'project',
        name: 'Multi Update',
        vaultRoot: testDir,
      });

      const result = mod.updateEntity(
        db,
        'multi-update',
        {
          description: 'New description',
          status: 'paused',
          goal: 'Updated goal',
        },
        testDir,
      );

      expect(result.description).toBe('New description');
      expect(result.status).toBe('paused');
    });
  });

  // ── archiveEntity ─────────────────────────────────────────────────────

  describe('archiveEntity', () => {
    it('moves entity to Archive/ and updates DB', () => {
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'Archive Me',
        vaultRoot: testDir,
      });

      const result = mod.archiveEntity(db, 'archive-me', testDir);

      // RC3 single-writer contract: canonical nested dest Archive/<Category>/<YYYY-MM>/<slug>.
      const ym = new Date().toISOString().slice(0, 7);
      const archiveDest = join(testDir, 'Archive', 'Projects', ym, 'archive-me');

      expect(result.slug).toBe('archive-me');
      expect(result.archivedFrom).toBe('Projects');
      expect(result.newPath).toBe(archiveDest);

      // Verify original dir is gone
      expect(existsSync(join(testDir, 'Projects', 'archive-me'))).toBe(false);

      // Verify archive dir exists at the nested canonical path
      expect(existsSync(archiveDest)).toBe(true);

      // Verify the archived manifest (index.md) has archived status
      const meta = readManifestData(join(archiveDest, 'index.md'));
      expect(meta.status).toBe('archived');
      expect(meta.archived_at).toBeTruthy();
      expect(meta.archived_from).toBe('Projects');

      // Verify DB was updated
      const row = db.prepare('SELECT * FROM para_projects WHERE id = ?').get(created.id);
      expect(row.status).toBe('archived');
      expect(row.path).toBe(archiveDest);
    });

    // ── open-tasks seam (the archive → tasks decision gate) ──────────────

    it('refuses to archive a project with open tasks when no decision is given', () => {
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'Busy Project',
        vaultRoot: testDir,
      });
      insertTask(db, 'task_open', 'todo', created.id);
      insertTask(db, 'task_legacy', 'executing', created.id); // legacy → in_progress

      expect(() => mod.archiveEntity(db, 'busy-project', testDir)).toThrow(/2 open task\(s\)/);

      // NOTHING was written: dir stays, manifest stays active, DB row stays.
      const projectDir = join(testDir, 'Projects', 'busy-project');
      expect(existsSync(projectDir)).toBe(true);
      expect(readManifestData(join(projectDir, 'index.md')).status).not.toBe('archived');
      const row = db.prepare('SELECT status FROM para_projects WHERE id = ?').get(created.id);
      expect(row.status).not.toBe('archived');
      const task = db.prepare('SELECT is_archived FROM para_tasks WHERE id = ?').get('task_open');
      expect(task.is_archived).toBe(0);
    });

    it("openTaskAction 'archive' cascades is_archived=1 onto every attached task", () => {
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'Freeze Me',
        vaultRoot: testDir,
      });
      insertTask(db, 'task_open', 'in_progress', created.id);
      insertTask(db, 'task_done', 'done', created.id);
      insertTask(db, 'task_elsewhere', 'todo', 'proj_other');

      const result = mod.archiveEntity(db, 'freeze-me', testDir, {
        openTaskAction: 'archive',
      });
      expect(result.slug).toBe('freeze-me');

      const openRow = db
        .prepare('SELECT is_archived, project_id FROM para_tasks WHERE id = ?')
        .get('task_open');
      const doneRow = db
        .prepare('SELECT is_archived FROM para_tasks WHERE id = ?')
        .get('task_done');
      const otherRow = db
        .prepare('SELECT is_archived FROM para_tasks WHERE id = ?')
        .get('task_elsewhere');
      expect(openRow.is_archived).toBe(1);
      expect(openRow.project_id).toBe(created.id);
      expect(doneRow.is_archived).toBe(1);
      expect(otherRow.is_archived).toBe(0);
    });

    it('archives silently when only done tasks are attached (they cascade)', () => {
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'All Done',
        vaultRoot: testDir,
      });
      insertTask(db, 'task_done', 'done', created.id);
      insertTask(db, 'task_completed_legacy', 'completed', created.id); // legacy → done

      // No options — the gate passes because nothing is open.
      const result = mod.archiveEntity(db, 'all-done', testDir);
      expect(result.slug).toBe('all-done');
      const rows = db
        .prepare('SELECT is_archived FROM para_tasks WHERE project_id = ?')
        .all(created.id);
      expect(rows.every((r: any) => r.is_archived === 1)).toBe(true);
    });

    it("openTaskAction 'move' re-parents open tasks to the successor and cascades the rest", () => {
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'Handing Off',
        vaultRoot: testDir,
      });
      const successor = mod.createEntity(db, {
        type: 'project',
        name: 'Successor',
        vaultRoot: testDir,
      });
      insertTask(db, 'task_open', 'todo', created.id);
      insertTask(db, 'task_done', 'done', created.id);

      mod.archiveEntity(db, 'handing-off', testDir, {
        openTaskAction: 'move',
        moveToProjectId: successor.id,
      });

      const moved = db
        .prepare('SELECT project_id, is_archived FROM para_tasks WHERE id = ?')
        .get('task_open');
      const kept = db
        .prepare('SELECT project_id, is_archived FROM para_tasks WHERE id = ?')
        .get('task_done');
      // Open work continues LIVE under the successor…
      expect(moved.project_id).toBe(successor.id);
      expect(moved.is_archived).toBe(0);
      // …done tasks stay as the archived project's record.
      expect(kept.project_id).toBe(created.id);
      expect(kept.is_archived).toBe(1);
    });

    it("openTaskAction 'move' validates the successor (missing / archived)", () => {
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'Bad Target',
        vaultRoot: testDir,
      });
      insertTask(db, 'task_open', 'todo', created.id);

      expect(() =>
        mod.archiveEntity(db, 'bad-target', testDir, { openTaskAction: 'move' }),
      ).toThrow(/requires a target project id/);
      expect(() =>
        mod.archiveEntity(db, 'bad-target', testDir, {
          openTaskAction: 'move',
          moveToProjectId: 'proj_missing',
        }),
      ).toThrow(/does not match any project/);

      db.prepare(
        `INSERT INTO para_projects (id, name, status) VALUES ('proj_dead', 'Dead', 'archived')`,
      ).run();
      expect(() =>
        mod.archiveEntity(db, 'bad-target', testDir, {
          openTaskAction: 'move',
          moveToProjectId: 'proj_dead',
        }),
      ).toThrow(/is itself archived/);
    });

    it('rejects an unknown openTaskAction verb', () => {
      mod.createEntity(db, { type: 'project', name: 'Verb Check', vaultRoot: testDir });
      expect(() =>
        mod.archiveEntity(db, 'verb-check', testDir, { openTaskAction: 'delete' }),
      ).toThrow(/invalid openTaskAction/);
    });

    it('throws when the canonical archive target already exists (no silent suffix)', () => {
      mod.createEntity(db, { type: 'project', name: 'Conflict', vaultRoot: testDir });
      // Pre-create the canonical nested dest so the overwrite-guard trips
      // (matches the Rust writer — no silent timestamp suffix into the bucket).
      const ym = new Date().toISOString().slice(0, 7);
      mkdirSync(join(testDir, 'Archive', 'Projects', ym, 'conflict'), { recursive: true });

      expect(() => mod.archiveEntity(db, 'conflict', testDir)).toThrow('already archived');
    });

    it('throws when entity not found', () => {
      expect(() => mod.archiveEntity(db, 'ghost', testDir)).toThrow('Entity not found: ghost');
    });

    it('archives an area entity', () => {
      mod.createEntity(db, { type: 'area', name: 'Old Area', vaultRoot: testDir });

      const result = mod.archiveEntity(db, 'old-area', testDir);
      expect(result.archivedFrom).toBe('Areas');
      const ym = new Date().toISOString().slice(0, 7);
      expect(existsSync(join(testDir, 'Archive', 'Areas', ym, 'old-area'))).toBe(true);

      const row = db
        .prepare('SELECT * FROM para_areas WHERE id IS NOT NULL AND status = ?')
        .get('archived');
      expect(row).toBeTruthy();
    });

    // ── audit trail (entity_changes) ─────────────────────────────────────

    it('writes a cli_archive audit row to entity_changes', () => {
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'Audit Me',
        vaultRoot: testDir,
      });

      mod.archiveEntity(db, 'audit-me', testDir);

      const rows = db.prepare('SELECT * FROM entity_changes WHERE entity_id = ?').all(created.id);
      expect(rows).toHaveLength(1);
      const row: any = rows[0];
      expect(row.source).toBe('cli_archive');
      expect(row.change_type).toBe('status_change');
      expect(row.field_name).toBe('status');
      expect(row.new_value).toBe('archived');
      // Created entities start 'active' (manifest status) — recorded as old_value.
      expect(row.old_value).toBe('active');
      expect(row.entity_type).toBe('project');
      expect(row.entity_id).toBe(created.id);
      expect(row.conversation_id).toBeNull();
      expect(typeof row.id).toBe('string');
      expect(row.id.length).toBeGreaterThan(0);
      expect(row.detected_at).toBeTruthy();
    });

    it('records the previous manifest status as old_value (paused -> archived)', () => {
      const created = mod.createEntity(db, {
        type: 'project',
        name: 'Paused Project',
        vaultRoot: testDir,
      });
      // Move it to 'paused' first (updates manifest + DB).
      mod.updateEntity(db, 'paused-project', { status: 'paused' }, testDir);

      mod.archiveEntity(db, 'paused-project', testDir);

      const row: any = db
        .prepare('SELECT * FROM entity_changes WHERE entity_id = ? AND source = ?')
        .get(created.id, 'cli_archive');
      expect(row).toBeTruthy();
      expect(row.old_value).toBe('paused');
      expect(row.new_value).toBe('archived');
    });

    it('audits an area archive with entity_type=area', () => {
      const created = mod.createEntity(db, {
        type: 'area',
        name: 'Audited Area',
        vaultRoot: testDir,
      });

      mod.archiveEntity(db, 'audited-area', testDir);

      const row: any = db
        .prepare('SELECT * FROM entity_changes WHERE entity_id = ? AND source = ?')
        .get(created.id, 'cli_archive');
      expect(row).toBeTruthy();
      expect(row.entity_type).toBe('area');
      expect(row.new_value).toBe('archived');
    });

    it('audit write is best-effort — a missing entity_changes table does NOT break the archive', () => {
      const noAuditDb = createDbWithoutAudit();
      try {
        const created = mod.createEntity(noAuditDb, {
          type: 'project',
          name: 'No Audit Table',
          vaultRoot: testDir,
        });

        // Must NOT throw even though entity_changes does not exist.
        const result = mod.archiveEntity(noAuditDb, 'no-audit-table', testDir);

        const ym = new Date().toISOString().slice(0, 7);
        const dest = join(testDir, 'Archive', 'Projects', ym, 'no-audit-table');
        expect(result.archivedFrom).toBe('Projects');
        expect(existsSync(dest)).toBe(true);
        // The archive itself still succeeded (status updated, dir moved).
        const row = noAuditDb
          .prepare('SELECT status, path FROM para_projects WHERE id = ?')
          .get(created.id) as { status: string; path: string };
        expect(row.status).toBe('archived');
        expect(row.path).toBe(dest);
      } finally {
        noAuditDb.close();
      }
    });
  });
});
