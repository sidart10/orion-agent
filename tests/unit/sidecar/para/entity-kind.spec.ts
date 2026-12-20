/**
 * Tests for project kind in CLI entity operations — Plan I Phase 1
 *
 * Validates:
 * - createEntity with kind metadata stores kind in DB and YAML
 * - updateEntity can change kind
 * - listEntities returns kind field
 */
import { describe, it, expect, beforeEach, afterEach, beforeAll } from 'vitest';
import { createRequire } from 'module';
import { mkdirSync, readFileSync, existsSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomBytes } from 'crypto';
import { parse as parseYaml } from 'yaml';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

let mod: any;
let dbMod: any;

beforeAll(async () => {
  mod = await import('../../../../src-tauri/sidecar/cli/lib/para-entity.mjs');
  dbMod = await import('../../../../src-tauri/sidecar/cli/lib/para-db.mjs');
});

function uniqueTmpDir(prefix: string): string {
  return join(tmpdir(), `${prefix}-${randomBytes(8).toString('hex')}`);
}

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

describe('createEntity with kind', () => {
  let db: any;
  let vaultRoot: string;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(CREATE_PARA_PROJECTS);
    vaultRoot = uniqueTmpDir('orion-kind-test');
    mkdirSync(join(vaultRoot, 'Projects'), { recursive: true });
  });

  afterEach(() => {
    db.close();
    try { rmSync(vaultRoot, { recursive: true, force: true }); } catch { /* cleanup race */ }
  });

  it('creates project with kind=writing and stores in DB', () => {
    const result = mod.createEntity(db, {
      type: 'project',
      name: 'My Novel',
      metadata: { kind: 'writing', goal: 'Write a thriller' },
      vaultRoot,
    });
    expect(result.slug).toBe('my-novel');

    const row = db.prepare('SELECT kind FROM para_projects WHERE id = ?').get(result.id);
    expect(row.kind).toBe('writing');
  });

  it('creates project with kind=software and stores in DB', () => {
    const result = mod.createEntity(db, {
      type: 'project',
      name: 'My CLI',
      metadata: { kind: 'software' },
      vaultRoot,
    });

    const row = db.prepare('SELECT kind FROM para_projects WHERE id = ?').get(result.id);
    expect(row.kind).toBe('software');
  });

  it('creates project without kind — DB stores null', () => {
    const result = mod.createEntity(db, {
      type: 'project',
      name: 'No Kind Project',
      vaultRoot,
    });

    const row = db.prepare('SELECT kind FROM para_projects WHERE id = ?').get(result.id);
    expect(row.kind).toBeNull();
  });

  it('kind is stored in the OKF index.md frontmatter', () => {
    const result = mod.createEntity(db, {
      type: 'project',
      name: 'Yaml Test',
      metadata: { kind: 'business' },
      vaultRoot,
    });

    // OKF: the manifest is index.md (`---\n<frontmatter>---\n<body>`), never _meta.yaml.
    const indexPath = join(result.path, 'index.md');
    expect(existsSync(indexPath)).toBe(true);
    expect(existsSync(join(result.path, '_meta.yaml'))).toBe(false);
    const raw = readFileSync(indexPath, 'utf-8');
    const fm = raw.match(/^---\n([\s\S]*?)\n---/);
    const meta = parseYaml(fm ? fm[1] : raw);
    expect(meta.kind).toBe('business');
  });

  it('CLAUDE.md uses writing template for kind=writing', () => {
    const result = mod.createEntity(db, {
      type: 'project',
      name: 'Book Project',
      metadata: { kind: 'writing' },
      vaultRoot,
    });

    const claudeMd = readFileSync(join(result.path, 'CLAUDE.md'), 'utf-8');
    expect(claudeMd).toContain('## Genre & Audience');
    expect(claudeMd).not.toContain('## Tech Stack');
  });

  it('CLAUDE.md uses software template for kind=software', () => {
    const result = mod.createEntity(db, {
      type: 'project',
      name: 'Code Project',
      metadata: { kind: 'software' },
      vaultRoot,
    });

    const claudeMd = readFileSync(join(result.path, 'CLAUDE.md'), 'utf-8');
    expect(claudeMd).toContain('## Tech Stack');
    expect(claudeMd).toContain('## Architecture');
  });

  it('all 8 kinds produce valid projects', () => {
    const kinds = ['software', 'writing', 'business', 'learning', 'creative', 'event', 'research', 'general'];
    for (const kind of kinds) {
      const result = mod.createEntity(db, {
        type: 'project',
        name: `Kind ${kind} ${randomBytes(4).toString('hex')}`,
        metadata: { kind },
        vaultRoot,
      });
      expect(result.id).toBeTruthy();
      expect(existsSync(join(result.path, 'CLAUDE.md'))).toBe(true);
      // OKF: single manifest is index.md — never a legacy _meta.yaml (no dual manifest).
      expect(existsSync(join(result.path, 'index.md'))).toBe(true);
      expect(existsSync(join(result.path, '_meta.yaml'))).toBe(false);
    }
  });
});

describe('updateEntity with kind', () => {
  let db: any;
  let vaultRoot: string;
  let projectId: string;
  let projectSlug: string;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(CREATE_PARA_PROJECTS);
    vaultRoot = uniqueTmpDir('orion-kind-update');
    mkdirSync(join(vaultRoot, 'Projects'), { recursive: true });

    const result = mod.createEntity(db, {
      type: 'project',
      name: 'Update Test',
      metadata: { kind: 'general' },
      vaultRoot,
    });
    projectId = result.id;
    projectSlug = result.slug;
  });

  afterEach(() => {
    db.close();
    try { rmSync(vaultRoot, { recursive: true, force: true }); } catch { /* cleanup race */ }
  });

  it('can update kind from general to business', () => {
    mod.updateEntity(db, projectSlug, { kind: 'business' }, vaultRoot);

    const row = db.prepare('SELECT kind FROM para_projects WHERE id = ?').get(projectId);
    expect(row.kind).toBe('business');
  });
});

describe('listEntities returns kind', () => {
  let db: any;
  let vaultRoot: string;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(CREATE_PARA_PROJECTS);
    vaultRoot = uniqueTmpDir('orion-kind-list');
    mkdirSync(join(vaultRoot, 'Projects'), { recursive: true });
  });

  afterEach(() => {
    db.close();
    try { rmSync(vaultRoot, { recursive: true, force: true }); } catch { /* cleanup race */ }
  });

  it('listEntities includes kind in returned project objects', () => {
    mod.createEntity(db, {
      type: 'project',
      name: 'Listed Project',
      metadata: { kind: 'writing' },
      vaultRoot,
    });

    const result = dbMod.listEntities(db, { type: 'project' });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toHaveProperty('kind', 'writing');
  });

  it('listEntities returns null kind for projects without kind', () => {
    mod.createEntity(db, {
      type: 'project',
      name: 'No Kind Listed',
      vaultRoot,
    });

    const result = dbMod.listEntities(db, { type: 'project' });
    expect(result.entities).toHaveLength(1);
    expect(result.entities[0]).toHaveProperty('kind', null);
  });
});
