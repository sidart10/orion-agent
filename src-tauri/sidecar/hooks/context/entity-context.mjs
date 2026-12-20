/**
 * Entity context functions for the para-context-hook.
 *
 * Handles CLAUDE.md loading, contact card parsing, inbox scanning,
 * and contact formatting.
 */

import { readdirSync, readFileSync, existsSync } from 'fs';
import { join, basename } from 'path';
import { homedir } from 'os';
import {
  ORION_DIR,
  MAX_ENTITY_CONTEXT_CHARS,
  MAX_CONTACT_CONTEXT_CHARS,
  MIN_KEYWORD_LENGTH,
} from './constants.mjs';

// Re-use extractKeywords from para-snapshot (imported by the orchestrator).
// To avoid circular deps, we accept it as a parameter where needed.

/**
 * Load an entity's CLAUDE.md for context injection.
 * Returns trimmed content or null if missing/empty.
 * @param {string} entityPath
 * @returns {string|null}
 */
export function loadEntityClaudeMd(entityPath) {
  const resolved = entityPath.startsWith('~')
    ? entityPath.replace(/^~/, homedir())
    : entityPath;
  const claudePath = join(resolved, 'CLAUDE.md');
  try {
    if (!existsSync(claudePath)) return null;
    let content = readFileSync(claudePath, 'utf-8').trim();
    if (!content) return null;
    if (content.length > MAX_ENTITY_CONTEXT_CHARS) {
      const truncated = content.substring(0, MAX_ENTITY_CONTEXT_CHARS);
      const lastNl = truncated.lastIndexOf('\n');
      content = (lastNl > 0 ? truncated.substring(0, lastNl) : truncated) + '\n...';
    }
    return content;
  } catch {
    return null;
  }
}

/**
 * Scan Inbox/ and return items as entities.
 * @param {string} dir
 * @param {(name: string, slug: string|null, tags: string[]|null) => string[]} extractKeywords
 * @returns {Array<object>}
 */
export function scanInbox(dir, extractKeywords) {
  const items = [];
  try {
    const files = readdirSync(dir).filter(f => !f.startsWith('.'));
    for (const f of files) {
      const name = basename(f, '.md').replace(/[-_]/g, ' ');
      items.push({
        type: 'inbox',
        name,
        slug: f,
        path: join(ORION_DIR, 'Inbox', f),
        status: 'unprocessed',
        priority: null,
        deadline: null,
        updatedAt: null,
        keywords: extractKeywords(name, null, null),
      });
    }
  } catch {
    // Directory missing
  }
  return items;
}

/**
 * Parse contact YAML without a YAML parser.
 * Handles quoted values with colons, strips inline comments.
 * @param {string} content
 * @returns {object}
 */
export function parseContactCard(content) {
  const field = (name) => {
    const quoted = content.match(new RegExp(`^${name}:\\s*["'](.+?)["']`, 'm'));
    if (quoted) return quoted[1].trim();
    const unquoted = content.match(new RegExp(`^${name}:\\s*(.+?)(?:\\s+#.*)?$`, 'm'));
    if (unquoted) return unquoted[1].trim();
    return null;
  };
  const listField = (name) => {
    const items = [];
    const block = content.match(new RegExp(`^${name}:\\s*\\n((?:\\s+-\\s+.+\\n?)*)`, 'm'));
    if (block) {
      for (const line of block[1].split('\n')) {
        const m = line.match(/^\s+-\s+(.+)/);
        if (m) items.push(m[1].trim());
      }
    }
    return items;
  };
  return {
    name: field('name'), type: field('type'), email: field('email'),
    phone: field('phone'), company: field('company'), role: field('role'),
    relationship: field('relationship'), notes: field('notes'),
    updated_at: field('updated_at'),
    tags: listField('tags'), projects: listField('projects'),
  };
}

/**
 * Scan Resources/contacts/*.yaml -- parse cards for keyword matching.
 * @param {string} contactsDir
 * @param {(name: string, slug: string|null, tags: string[]|null) => string[]} extractKeywords
 * @returns {Array<object>}
 */
export function scanContacts(contactsDir, extractKeywords) {
  const items = [];
  try {
    const files = readdirSync(contactsDir)
      .filter(f => !f.startsWith('.') && !f.startsWith('_') && f.endsWith('.yaml'));
    for (const f of files) {
      try {
        const content = readFileSync(join(contactsDir, f), 'utf-8');
        const card = parseContactCard(content);
        if (!card || !card.name) continue;
        const kw = extractKeywords(card.name, null, card.tags || []);
        if (card.company) kw.push(card.company.toLowerCase());
        if (card.relationship) kw.push(card.relationship.toLowerCase());
        items.push({
          type: 'contact',
          name: card.name,
          slug: f,
          path: join(contactsDir, f),
          status: 'active',
          priority: null,
          deadline: null,
          updatedAt: card.updated_at || null,
          keywords: kw,
          _card: card,
        });
      } catch { /* skip unparseable */ }
    }
  } catch { /* dir missing */ }
  return items;
}

/**
 * Format a contact card for context injection.
 * @param {object} entity
 * @returns {string|null}
 */
export function formatContactCard(entity) {
  const c = entity._card;
  if (!c) return null;
  const lines = [`Contact: ${c.name}`];
  if (c.relationship) lines.push(`  Relationship: ${c.relationship}`);
  if (c.company) lines.push(`  Company: ${c.company}`);
  if (c.role) lines.push(`  Role: ${c.role}`);
  if (c.email) lines.push(`  Email: ${c.email}`);
  if (c.phone) lines.push(`  Phone: ${c.phone}`);
  if (c.notes) lines.push(`  Notes: ${c.notes}`);
  if (c.projects?.length) lines.push(`  Linked projects: ${c.projects.join(', ')}`);
  if (c.tags?.length) lines.push(`  Tags: ${c.tags.join(', ')}`);
  let result = lines.join('\n');
  if (result.length > MAX_CONTACT_CONTEXT_CHARS) {
    result = result.substring(0, MAX_CONTACT_CONTEXT_CHARS) + '\n...';
  }
  return result;
}
