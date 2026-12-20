/**
 * Tests for para/operations.mjs
 *
 * Validates core PARA operations: entity CRUD, capture, context.
 * Uses a temp directory to simulate vault filesystem.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'path';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { parse as parseYaml } from 'yaml';

// We need to mock getOrionHome before importing operations
vi.mock('../../../../src-tauri/sidecar/lib/paths.mjs', () => {
  let mockHome = '/tmp/orion-test';
  return {
    getOrionHome: () => mockHome,
    requireVaultRoot: () => mockHome,
    setMockHome: (path: string) => {
      mockHome = path;
    },
    normalizePath: (p: string) => p.replace(/\\/g, '/'),
  };
});

// Import after mock
import * as operations from '../../../../src-tauri/sidecar/para/operations.mjs';
import { setMockHome } from '../../../../src-tauri/sidecar/lib/paths.mjs';
// Both-format reader — used to assert fresh manifests round-trip as `index.md`.
import { readManifest } from '../../../../src-tauri/sidecar/para/manifest-frontmatter.mjs';

describe('para/operations', () => {
  let testDir: string;
  let mockInvoke: ReturnType<typeof vi.fn>;
  const mockLog = vi.fn();

  beforeEach(() => {
    testDir = join(tmpdir(), `orion-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    setMockHome(testDir);
    mockInvoke = vi.fn().mockResolvedValue({});
    mockLog.mockClear();

    // Create PARA directory structure
    for (const dir of ['Projects', 'Areas', 'Resources', 'Archive', 'Inbox']) {
      mkdirSync(join(testDir, dir), { recursive: true });
    }
  });

  afterEach(() => {
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  // ── createEntity ──────────────────────────────────────────────────────

  describe('createEntity', () => {
    it('creates project directory with index.md (frontmatter+body) and CLAUDE.md (no _meta.yaml, no tasks.yaml)', async () => {
      const result = await operations.createEntity(mockInvoke, mockLog, {
        type: 'project',
        name: 'Test Project',
      });

      expect(result.slug).toBe('test-project');
      expect(result.name).toBe('Test Project');
      expect(result.id).toMatch(/^proj_/);
      expect(result.path).toBe(join(testDir, 'Projects', 'test-project'));

      // VAL-1C: fresh entity → single `index.md` manifest, NEVER `_meta.yaml`.
      const entityDir = result.path;
      expect(existsSync(join(entityDir, 'index.md'))).toBe(true);
      expect(existsSync(join(entityDir, '_meta.yaml'))).toBe(false);
      // Projects keep a separate working-context CLAUDE.md.
      expect(existsSync(join(entityDir, 'CLAUDE.md'))).toBe(true);
      // tasks.yaml is no longer scaffolded (tasks are SQLite-only)
      expect(existsSync(join(entityDir, 'tasks.yaml'))).toBe(false);

      // index.md round-trips through the both-format reader as format "index.md".
      const raw = readFileSync(join(entityDir, 'index.md'), 'utf-8');
      const read = readManifest(raw);
      expect(read.format).toBe('index.md');
      expect(read.data.name).toBe('Test Project');
      // 5.2c-c2: createEntity emits an additive `title:` (defaults to name).
      expect(read.data.title).toBe('Test Project');
      expect(read.data.id).toMatch(/^proj_/);
      expect(read.data.type).toBe('project');
      expect(read.data.status).toBe('active');
      // The body is the structured scaffold (markdown heading), never parsed as data.
      expect(read.body).toContain('# Test Project');

      // Verify invoke was called for DB upsert
      expect(mockInvoke).toHaveBeenCalledWith(
        'para_upsert_entity',
        expect.objectContaining({
          type: 'project',
          name: 'Test Project',
          slug: 'test-project',
          status: 'active',
        }),
      );
    });

    it('creates area with only index.md (no CLAUDE.md, no _meta.yaml, no tasks.yaml)', async () => {
      const result = await operations.createEntity(mockInvoke, mockLog, {
        type: 'area',
        name: 'Health',
      });

      expect(result.slug).toBe('health');
      // VAL-1C: areas collapse to the single index.md — NO CLAUDE.md.
      expect(existsSync(join(result.path, 'index.md'))).toBe(true);
      expect(existsSync(join(result.path, '_meta.yaml'))).toBe(false);
      expect(existsSync(join(result.path, 'CLAUDE.md'))).toBe(false);
      // tasks.yaml is no longer scaffolded (tasks are SQLite-only)
      expect(existsSync(join(result.path, 'tasks.yaml'))).toBe(false);

      const read = readManifest(readFileSync(join(result.path, 'index.md'), 'utf-8'));
      expect(read.format).toBe('index.md');
      expect(read.data.type).toBe('area');
    });

    it('creates resource with only index.md (no CLAUDE.md, no _meta.yaml, no tasks.yaml)', async () => {
      const result = await operations.createEntity(mockInvoke, mockLog, {
        type: 'resource',
        name: 'API Docs',
      });

      expect(result.slug).toBe('api-docs');
      // VAL-1C: resources collapse to the single index.md — NO CLAUDE.md.
      expect(existsSync(join(result.path, 'index.md'))).toBe(true);
      expect(existsSync(join(result.path, '_meta.yaml'))).toBe(false);
      expect(existsSync(join(result.path, 'CLAUDE.md'))).toBe(false);
      expect(existsSync(join(result.path, 'tasks.yaml'))).toBe(false);

      const read = readManifest(readFileSync(join(result.path, 'index.md'), 'utf-8'));
      expect(read.format).toBe('index.md');
      expect(read.data.type).toBe('resource');
    });

    it('throws if entity already exists', async () => {
      mkdirSync(join(testDir, 'Projects', 'existing'), { recursive: true });
      await expect(
        operations.createEntity(mockInvoke, mockLog, {
          type: 'project',
          name: 'Existing',
        }),
      ).rejects.toThrow('Entity already exists: existing');
    });

    it('throws for invalid entity type', async () => {
      await expect(
        operations.createEntity(mockInvoke, mockLog, {
          type: 'invalid',
          name: 'Test',
        }),
      ).rejects.toThrow('Invalid entity type');
    });
  });

  // ── updateEntity ──────────────────────────────────────────────────────

  describe('updateEntity', () => {
    it('rewrites a legacy _meta.yaml entity AS _meta.yaml (no dual manifest)', async () => {
      // Set up existing LEGACY entity (whole-file _meta.yaml, no fence)
      const entityDir = join(testDir, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(
        join(entityDir, '_meta.yaml'),
        'name: My Project\nstatus: active\nid: proj_abc123\n',
        'utf-8',
      );

      const result = await operations.updateEntity(mockInvoke, mockLog, {
        slug: 'my-project',
        changes: { status: 'paused', description: 'On hold' },
      });

      expect(result.slug).toBe('my-project');
      expect((result as any).status).toBe('paused');
      expect((result as any).description).toBe('On hold');

      // VAL-1C: a legacy _meta.yaml entity STAYS _meta.yaml on update — and NO
      // index.md is created beside it (the no-dual-manifest invariant).
      expect(existsSync(join(entityDir, '_meta.yaml'))).toBe(true);
      expect(existsSync(join(entityDir, 'index.md'))).toBe(false);

      const meta = parseYaml(readFileSync(join(entityDir, '_meta.yaml'), 'utf-8'));
      expect(meta.status).toBe('paused');
      expect(meta.description).toBe('On hold');
      expect(meta.updated_at).toBeDefined();
    });

    it('rewrites an index.md entity preserving the markdown body byte-for-byte', async () => {
      // Set up existing index.md entity with a rich markdown body.
      const entityDir = join(testDir, 'Projects', 'md-project');
      mkdirSync(entityDir, { recursive: true });
      const body =
        '# Md Project\n\nA paragraph.\n\n```yaml\nid: not-this\n```\n\n- bullet one\n- bullet two\n';
      writeFileSync(
        join(entityDir, 'index.md'),
        `---\nid: proj_md1\nname: Md Project\nslug: md-project\ntype: project\nstatus: active\n---\n${body}`,
        'utf-8',
      );

      const result = await operations.updateEntity(mockInvoke, mockLog, {
        slug: 'md-project',
        changes: { status: 'paused' },
      });

      expect((result as any).status).toBe('paused');

      // VAL-1C: the format-that-exists is rewritten — index.md stays index.md,
      // and NO _meta.yaml is created beside it.
      expect(existsSync(join(entityDir, 'index.md'))).toBe(true);
      expect(existsSync(join(entityDir, '_meta.yaml'))).toBe(false);

      const read = readManifest(readFileSync(join(entityDir, 'index.md'), 'utf-8'));
      expect(read.format).toBe('index.md');
      expect(read.data.status).toBe('paused');
      expect(read.data.updated_at).toBeDefined();
      // The markdown body — including the body line that LOOKS like frontmatter
      // (`id: not-this`) inside a code fence — is preserved byte-for-byte.
      expect(read.body).toBe(body);
    });

    it('throws if entity not found', async () => {
      await expect(
        operations.updateEntity(mockInvoke, mockLog, {
          slug: 'nonexistent',
          changes: { status: 'paused' },
        }),
      ).rejects.toThrow('Entity not found');
    });
  });

  // ── archiveEntity ─────────────────────────────────────────────────────

  describe('archiveEntity', () => {
    // RC3 single-writer: archiveEntity now writes the manifest IN PLACE and
    // delegates the move + DB + reindex to the Rust bridge `para_archive_entity_fs`
    // (the SINGLE writer of record). JS no longer does renameSync / dest-compute /
    // DB. These tests assert the manifest write + the bridge call; the actual
    // move + canonical nested dest + overwrite-guard are covered by Rust tests
    // (commands::archive + para_invoke::archive_entity_fs_core).
    it('writes the manifest in place and delegates move+DB to the bridge', async () => {
      const entityDir = join(testDir, 'Projects', 'old-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(
        join(entityDir, '_meta.yaml'),
        'name: Old Project\nstatus: active\nid: proj_old\n',
        'utf-8',
      );
      writeFileSync(join(entityDir, 'CLAUDE.md'), '# Old Project\n', 'utf-8');

      // The bridge (mocked) reports the canonical nested path it moved to.
      const bridgeNewPath = join(testDir, 'Archive', 'Projects', '2026-06', 'old-project');
      mockInvoke.mockResolvedValue({ ok: true, id: 'proj_old', newPath: bridgeNewPath });

      const result = await operations.archiveEntity(mockInvoke, mockLog, {
        slug: 'old-project',
      });

      expect(result.slug).toBe('old-project');
      expect(result.archivedFrom).toBe('Projects');
      expect(result.newPath).toBe(bridgeNewPath);

      // Single writer of record was invoked with the source dir (NOT a JS-computed dest).
      expect(mockInvoke).toHaveBeenCalledWith('para_archive_entity_fs', {
        type: 'project',
        id: 'proj_old',
        sourcePath: entityDir,
        openTaskAction: null,
        moveToProjectId: null,
      });
      // JS must NOT move the dir or fabricate a nested Archive path — that is the bridge's job.
      // (The Archive/ root itself is pre-created by beforeEach; the entity must not have landed under it.)
      expect(existsSync(entityDir)).toBe(true);
      expect(existsSync(join(testDir, 'Archive', 'Projects'))).toBe(false);

      // Manifest is updated in place (travels with the dir when the bridge moves it).
      const meta = parseYaml(readFileSync(join(entityDir, '_meta.yaml'), 'utf-8'));
      expect(meta.status).toBe('archived');
      expect(meta.archived_from).toBe('Projects');
      expect(meta.archived_at).toBeDefined();
    });

    it('refuses to archive a project with open tasks and leaves the manifest untouched', async () => {
      // Open-tasks seam: the precheck runs BEFORE the manifest flip, so an
      // undecided archive writes NOTHING and the agent is told to ask the user.
      const entityDir = join(testDir, 'Projects', 'busy-project');
      mkdirSync(entityDir, { recursive: true });
      const manifest = 'name: Busy Project\nstatus: active\nid: proj_busy\n';
      writeFileSync(join(entityDir, '_meta.yaml'), manifest, 'utf-8');

      mockInvoke.mockImplementation(async (_cmd: string, args: any) => {
        if (args?.precheck) {
          return {
            ok: true,
            precheck: true,
            openTasks: [{ id: 'task_1', title: 'Finish the brief', status: 'todo' }],
          };
        }
        throw new Error('archive must not be invoked when the gate blocks');
      });

      await expect(
        operations.archiveEntity(mockInvoke, mockLog, { slug: 'busy-project' }),
      ).rejects.toThrow(/1 open task\(s\)/);

      // Precheck-only: exactly one invoke, and the manifest is byte-identical.
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(mockInvoke).toHaveBeenCalledWith('para_archive_entity_fs', {
        precheck: true,
        type: 'project',
        id: 'proj_busy',
      });
      expect(readFileSync(join(entityDir, '_meta.yaml'), 'utf-8')).toBe(manifest);
    });

    it('passes the open-task decision through to the bridge and skips the precheck', async () => {
      const entityDir = join(testDir, 'Projects', 'decided-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(
        join(entityDir, '_meta.yaml'),
        'name: Decided\nstatus: active\nid: proj_decided\n',
        'utf-8',
      );
      mockInvoke.mockResolvedValue({ ok: true, id: 'proj_decided', newPath: '/x' });

      await operations.archiveEntity(mockInvoke, mockLog, {
        slug: 'decided-project',
        openTaskAction: 'move',
        moveToProjectId: 'proj_successor',
      });

      // A supplied decision needs no precheck round-trip.
      expect(mockInvoke).toHaveBeenCalledTimes(1);
      expect(mockInvoke).toHaveBeenCalledWith('para_archive_entity_fs', {
        type: 'project',
        id: 'proj_decided',
        sourcePath: entityDir,
        openTaskAction: 'move',
        moveToProjectId: 'proj_successor',
      });
    });

    it('rolls the manifest back when the bridge re-raises the decision (race guard)', async () => {
      const entityDir = join(testDir, 'Projects', 'racy-project');
      mkdirSync(entityDir, { recursive: true });
      const manifest = 'name: Racy\nstatus: active\nid: proj_racy\n';
      writeFileSync(join(entityDir, '_meta.yaml'), manifest, 'utf-8');

      // Precheck sees no open tasks, but the archive call reports needsDecision
      // (a task appeared in between).
      mockInvoke.mockImplementation(async (_cmd: string, args: any) => {
        if (args?.precheck) return { ok: true, precheck: true, openTasks: [] };
        return {
          ok: false,
          needsDecision: true,
          openTasks: [{ id: 'task_new', title: 'Just created', status: 'todo' }],
        };
      });

      await expect(
        operations.archiveEntity(mockInvoke, mockLog, { slug: 'racy-project' }),
      ).rejects.toThrow(/1 open task\(s\)/);

      // The manifest flip was rolled back — dir stays unarchived on disk.
      expect(readFileSync(join(entityDir, '_meta.yaml'), 'utf-8')).toBe(manifest);
    });

    it('archives an index.md entity preserving the markdown body (no dual manifest)', async () => {
      // VAL-1C: an index.md entity is rewritten AS index.md on archive, body
      // preserved byte-for-byte, and NO _meta.yaml is created beside it. The
      // write is in place (source dir) since the bridge owns the move.
      const entityDir = join(testDir, 'Areas', 'md-area');
      mkdirSync(entityDir, { recursive: true });
      const body = '# Md Area\n\nArea notes.\n\n- point\n';
      writeFileSync(
        join(entityDir, 'index.md'),
        `---\nid: area_md1\nname: Md Area\nslug: md-area\ntype: area\nstatus: active\n---\n${body}`,
        'utf-8',
      );

      const result = await operations.archiveEntity(mockInvoke, mockLog, {
        slug: 'md-area',
      });

      expect(result.archivedFrom).toBe('Areas');
      expect(mockInvoke).toHaveBeenCalledWith('para_archive_entity_fs', {
        type: 'area',
        id: 'area_md1',
        sourcePath: entityDir,
        openTaskAction: null,
        moveToProjectId: null,
      });

      // index.md rewritten in place, body preserved, no _meta.yaml created beside it.
      expect(existsSync(join(entityDir, 'index.md'))).toBe(true);
      expect(existsSync(join(entityDir, '_meta.yaml'))).toBe(false);
      const read = readManifest(readFileSync(join(entityDir, 'index.md'), 'utf-8'));
      expect(read.format).toBe('index.md');
      expect(read.data.status).toBe('archived');
      expect(read.data.archived_from).toBe('Areas');
      expect(read.data.archived_at).toBeDefined();
      expect(read.body).toBe(body);
    });
  });

  // ── buildMetaYaml (5.2c — OKF fidelity) ───────────────────────────────

  describe('buildMetaYaml', () => {
    it('emits additive title: alongside name: (defaults to name)', () => {
      // 5.2c-c2: `title` is additive OKF fidelity — `name` is preserved (readers
      // + DB upsert use `name`); never a rename.
      const parsed = parseYaml(
        operations.buildMetaYaml('project', {
          id: 'proj_x',
          name: 'My Project',
          slug: 'my-project',
        }),
      );
      expect(parsed.name).toBe('My Project');
      expect(parsed.title).toBe('My Project');
      expect(parsed.type).toBe('project');
    });

    it('uses an explicit title: when provided (still keeps name)', () => {
      const parsed = parseYaml(
        operations.buildMetaYaml('area', {
          id: 'area_x',
          name: 'health-area',
          slug: 'health-area',
          title: 'Health',
        }),
      );
      expect(parsed.name).toBe('health-area');
      expect(parsed.title).toBe('Health');
    });

    it('keeps resource type === "resource"; sub-type goes to resource_type (c2-sharp-edge)', () => {
      // 5.2c-c2-sharp-edge: the frontmatter `type` must stay the ENTITY type.
      // A resource sub-type (article/video/…) must NOT overwrite `type` — it
      // goes to a distinct `resource_type` field. The DB still reads the
      // structured `resourceType` invoke arg, not this frontmatter.
      const parsed = parseYaml(
        operations.buildMetaYaml('resource', {
          id: 'res_x',
          name: 'API Docs',
          slug: 'api-docs',
          resourceType: 'article',
        }),
      );
      expect(parsed.type).toBe('resource');
      expect(parsed.type).not.toBe('article');
      expect(parsed.resource_type).toBe('article');
    });
  });

  // ── buildIndexMd (VAL-1C) ─────────────────────────────────────────────

  describe('buildIndexMd', () => {
    it('produces an index.md that round-trips with the same field set as buildMetaYaml', () => {
      // Pin created_at/updated_at so the two builder calls below are byte-equal
      // (buildMetaYaml/buildIndexMd default these to new Date() otherwise).
      const fields = {
        id: 'proj_x',
        name: 'X',
        slug: 'x',
        priority: 'high',
        description: 'desc',
        created_at: '2026-06-17T00:00:00.000Z',
        updated_at: '2026-06-17T00:00:00.000Z',
      };
      const indexMd = operations.buildIndexMd('project', fields);
      const metaYaml = operations.buildMetaYaml('project', fields);

      // The frontmatter fence is buildMetaYaml verbatim (same ordering/validation).
      // 5.2c-c3: the default body is now a richer structured scaffold — heading +
      // description + type-appropriate starter sections (project → Purpose /
      // Success criteria), mirroring para-entity-templates.md.
      expect(indexMd).toBe(
        `---\n${metaYaml}---\n# X\n\ndesc\n\n## Purpose\n\n## Success criteria\n`,
      );

      const read = readManifest(indexMd);
      expect(read.format).toBe('index.md');
      expect(read.data.id).toBe('proj_x');
      expect(read.data.type).toBe('project');
      expect(read.data.priority).toBe('high');
      // The structured scaffold lives in the body, never parsed as data.
      expect(read.body).toContain('## Purpose');
      expect(read.body).toContain('## Success criteria');
    });

    it('emits type-appropriate scaffold sections for area and resource bodies', () => {
      // 5.2c-c3: area → Purpose / Current focus; resource → Topic / Key takeaways.
      const area = readManifest(
        operations.buildIndexMd('area', { id: 'area_x', name: 'Health', slug: 'health' }),
      );
      expect(area.body).toContain('## Purpose');
      expect(area.body).toContain('## Current focus');

      const resource = readManifest(
        operations.buildIndexMd('resource', { id: 'res_x', name: 'API Docs', slug: 'api-docs' }),
      );
      expect(resource.body).toContain('## Topic');
      expect(resource.body).toContain('## Key takeaways');
    });

    it('uses a custom body when provided (verbatim)', () => {
      const indexMd = operations.buildIndexMd(
        'resource',
        { id: 'res_x', name: 'R', slug: 'r' },
        '# Custom\n\nverbatim body\n',
      );
      const read = readManifest(indexMd);
      expect(read.body).toBe('# Custom\n\nverbatim body\n');
      expect(read.data.type).toBe('resource');
    });
  });

  // ── captureDecision ───────────────────────────────────────────────────

  describe('captureDecision', () => {
    it('writes decision markdown to Resources/decisions/', async () => {
      const result = await operations.captureDecision(mockInvoke, mockLog, {
        topic: 'API Design',
        content: 'We chose REST over GraphQL for simplicity.',
      });

      expect(result.filename).toMatch(/^\d{4}-\d{2}-\d{2}-api-design\.md$/);
      expect(result.path).toContain('Resources/decisions/');
      expect(existsSync(result.path!)).toBe(true);

      const content = readFileSync(result.path!, 'utf-8');
      expect(content).toContain('# API Design');
      expect(content).toContain('We chose REST over GraphQL');
    });

    it('prepends a type: decision frontmatter fence (5.2c-c4)', async () => {
      const result = await operations.captureDecision(mockInvoke, mockLog, {
        topic: 'API Design',
        content: 'We chose REST.',
      });

      const content = readFileSync(result.path!, 'utf-8');
      // YAML frontmatter fence carrying `type: decision`, body preserved below.
      expect(content.startsWith('---\n')).toBe(true);
      const fm = parseYaml(content.split('\n---\n')[0].replace(/^---\n/, ''));
      expect(fm.type).toBe('decision');
      expect(fm.topic).toBe('API Design');
      expect(content).toContain('# API Design');
    });

    it('includes context when provided', async () => {
      const result = await operations.captureDecision(mockInvoke, mockLog, {
        topic: 'Pricing',
        content: '$10/month',
        context: 'Team meeting on 2026-03-05',
      });

      const content = readFileSync(result.path!, 'utf-8');
      expect(content).toContain('Team meeting on 2026-03-05');
    });

    // VAL-003: a CLI file write must signal the reindex queue (enqueue-only) so
    // the new content is searchable on the next query.
    it('(VAL-003) signals index_path for the written decision file', async () => {
      const result = await operations.captureDecision(mockInvoke, mockLog, {
        topic: 'API Design',
        content: 'We chose REST.',
      });
      // allow the fire-and-forget signal microtask to settle
      await Promise.resolve();
      const call = mockInvoke.mock.calls.find((c) => c[0] === 'index_path');
      expect(call, 'captureDecision must signal index_path').toBeTruthy();
      expect((call![1] as { path: string }).path).toBe(result.path);
    });

    it('(VAL-003) a failing index_path signal does NOT break the decision write (fail-soft)', async () => {
      mockInvoke.mockRejectedValue(new Error('bridge down'));
      const result = await operations.captureDecision(mockInvoke, mockLog, {
        topic: 'Resilient',
        content: 'survives a dead bridge',
      });
      expect(existsSync(result.path!)).toBe(true);
      expect(readFileSync(result.path!, 'utf-8')).toContain('survives a dead bridge');
    });
  });

  // ── captureContact ────────────────────────────────────────────────────

  describe('captureContact', () => {
    it('creates contact YAML in Resources/contacts/', async () => {
      const result = await operations.captureContact(mockInvoke, mockLog, {
        name: 'John Doe',
        details: { email: 'john@example.com', role: 'CEO', company: 'Acme' },
      });

      expect(result.slug).toBe('john-doe');
      expect(result.action).toBe('created');
      expect(existsSync(result.path!)).toBe(true);

      const content = readManifest(readFileSync(result.path!, 'utf-8'));
      expect(content.format).toBe('index.md');
      expect(content.data.name).toBe('John Doe');
      expect(content.data.email).toBe('john@example.com');
      // 5.2c-c4: the contact card carries the ENTITY type `contact`.
      expect(content.data.type).toBe('contact');
      expect(content.body).toContain('## State');
      expect(content.body).toContain('## What They Believe');
      expect(content.body).toContain('## Timeline');
      expect(content.body).toContain('[No data yet]');

      // Verify DB upsert called
      expect(mockInvoke).toHaveBeenCalledWith(
        'para_upsert_contact',
        expect.objectContaining({
          name: 'John Doe',
          slug: 'john-doe',
        }),
      );
      expect(mockInvoke).toHaveBeenCalledWith(
        'index_path',
        expect.objectContaining({
          path: result.path,
          source: 'para',
          entityType: 'contact',
        }),
      );
    });

    it('entity type "contact" wins over a caller-supplied sub-type (5.2c-c4)', async () => {
      // The manifest `type` is the ENTITY type; a person/org sub-type passed in
      // details must NOT clobber it (the sub-type still flows to the DB path).
      const result = await operations.captureContact(mockInvoke, mockLog, {
        name: 'Org Contact',
        details: { type: 'person', email: 'x@example.com' },
      });
      const content = readManifest(readFileSync(result.path!, 'utf-8'));
      expect(content.data.type).toBe('contact');
    });

    it('updates existing contact', async () => {
      // Create existing contact
      const contactsDir = join(testDir, 'Resources', 'contacts');
      mkdirSync(contactsDir, { recursive: true });
      writeFileSync(
        join(contactsDir, 'john-doe.yaml'),
        'name: John Doe\nemail: old@example.com\n',
        'utf-8',
      );

      const result = await operations.captureContact(mockInvoke, mockLog, {
        name: 'John Doe',
        details: { email: 'new@example.com', phone: '555-1234' },
      });

      expect(result.action).toBe('updated');
    });

    it('builds a structured dossier body and preserves existing sections on update', async () => {
      const contactsDir = join(testDir, 'Resources', 'contacts');
      mkdirSync(contactsDir, { recursive: true });
      const filePath = join(contactsDir, 'mira-chen.yaml');
      writeFileSync(
        filePath,
        [
          '---',
          'id: contact_existing_dossier',
          'name: Mira Chen',
          'type: contact',
          '---',
          '',
          '## State',
          '',
          'Runs platform at Northstar.',
          '',
          '## What They Believe',
          '',
          'Teams should write decisions down.',
          '',
          '## Timeline',
          '',
          '- **2026-06-01** | First intro [Source: calendar]',
          '',
        ].join('\n'),
        'utf-8',
      );

      await operations.captureContact(mockInvoke, mockLog, {
        name: 'Mira Chen',
        details: {
          company: 'Northstar',
          building: 'A design partner network',
          timeline: [{ date: '2026-06-23', event: 'Discussed Orion memory', source: 'chat' }],
        },
      });

      const content = readManifest(readFileSync(filePath, 'utf-8'));
      expect(content.data.id).toBe('contact_existing_dossier');
      expect(content.data.company).toBe('Northstar');
      expect(content.body).toContain('Runs platform at Northstar.');
      expect(content.body).toContain('Teams should write decisions down.');
      expect(content.body).toContain("## What They're Building");
      expect(content.body).toContain('A design partner network');
      expect(content.body).toContain('- **2026-06-23** | Discussed Orion memory [Source: chat]');
    });

    it('reuses existing ID on update instead of generating a new one', async () => {
      // Create existing contact with a known id
      const contactsDir = join(testDir, 'Resources', 'contacts');
      mkdirSync(contactsDir, { recursive: true });
      writeFileSync(
        join(contactsDir, 'jane-doe.yaml'),
        'id: contact_existing_abc123\nname: Jane Doe\nemail: jane@example.com\n',
        'utf-8',
      );

      // First call (update) — should reuse existing ID
      await operations.captureContact(mockInvoke, mockLog, {
        name: 'Jane Doe',
        details: { email: 'jane-new@example.com' },
      });

      // The invoke call should use the EXISTING id, not a new generated one
      const upsertCall = mockInvoke.mock.calls.find(
        (call: unknown[]) => call[0] === 'para_upsert_contact',
      );
      expect(upsertCall).toBeDefined();
      expect(upsertCall![1].id).toBe('contact_existing_abc123');
    });

    it('generates new ID for brand new contact', async () => {
      const result = await operations.captureContact(mockInvoke, mockLog, {
        name: 'New Person',
        details: { email: 'new@example.com' },
      });

      const upsertCall = mockInvoke.mock.calls.find(
        (call: unknown[]) => call[0] === 'para_upsert_contact',
      );
      expect(upsertCall).toBeDefined();
      // New contact should get a generated ID with contact_ prefix
      expect(upsertCall![1].id).toMatch(/^contact_/);
      expect(result.action).toBe('created');
    });

    it('generates new ID on update when existing YAML has no id field', async () => {
      // Create existing contact WITHOUT an id field
      const contactsDir = join(testDir, 'Resources', 'contacts');
      mkdirSync(contactsDir, { recursive: true });
      writeFileSync(
        join(contactsDir, 'no-id.yaml'),
        'name: No Id\nemail: noid@example.com\n',
        'utf-8',
      );

      await operations.captureContact(mockInvoke, mockLog, {
        name: 'No Id',
        details: { email: 'updated@example.com' },
      });

      const upsertCall = mockInvoke.mock.calls.find(
        (call: unknown[]) => call[0] === 'para_upsert_contact',
      );
      expect(upsertCall).toBeDefined();
      // Should fall back to generating a new ID
      expect(upsertCall![1].id).toMatch(/^contact_/);
    });
  });

  // ── learnPreference ───────────────────────────────────────────────────

  describe('learnPreference', () => {
    it('creates preferences.yaml with new preference', async () => {
      const result = await operations.learnPreference(mockInvoke, mockLog, {
        key: 'editor',
        value: 'vim',
      });

      expect(result.key).toBe('editor');
      expect(result.value).toBe('vim');

      const prefsPath = join(testDir, 'Resources', 'preferences.yaml');
      expect(existsSync(prefsPath)).toBe(true);

      const prefs = parseYaml(readFileSync(prefsPath, 'utf-8'));
      expect(prefs.editor.value).toBe('vim');
      expect(prefs.editor.learned_at).toBeDefined();
      // 5.2c-c4: each preference entry carries `type: 'preference'`.
      expect(prefs.editor.type).toBe('preference');
    });

    it('appends to existing preferences', async () => {
      // Write initial pref
      const prefsPath = join(testDir, 'Resources', 'preferences.yaml');
      mkdirSync(join(testDir, 'Resources'), { recursive: true });
      writeFileSync(prefsPath, 'theme:\n  value: dark\n  learned_at: "2026-01-01"\n', 'utf-8');

      await operations.learnPreference(mockInvoke, mockLog, {
        key: 'editor',
        value: 'vim',
      });

      const prefs = parseYaml(readFileSync(prefsPath, 'utf-8'));
      expect(prefs.theme.value).toBe('dark');
      expect(prefs.editor.value).toBe('vim');
    });

    it('stores in memory DB via invoke', async () => {
      await operations.learnPreference(mockInvoke, mockLog, {
        key: 'editor',
        value: 'vim',
        context: 'User mentioned in chat',
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'memory_store',
        expect.objectContaining({
          content: expect.stringContaining('editor = vim'),
          memoryType: 'USER_PREFERENCE',
        }),
      );
    });
  });

  // ── updateContext ─────────────────────────────────────────────────────

  describe('updateContext', () => {
    it('appends learnings to existing CLAUDE.md', async () => {
      const entityDir = join(testDir, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, 'CLAUDE.md'), '# My Project\n\nExisting content.\n', 'utf-8');
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: My Project\n', 'utf-8');

      const result = await operations.updateContext(mockInvoke, mockLog, {
        entitySlug: 'my-project',
        learnings: 'The API has rate limits of 100 req/min.',
      });

      expect(result.entitySlug).toBe('my-project');
      const content = readFileSync(join(entityDir, 'CLAUDE.md'), 'utf-8');
      expect(content).toContain('Existing content.');
      expect(content).toContain('Session Learnings');
      expect(content).toContain('rate limits of 100 req/min');
    });

    it('creates CLAUDE.md if it does not exist', async () => {
      const entityDir = join(testDir, 'Projects', 'bare-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: Bare Project\n', 'utf-8');

      await operations.updateContext(mockInvoke, mockLog, {
        entitySlug: 'bare-project',
        learnings: 'First learning.',
      });

      expect(existsSync(join(entityDir, 'CLAUDE.md'))).toBe(true);
      const content = readFileSync(join(entityDir, 'CLAUDE.md'), 'utf-8');
      expect(content).toContain('First learning.');
    });
  });

  // ── fileToEntity ──────────────────────────────────────────────────────

  describe('fileToEntity', () => {
    it('writes file into entity directory', async () => {
      const entityDir = join(testDir, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: My Project\n', 'utf-8');

      const result = await operations.fileToEntity(mockInvoke, mockLog, {
        entitySlug: 'my-project',
        content: '# Research\n\nSome notes.',
        filename: 'research.md',
      });

      expect(existsSync(result.path)).toBe(true);
      const content = readFileSync(result.path, 'utf-8');
      expect(content).toContain('# Research');
    });

    it('creates nested directories for nested filename', async () => {
      const entityDir = join(testDir, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: My Project\n', 'utf-8');

      const result = await operations.fileToEntity(mockInvoke, mockLog, {
        entitySlug: 'my-project',
        content: 'Deep content',
        filename: 'notes/deep/file.md',
      });

      expect(existsSync(result.path)).toBe(true);
    });

    it('throws if entity not found', async () => {
      await expect(
        operations.fileToEntity(mockInvoke, mockLog, {
          entitySlug: 'nonexistent',
          content: 'test',
          filename: 'test.md',
        }),
      ).rejects.toThrow('Entity not found');
    });

    it('blocks path traversal via ../../../etc/passwd', async () => {
      const entityDir = join(testDir, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: My Project\n', 'utf-8');

      await expect(
        operations.fileToEntity(mockInvoke, mockLog, {
          entitySlug: 'my-project',
          content: 'malicious content',
          filename: '../../../etc/passwd',
        }),
      ).rejects.toThrow('Path traversal blocked');
    });

    it('blocks path traversal via absolute path in filename', async () => {
      const entityDir = join(testDir, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: My Project\n', 'utf-8');

      await expect(
        operations.fileToEntity(mockInvoke, mockLog, {
          entitySlug: 'my-project',
          content: 'malicious content',
          filename: '/etc/passwd',
        }),
      ).rejects.toThrow('Path traversal blocked');
    });

    it('allows legitimate nested filenames within entity dir', async () => {
      const entityDir = join(testDir, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: My Project\n', 'utf-8');

      const result = await operations.fileToEntity(mockInvoke, mockLog, {
        entitySlug: 'my-project',
        content: 'safe content',
        filename: 'docs/notes/file.md',
      });

      expect(existsSync(result.path)).toBe(true);
      expect(readFileSync(result.path, 'utf-8')).toBe('safe content');
    });
  });

  // ── findEntityBySlug (tested via operations) ──────────────────────────

  describe('findEntityBySlug (via operations)', () => {
    it('finds entity in Projects/', async () => {
      const entityDir = join(testDir, 'Projects', 'test-proj');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: Test\nstatus: active\n', 'utf-8');

      // updateEntity uses findEntityBySlug internally
      const result = await operations.updateEntity(mockInvoke, mockLog, {
        slug: 'test-proj',
        changes: { description: 'updated' },
      });
      expect(result.slug).toBe('test-proj');
    });

    it('finds entity in Areas/', async () => {
      const entityDir = join(testDir, 'Areas', 'health');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: Health\nstatus: active\n', 'utf-8');

      const result = await operations.updateEntity(mockInvoke, mockLog, {
        slug: 'health',
        changes: { description: 'updated' },
      });
      expect(result.slug).toBe('health');
    });

    it('finds entity in Archive/', async () => {
      const entityDir = join(testDir, 'Archive', 'old-stuff');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: Old Stuff\n', 'utf-8');

      // updateContext uses findEntityBySlug
      await operations.updateContext(mockInvoke, mockLog, {
        entitySlug: 'old-stuff',
        learnings: 'retroactive note',
      });
      // Should not throw
    });
  });

  // ── listEntities (invokes bridge) ─────────────────────────────────────

  describe('listEntities', () => {
    it('calls invoke with correct args', async () => {
      mockInvoke.mockResolvedValue([{ name: 'P1', slug: 'p1', status: 'active' }]);
      const result = await operations.listEntities(mockInvoke, { type: 'project' });
      expect(mockInvoke).toHaveBeenCalledWith(
        'para_list_entities',
        expect.objectContaining({
          type: 'project',
        }),
      );
      expect(result).toEqual([{ name: 'P1', slug: 'p1', status: 'active' }]);
    });

    it('passes filter through', async () => {
      mockInvoke.mockResolvedValue([]);
      await operations.listEntities(mockInvoke, { type: 'area', filter: { status: 'active' } });
      expect(mockInvoke).toHaveBeenCalledWith(
        'para_list_entities',
        expect.objectContaining({
          type: 'area',
          status: 'active',
        }),
      );
    });

    it('queries all 3 types and merges results when type is "all"', async () => {
      mockInvoke.mockImplementation(async (_cmd: string, params: { type: string }) => {
        if (params.type === 'project')
          return { entities: [{ name: 'P1', slug: 'p1', updatedAt: '2026-03-03' }] };
        if (params.type === 'area')
          return { entities: [{ name: 'A1', slug: 'a1', updatedAt: '2026-03-05' }] };
        if (params.type === 'resource')
          return { entities: [{ name: 'R1', slug: 'r1', updatedAt: '2026-03-01' }] };
        return { entities: [] };
      });

      const result = await operations.listEntities(mockInvoke, { type: 'all' });

      // Should have called invoke 3 times (one per type)
      expect(mockInvoke).toHaveBeenCalledTimes(3);
      expect(mockInvoke).toHaveBeenCalledWith('para_list_entities', { type: 'project' });
      expect(mockInvoke).toHaveBeenCalledWith('para_list_entities', { type: 'area' });
      expect(mockInvoke).toHaveBeenCalledWith('para_list_entities', { type: 'resource' });

      // Should merge and sort by updatedAt descending
      expect(result.entities).toHaveLength(3);
      expect(result.count).toBe(3);
      expect(result.type).toBe('all');

      // Sorted by updatedAt descending: A1 (Mar 5), P1 (Mar 3), R1 (Mar 1)
      expect(result.entities[0].slug).toBe('a1');
      expect(result.entities[1].slug).toBe('p1');
      expect(result.entities[2].slug).toBe('r1');

      // Each entity should have entityType tag
      expect(result.entities[0].entityType).toBe('area');
      expect(result.entities[1].entityType).toBe('project');
      expect(result.entities[2].entityType).toBe('resource');
    });

    it('passes status filter to all 3 types when type is "all"', async () => {
      mockInvoke.mockResolvedValue({ entities: [] });
      await operations.listEntities(mockInvoke, { type: 'all', filter: { status: 'active' } });

      expect(mockInvoke).toHaveBeenCalledWith('para_list_entities', {
        type: 'project',
        status: 'active',
      });
      expect(mockInvoke).toHaveBeenCalledWith('para_list_entities', {
        type: 'area',
        status: 'active',
      });
      expect(mockInvoke).toHaveBeenCalledWith('para_list_entities', {
        type: 'resource',
        status: 'active',
      });
    });

    it('handles empty results from all types when type is "all"', async () => {
      mockInvoke.mockResolvedValue({ entities: [] });
      const result = await operations.listEntities(mockInvoke, { type: 'all' });

      expect(result.entities).toHaveLength(0);
      expect(result.count).toBe(0);
      expect(result.type).toBe('all');
    });
  });

  // ── addToInbox ──────────────────────────────────────────────────────

  describe('addToInbox', () => {
    it('creates file in Inbox/ and calls invoke', async () => {
      const result = await operations.addToInbox(mockInvoke, mockLog, {
        type: 'task',
        content: 'Review PR #42 from John',
      });

      expect(result.id).toMatch(/^inbox_/);
      expect(result.type).toBe('task');
      expect(result.filename).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-task-.+\.md$/);
      expect(result.path).toContain('Inbox');
      expect(existsSync(result.path)).toBe(true);

      // Verify file content has frontmatter
      const content = readFileSync(result.path, 'utf-8');
      expect(content).toContain('---');
      expect(content).toContain(`id: ${result.id}`);
      expect(content).toContain('type: task');
      expect(content).toContain('Review PR #42 from John');

      // Verify invoke called
      expect(mockInvoke).toHaveBeenCalledWith(
        'para_add_inbox',
        expect.objectContaining({
          id: result.id,
          itemType: 'task',
          source: 'conversation',
        }),
      );
    });

    it('uses provided title for filename', async () => {
      const result = await operations.addToInbox(mockInvoke, mockLog, {
        type: 'idea',
        content: 'Build a CLI dashboard for monitoring',
        title: 'CLI Dashboard Idea',
      });

      expect(result.filename).toContain('idea-cli-dashboard-idea');
    });

    it('passes source and priorityScore to invoke', async () => {
      await operations.addToInbox(mockInvoke, mockLog, {
        type: 'reference',
        content: 'Article about design patterns',
        source: 'email',
        priorityScore: 75,
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'para_add_inbox',
        expect.objectContaining({
          source: 'email',
          priorityScore: 75,
        }),
      );
    });

    it('defaults source to "conversation" when not provided', async () => {
      await operations.addToInbox(mockInvoke, mockLog, {
        type: 'note',
        content: 'Quick thought',
      });

      expect(mockInvoke).toHaveBeenCalledWith(
        'para_add_inbox',
        expect.objectContaining({
          source: 'conversation',
        }),
      );
    });

    it('does not allow YAML injection via source field', async () => {
      const result = await operations.addToInbox(mockInvoke, mockLog, {
        type: 'note',
        content: 'Innocent content',
        source: 'foo\n---\nmalicious: true',
      });

      expect(existsSync(result.path)).toBe(true);

      // Read the raw file and parse the frontmatter
      const raw = readFileSync(result.path, 'utf-8');
      // Extract the frontmatter between the first pair of ---
      const frontmatterMatch = raw.match(/^---\n([\s\S]*?)\n---/);
      expect(frontmatterMatch).not.toBeNull();

      const frontmatter = parseYaml(frontmatterMatch![1]);
      // The malicious key must NOT appear as a top-level frontmatter field
      expect(frontmatter).not.toHaveProperty('malicious');
      // The source should contain the full string (safely escaped)
      expect(frontmatter.source).toContain('foo');
    });

    it('creates Inbox directory if it does not exist', async () => {
      // Remove Inbox to verify mkdirSync works
      const { rmSync: rm } = await import('fs');
      rm(join(testDir, 'Inbox'), { recursive: true, force: true });
      expect(existsSync(join(testDir, 'Inbox'))).toBe(false);

      const result = await operations.addToInbox(mockInvoke, mockLog, {
        type: 'capture',
        content: 'Captured item',
      });

      expect(existsSync(result.path)).toBe(true);
    });
  });

  // ── listInbox ───────────────────────────────────────────────────────

  describe('listInbox', () => {
    it('calls invoke with correct args (no filters)', async () => {
      mockInvoke.mockResolvedValue({ items: [], count: 0 });
      const result = await operations.listInbox(mockInvoke, {});
      expect(mockInvoke).toHaveBeenCalledWith('para_list_inbox', {});
      expect(result).toEqual({ items: [], count: 0 });
    });

    it('passes processed filter', async () => {
      mockInvoke.mockResolvedValue({ items: [], count: 0 });
      await operations.listInbox(mockInvoke, { processed: false });
      expect(mockInvoke).toHaveBeenCalledWith('para_list_inbox', { processed: false });
    });

    it('passes type filter as itemType', async () => {
      mockInvoke.mockResolvedValue({ items: [], count: 0 });
      await operations.listInbox(mockInvoke, { type: 'task' });
      expect(mockInvoke).toHaveBeenCalledWith('para_list_inbox', { itemType: 'task' });
    });

    it('passes limit', async () => {
      mockInvoke.mockResolvedValue({ items: [], count: 0 });
      await operations.listInbox(mockInvoke, { limit: 5 });
      expect(mockInvoke).toHaveBeenCalledWith('para_list_inbox', { limit: 5 });
    });
  });

  // ── processInboxItem ───────────────────────────────────────────────

  describe('processInboxItem', () => {
    it('calls invoke to mark item processed', async () => {
      mockInvoke.mockResolvedValue({ ok: true, id: 'inbox_abc' });
      const result = await operations.processInboxItem(mockInvoke, mockLog, {
        itemId: 'inbox_abc',
      });

      expect(mockInvoke).toHaveBeenCalledWith('para_process_inbox', {
        itemId: 'inbox_abc',
      });
      expect(result.ok).toBe(true);
    });

    it('marks item processed without moving the original file when targetEntitySlug is given', async () => {
      // Set up an entity
      const entityDir = join(testDir, 'Projects', 'my-project');
      mkdirSync(entityDir, { recursive: true });
      writeFileSync(join(entityDir, '_meta.yaml'), 'name: My Project\nstatus: active\n', 'utf-8');

      // Set up an inbox file
      const inboxFile = join(testDir, 'Inbox', '2026-03-06T12-00-00-task-review.md');
      writeFileSync(inboxFile, '# Review PR\n\nContent here', 'utf-8');

      // Mock invoke to return the path
      mockInvoke.mockResolvedValue({ ok: true, id: 'inbox_abc', path: inboxFile });

      const result = await operations.processInboxItem(mockInvoke, mockLog, {
        itemId: 'inbox_abc',
        targetEntitySlug: 'my-project',
      });

      expect(result.ok).toBe(true);
      // R5 capture semantics preserve Inbox source files; typed filing verbs
      // handle any later entity writes.
      expect(existsSync(inboxFile)).toBe(true);
      expect(existsSync(join(entityDir, 'inbox', '2026-03-06T12-00-00-task-review.md'))).toBe(
        false,
      );
    });

    it('passes targetEntitySlug to invoke', async () => {
      mockInvoke.mockResolvedValue({ ok: true, id: 'inbox_abc' });

      await operations.processInboxItem(mockInvoke, mockLog, {
        itemId: 'inbox_abc',
        targetEntitySlug: 'my-project',
      });

      expect(mockInvoke).toHaveBeenCalledWith('para_process_inbox', {
        itemId: 'inbox_abc',
        targetEntitySlug: 'my-project',
      });
    });

    it('does not move file if no targetEntitySlug', async () => {
      const inboxFile = join(testDir, 'Inbox', 'test-file.md');
      writeFileSync(inboxFile, 'test', 'utf-8');

      mockInvoke.mockResolvedValue({ ok: true, id: 'inbox_abc', path: inboxFile });

      await operations.processInboxItem(mockInvoke, mockLog, {
        itemId: 'inbox_abc',
      });

      // File should still be in Inbox
      expect(existsSync(inboxFile)).toBe(true);
    });
  });
});
