import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require_ = createRequire(import.meta.url);
const { DatabaseSync } = require_('node:sqlite');

const upSql = readFileSync(
  join(process.cwd(), 'src/db/migrations/0060_access_profiles_and_permission_grants_up.sql'),
  'utf8',
);

function fixtureDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY);
    CREATE TABLE mcp_tool_permissions (
      server_name TEXT, tool_name TEXT, permission TEXT, project_path TEXT,
      created_at TEXT, updated_at TEXT
    );
    CREATE TABLE tool_permission_memory (
      tool_name TEXT, decision TEXT, scope TEXT, created_at TEXT, updated_at TEXT
    );
    INSERT INTO mcp_tool_permissions VALUES
      ('github','read','allow','__global__','2026-01-01','2026-01-01'),
      ('github','delete','block','__global__','2026-01-01','2026-01-01'),
      ('github','write','allow','/project','2026-01-01','2026-01-01'),
      ('github','admin','block','/project','2026-01-01','2026-01-01'),
      ('github','search','ask','__global__','2026-01-01','2026-01-01');
    INSERT INTO tool_permission_memory VALUES
      ('Bash','allow','permanent','2026-01-01','2026-01-01'),
      ('Read','allow','session','2026-01-01','2026-01-01');
  `);
  return db;
}

describe('migration 0060 access profiles', () => {
  it('preserves effective rows without silently broadening legacy allows', () => {
    const db = fixtureDb();
    db.exec(upSql);
    const rows = db.prepare(
      'SELECT tool_key, decision, project_path, state FROM tool_access_rules ORDER BY tool_key, project_path',
    ).all();
    expect(rows).toEqual([
      { tool_key: 'builtin::Bash', decision: 'allow', project_path: '__global__', state: 'disabled' },
      { tool_key: 'mcp__github__admin', decision: 'block', project_path: '/project', state: 'active' },
      { tool_key: 'mcp__github__delete', decision: 'block', project_path: '__global__', state: 'active' },
      { tool_key: 'mcp__github__read', decision: 'allow', project_path: '__global__', state: 'active' },
      { tool_key: 'mcp__github__write', decision: 'allow', project_path: '/project', state: 'disabled' },
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM tool_access_rules WHERE tool_key LIKE ?').get('%search%')).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM tool_access_rules WHERE tool_key = ?').get('builtin::Read')).toEqual({ n: 0 });
  });

  it('supports pending-to-active request state and enforces one rule per scope', () => {
    const db = fixtureDb();
    db.exec(upSql);
    db.prepare(
      "INSERT INTO tool_access_rules (tool_key,decision,scope_kind,project_path,state,request_id) VALUES (?,?,?,?,?,?)",
    ).run('builtin::Write', 'allow', 'project', '/project', 'pending', 'request-1');
    db.prepare("UPDATE tool_access_rules SET state='active' WHERE request_id=?").run('request-1');
    expect(db.prepare('SELECT state FROM tool_access_rules WHERE request_id=?').get('request-1')).toEqual({ state: 'active' });
    expect(() => db.prepare(
      "INSERT INTO tool_access_rules (tool_key,decision,scope_kind,project_path,state) VALUES (?,?,?,?,?)",
    ).run('builtin::Write', 'block', 'project', '/project', 'active')).toThrow();
  });

  it('indexes the active project/global snapshot hot path', () => {
    const db = fixtureDb();
    db.exec(upSql);
    const plan = db.prepare(
      "EXPLAIN QUERY PLAN SELECT tool_key, decision, scope_kind, project_path FROM tool_access_rules WHERE state='active' AND (project_path=? OR project_path='__global__') ORDER BY CASE WHEN project_path=? THEN 0 ELSE 1 END, tool_key",
    ).all('/project', '/project');
    expect(plan.map((row) => String(row.detail)).join('\n')).toContain(
      'idx_tool_access_effective_snapshot',
    );
  });
});
