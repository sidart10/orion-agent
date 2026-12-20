/**
 * Tests for PARA Context Hook — Contact Card Functions
 *
 * Covers:
 * 1. parseContactCard() — YAML-like content parsing
 * 2. formatContactCard() — entity formatting with truncation
 * 3. scanContacts() — directory scanning for .yaml contact files
 */

import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// Dynamic import to avoid module-level side effects interfering with test setup
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadModule(): Promise<Record<string, any>> {
  return await import('../../../src-tauri/sidecar/hooks/para-context-hook.mjs') as any;
}

describe('parseContactCard', () => {
  it('parses all fields from valid YAML', async () => {
    const mod = await loadModule();
    const card = mod.parseContactCard([
      'name: John Smith',
      'type: person',
      'email: john@example.com',
      'phone: 555-1234',
      'company: Acme Corp',
      'role: Engineer',
      'relationship: collaborator',
      'notes: Key technical contact',
      'updated_at: 2026-01-15',
      'tags:',
      '  - work',
      '  - engineering',
      'projects:',
      '  - project-alpha',
    ].join('\n'));

    expect(card.name).toBe('John Smith');
    expect(card.type).toBe('person');
    expect(card.email).toBe('john@example.com');
    expect(card.phone).toBe('555-1234');
    expect(card.company).toBe('Acme Corp');
    expect(card.role).toBe('Engineer');
    expect(card.relationship).toBe('collaborator');
    expect(card.notes).toBe('Key technical contact');
    expect(card.updated_at).toBe('2026-01-15');
    expect(card.tags).toEqual(['work', 'engineering']);
    expect(card.projects).toEqual(['project-alpha']);
  });

  it('handles quoted values with colons', async () => {
    const mod = await loadModule();
    const card = mod.parseContactCard('name: "User: Admin"\nemail: "test:admin@test.com"');
    expect(card.name).toBe('User: Admin');
    expect(card.email).toBe('test:admin@test.com');
  });

  it('returns null name for empty content', async () => {
    const mod = await loadModule();
    const card = mod.parseContactCard('');
    expect(card.name).toBeNull();
  });
});

describe('formatContactCard', () => {
  it('only includes non-null fields', async () => {
    const mod = await loadModule();
    const result = mod.formatContactCard({
      _card: {
        name: 'Jane',
        company: 'BigCo',
        email: null,
        phone: null,
        role: null,
        relationship: null,
        notes: null,
        projects: [],
        tags: [],
      },
    });
    expect(result).toContain('Contact: Jane');
    expect(result).toContain('Company: BigCo');
    expect(result).not.toContain('Email:');
    expect(result).not.toContain('Phone:');
  });

  it('truncates at 800 chars', async () => {
    const mod = await loadModule();
    const result = mod.formatContactCard({
      _card: {
        name: 'A',
        notes: 'x'.repeat(1000),
        company: null,
        email: null,
        phone: null,
        role: null,
        relationship: null,
        projects: [],
        tags: [],
      },
    });
    // Result should be truncated (800 chars + \n...)
    expect(result!.length).toBeLessThanOrEqual(805);
    expect(result).toContain('...');
  });

  it('returns null when _card is missing', async () => {
    const mod = await loadModule();
    const result = mod.formatContactCard({});
    expect(result).toBeNull();
  });
});

describe('scanContacts', () => {
  const tmpBase = join(tmpdir(), `contacts-test-${process.pid}`);

  afterEach(() => {
    try {
      rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      /* ok */
    }
  });

  it('contact keywords include name, company, relationship, tags', async () => {
    const contactsDir = join(tmpBase, 'contacts');
    mkdirSync(contactsDir, { recursive: true });
    writeFileSync(
      join(contactsDir, 'jane.yaml'),
      ['name: Jane Doe', 'company: TechCorp', 'relationship: mentor', 'tags:', '  - leadership'].join('\n'),
    );

    const mod = await loadModule();
    const items = mod.scanContacts(contactsDir);
    expect(items).toHaveLength(1);
    expect(items[0].type).toBe('contact');
    expect(items[0].keywords).toContain('jane');
    expect(items[0].keywords).toContain('techcorp');
    expect(items[0].keywords).toContain('mentor');
    expect(items[0].keywords).toContain('leadership');
  });

  it('returns contacts with updatedAt for ranking by updated_at DESC', async () => {
    const contactsDir = join(tmpBase, 'contacts2');
    mkdirSync(contactsDir, { recursive: true });
    writeFileSync(join(contactsDir, 'a.yaml'), 'name: Alpha\nupdated_at: 2026-01-01');
    writeFileSync(join(contactsDir, 'b.yaml'), 'name: Beta\nupdated_at: 2026-03-01');
    writeFileSync(join(contactsDir, 'c.yaml'), 'name: Charlie\nupdated_at: 2026-02-01');

    const mod = await loadModule();
    const items = mod.scanContacts(contactsDir);
    expect(items).toHaveLength(3);
    // Sort by updated_at DESC for injection priority
    const sorted = [...items].sort((a: { updatedAt: string | null }, b: { updatedAt: string | null }) => {
      const aDate = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const bDate = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return bDate - aDate;
    });
    expect(sorted[0].name).toBe('Beta');
    expect(sorted[1].name).toBe('Charlie');
  });

  it('empty/missing contacts dir handled gracefully', async () => {
    const mod = await loadModule();
    const items = mod.scanContacts('/tmp/__nonexistent_contacts_dir__');
    expect(items).toEqual([]);
  });

  it('malformed YAML files skipped without crashing', async () => {
    const contactsDir = join(tmpBase, 'contacts3');
    mkdirSync(contactsDir, { recursive: true });
    writeFileSync(join(contactsDir, 'bad.yaml'), '{{{{not yaml at all}}}}');
    writeFileSync(join(contactsDir, 'good.yaml'), 'name: Good Person');

    const mod = await loadModule();
    const items = mod.scanContacts(contactsDir);
    // bad.yaml has no parseable name field via parseContactCard regex, so it's skipped
    // good.yaml should parse fine
    const names = items.map((i: { name: string }) => i.name);
    expect(names).toContain('Good Person');
    // bad.yaml either skipped (no name) or has a name=null → filtered out
    expect(names).not.toContain(null);
  });
});
