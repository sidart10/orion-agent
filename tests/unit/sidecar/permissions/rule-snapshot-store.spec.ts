import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadActivePathGrantSnapshot,
  loadActiveRuleSnapshot,
  mergeRuleSnapshots,
} from '../../../../src-tauri/sidecar/permissions/rule-snapshot-store.mjs';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

let db: InstanceType<typeof DatabaseSync> | null = null;
afterEach(() => {
  db?.close();
  db = null;
});

describe('background access-rule snapshots', () => {
  it('loads only active global and exact-project rows', () => {
    db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE tool_access_rules (
      tool_key TEXT, decision TEXT, scope_kind TEXT, project_path TEXT, state TEXT
    )`);
    const insert = db.prepare('INSERT INTO tool_access_rules VALUES (?,?,?,?,?)');
    insert.run('builtin::Bash', 'block', 'global', '__global__', 'active');
    insert.run('builtin::Read', 'allow', 'project', '/vault/a', 'active');
    insert.run('builtin::Write', 'block', 'project', '/vault/b', 'active');
    insert.run('builtin::Edit', 'block', 'global', '__global__', 'disabled');

    expect(loadActiveRuleSnapshot({ db, projectPath: '/vault/a' })).toEqual([
      expect.objectContaining({ toolKey: 'builtin::Read', projectPath: '/vault/a' }),
      expect.objectContaining({ toolKey: 'builtin::Bash', projectPath: '__global__' }),
    ]);
  });

  it('lets an authoritative block replace a synthesized preapproval', () => {
    expect(mergeRuleSnapshots(
      [{ toolKey: 'builtin::Bash', decision: 'allow', scopeKind: 'global', projectPath: '__global__' }],
      [{ toolKey: 'builtin::Bash', decision: 'block', scopeKind: 'global', projectPath: '__global__' }],
    )).toEqual([
      expect.objectContaining({ decision: 'block' }),
    ]);
  });

  it('fails closed when no authoritative database is available', () => {
    expect(() => loadActiveRuleSnapshot({ dbPath: '' })).toThrow('ORION_DB_PATH is required');
  });
});

// ─── #587 Phase C2 (D2): background path-grant snapshots ─────────────────────
describe('background path-grant snapshots', () => {
  function grantsTable(connection: InstanceType<typeof DatabaseSync>) {
    connection.exec(`CREATE TABLE path_access_grants (
      resource_path TEXT, capability TEXT, kind TEXT, recursive INTEGER,
      scope_kind TEXT, project_path TEXT, state TEXT
    )`);
    return connection.prepare('INSERT INTO path_access_grants VALUES (?,?,?,?,?,?,?)');
  }

  it('loads only active global and exact-project rows, project first, in the Rust order', () => {
    db = new DatabaseSync(':memory:');
    const insert = grantsTable(db);
    insert.run('/g/z', 'read', 'file', 0, 'global', '__global__', 'active');
    insert.run('/p/a', 'write', 'directory', 1, 'project', '/vault/a', 'active');
    insert.run('/p/b', 'write', 'directory', 1, 'project', '/vault/b', 'active');
    insert.run('/p/c', 'write', 'file', 0, 'project', '/vault/a', 'pending');
    insert.run('/g/y', 'delete', 'file', 0, 'global', '__global__', 'disabled');

    expect(loadActivePathGrantSnapshot({ db, projectPath: '/vault/a' })).toEqual([
      { resourcePath: '/p/a', capability: 'write', kind: 'directory', recursive: true, scopeKind: 'project', projectPath: '/vault/a' },
      { resourcePath: '/g/z', capability: 'read', kind: 'file', recursive: false, scopeKind: 'global', projectPath: '__global__' },
    ]);
    expect(loadActivePathGrantSnapshot({ db, projectPath: null })).toEqual([
      expect.objectContaining({ resourcePath: '/g/z' }),
    ]);
  });

  it('returns no grants on a profile database that predates migration 0065', () => {
    db = new DatabaseSync(':memory:');
    expect(loadActivePathGrantSnapshot({ db, projectPath: '/vault/a' })).toEqual([]);
  });

  it('fails closed when no authoritative database is available', () => {
    expect(() => loadActivePathGrantSnapshot({ dbPath: '' })).toThrow('ORION_DB_PATH is required');
  });
});
