/**
 * Tests for cli/lib/para-db.mjs :: listContacts (Phase 8 R10).
 *
 * para_contacts is created LAZILY by capture-contact, so listContacts must treat
 * a missing table as "no contacts yet", not an error. Real in-memory SQLite,
 * dynamic .mjs import (ESM mocking is unreliable on .mjs).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createRequire } from 'module';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const _require = createRequire(import.meta.url);
const { DatabaseSync } = _require('node:sqlite');

let mod: any;
let capture: any;
beforeAll(async () => {
  mod = await import('../../../../../src-tauri/sidecar/cli/lib/para-db.mjs');
  capture = await import('../../../../../src-tauri/sidecar/cli/lib/para-capture.mjs');
});

function dbWithContacts(): any {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE para_contacts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'person',
    email TEXT, relationship TEXT, path TEXT NOT NULL, metadata TEXT,
    created_at TEXT, updated_at TEXT, file_mtime INTEGER, synced_at TEXT
  )`);
  const ins = db.prepare(`INSERT INTO para_contacts (id, name, type, email, relationship, path) VALUES (?, ?, ?, ?, ?, ?)`);
  ins.run('c2', 'Sarah Chen', 'person', 'sarah@example.com', 'colleague', '/v/Resources/contacts/sarah-chen.yaml');
  ins.run('c1', 'Alex Kim', 'person', null, 'friend', '/v/Resources/contacts/alex-kim.yaml');
  return db;
}

describe('listContacts', () => {
  it('returns contact rows ordered by name', () => {
    const db = dbWithContacts();
    const { contacts, count } = mod.listContacts(db);
    expect(count).toBe(2);
    expect(contacts.map((c: any) => c.name)).toEqual(['Alex Kim', 'Sarah Chen']);
    expect(contacts[1].email).toBe('sarah@example.com');
    db.close();
  });

  it('treats a missing para_contacts table as no contacts (not an error)', () => {
    const db = new DatabaseSync(':memory:'); // no para_contacts table
    expect(() => mod.listContacts(db)).not.toThrow();
    expect(mod.listContacts(db)).toEqual({ contacts: [], count: 0 });
    db.close();
  });

  it('applies the limit', () => {
    const db = dbWithContacts();
    const { contacts, count } = mod.listContacts(db, { limit: 1 });
    expect(count).toBe(1);
    expect(contacts[0].name).toBe('Alex Kim');
    db.close();
  });

  // R10 regression: a contact UPDATE must REPLACE the existing row (reuse its id)
  // and MERGE columns — never mint a new id (which created duplicate rows) or null
  // fields absent from a partial update. The contact-maintenance skill's dedup
  // depends on one row per person.
  it('capture-contact update reuses the row and merges (no duplicate, no field loss)', () => {
    const vaultRoot = mkdtempSync(join(tmpdir(), 'contact-merge-'));
    const db = new DatabaseSync(':memory:');
    try {
      capture.captureContact(db, { vaultRoot, name: 'Sarah Chen', details: { email: 'sarah@example.com', role: 'PM' } });
      capture.captureContact(db, { vaultRoot, name: 'Sarah Chen', details: { phone: '+1-555-0100' } });

      const { contacts, count } = mod.listContacts(db);
      expect(count).toBe(1); // not 2 — the update replaced, not duplicated
      const row = contacts[0];
      expect(row.email).toBe('sarah@example.com'); // partial update didn't null it
      const meta = JSON.parse(row.metadata);
      expect(meta).toMatchObject({ email: 'sarah@example.com', role: 'PM', phone: '+1-555-0100' });

      // The YAML card is also merged (truth source).
      const card = readFileSync(join(vaultRoot, 'Resources', 'contacts', 'sarah-chen.yaml'), 'utf8');
      expect(card).toContain('email: sarah@example.com');
      expect(card).toContain('phone:');
    } finally {
      db.close();
      rmSync(vaultRoot, { recursive: true, force: true });
    }
  });
});
