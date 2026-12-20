/**
 * PARA Capture & Context CLI Operations
 *
 * Filesystem + DB write operations for PARA capture commands.
 * All functions accept explicit args (vaultRoot, db) — no env var reads.
 *
 * FS-only operations: captureDecision, updateContext, fileToEntity
 * FS + DB operations: captureContact, learnPreference
 */

import { join, dirname, resolve, sep, isAbsolute } from 'path';
import { existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync } from 'fs';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { createHash } from 'crypto';
import { toSlug, generateId } from '../../para/constants.mjs';
import { buildContactYaml } from '../../para/operations.mjs';
import { findEntityBySlugCli } from './para-entity.mjs';
import { storeChunk } from '../../lib/memory-store-shared.mjs';

// ---------------------------------------------------------------------------
// captureDecision — Pure filesystem, NO DB writes
// ---------------------------------------------------------------------------

/**
 * Capture a decision as a markdown file in Resources/decisions/.
 *
 * @param {{ vaultRoot: string, topic: string, content: string, context?: string }} opts
 * @returns {{ filename: string, path: string }}
 */
export function captureDecision({ vaultRoot, topic, content, context }) {
  if (!vaultRoot) throw new Error('Cannot capture decision: no active vault');

  const decisionsDir = join(vaultRoot, 'Resources', 'decisions');
  mkdirSync(decisionsDir, { recursive: true });

  const date = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
  const slug = toSlug(topic);
  const filename = `${date}-${slug}.md`;
  const filePath = join(decisionsDir, filename);

  // OKF typing (5.2c-c4): prepend a YAML frontmatter fence (`type: decision`),
  // matching the sidecar `operations.mjs::captureDecision`. Built via
  // stringifyYaml so a topic with special chars is escaped (a raw
  // `topic: ${topic}` would produce invalid YAML). Decisions have no strict code
  // reader, so the fence is safe; the body follows verbatim.
  const lines = [
    `---\n${stringifyYaml({ type: 'decision', topic, date })}---`,
    `# ${topic}`,
    '',
    `**Date:** ${date}`,
  ];
  if (context) {
    lines.push(`**Context:** ${context}`);
  }
  lines.push('', content, '');

  writeFileSync(filePath, lines.join('\n'), 'utf-8');

  return { filename, path: filePath };
}

// ---------------------------------------------------------------------------
// captureContact — FS + DB writes
// ---------------------------------------------------------------------------

/**
 * Capture or update a contact in Resources/contacts/.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ vaultRoot: string, name: string, details: Record<string, unknown> }} opts
 * @returns {{ slug: string, path: string, action: 'created'|'updated' }}
 */
export function captureContact(db, { vaultRoot, name, details }) {
  if (!vaultRoot) throw new Error('Cannot capture contact: no active vault');

  const contactsDir = join(vaultRoot, 'Resources', 'contacts');
  mkdirSync(contactsDir, { recursive: true });

  const slug = toSlug(name);
  const filePath = join(contactsDir, `${slug}.yaml`);
  const isUpdate = existsSync(filePath);

  // Build and write YAML
  const yaml = buildContactYaml(name, details, isUpdate ? filePath : null);
  writeFileSync(filePath, yaml, 'utf-8');

  // Ensure para_contacts table exists
  db.exec(`CREATE TABLE IF NOT EXISTS para_contacts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'person',
    email TEXT,
    relationship TEXT,
    path TEXT NOT NULL,
    metadata TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    file_mtime INTEGER,
    synced_at TEXT
  )`);

  // On update, REUSE the existing row (keyed by the stable file path) so the
  // INSERT OR REPLACE replaces it instead of minting a new id — a new id would
  // create a DUPLICATE para_contacts row for the same person, breaking dedup.
  // Also MERGE the typed columns + metadata so a partial update (e.g. just a
  // phone) doesn't null email/relationship the card still has. The YAML file is
  // already merged by buildContactYaml; this keeps the DB index consistent with it.
  let existingRow = null;
  try {
    existingRow = db
      .prepare('SELECT id, type, email, relationship, metadata, created_at FROM para_contacts WHERE path = ?')
      .get(filePath);
  } catch {
    /* table absent on a brand-new vault — treated as no existing row */
  }

  const id = existingRow?.id || generateId('contact_');
  const contactType = details.type || existingRow?.type || 'person';
  const email = details.email ?? existingRow?.email ?? null;
  const relationship = details.relationship ?? existingRow?.relationship ?? null;
  let mergedMeta = {};
  if (existingRow?.metadata) {
    try { mergedMeta = JSON.parse(existingRow.metadata); } catch { /* ignore */ }
  }
  mergedMeta = { ...mergedMeta, ...details };
  const metadataJson = JSON.stringify(mergedMeta);

  const stmt = db.prepare(`INSERT OR REPLACE INTO para_contacts
    (id, name, type, email, relationship, path, metadata, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), datetime('now'))`);
  stmt.run(id, name, contactType, email, relationship, filePath, metadataJson, existingRow?.created_at ?? null);

  return { slug, path: filePath, action: isUpdate ? 'updated' : 'created' };
}

// ---------------------------------------------------------------------------
// learnPreference — FS + DB writes (NULL embedding — cron picks up later)
// ---------------------------------------------------------------------------

/**
 * Learn a user preference — store in Resources/preferences.yaml and memory DB.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ vaultRoot: string, key: string, value: string, context?: string }} opts
 * @returns {{ key: string, value: string }}
 */
export function learnPreference(db, { vaultRoot, key, value, context }) {
  if (!vaultRoot) throw new Error('Cannot learn preference: no active vault');

  const resourcesDir = join(vaultRoot, 'Resources');
  mkdirSync(resourcesDir, { recursive: true });

  const prefsPath = join(resourcesDir, 'preferences.yaml');

  // Parse existing preferences or start fresh
  let prefs = {};
  if (existsSync(prefsPath)) {
    prefs = parseYaml(readFileSync(prefsPath, 'utf-8')) || {};
  }
  // OKF typing (5.2c-c4): each preference entry carries `type: 'preference'`,
  // matching the sidecar `operations.mjs::learnPreference`. The only readers of
  // preferences.yaml are the two learnPreference writers (which re-parse only to
  // merge), so the extra key is safe.
  prefs[key] = { type: 'preference', value, context: context || '', learned_at: new Date().toISOString() };
  writeFileSync(prefsPath, stringifyYaml(prefs), 'utf-8');

  // Insert into memory_chunks with NULL embedding — cron indexer generates embeddings later.
  // Delegates to lib/memory-store-shared.mjs (ELEPHANT-1 / M4 resolution).
  const chunkContent = `User preference: ${key} = ${value}${context ? ` (${context})` : ''}`;
  const hash = createHash('sha256').update(chunkContent).digest('hex');
  const chunkId = `chk_${hash.slice(0, 12)}`;

  storeChunk({
    db,
    id: chunkId,
    source: 'learning',
    path: prefsPath,
    text: chunkContent,
    hash,
    memoryType: 'USER_PREFERENCE',
    tags: `preference,${key}`,
    model: 'multilingual-e5-small',
  });

  return { key, value, path: prefsPath };
}

// ---------------------------------------------------------------------------
// updateContext — Pure filesystem, NO DB writes
// ---------------------------------------------------------------------------

/**
 * Append session learnings to an entity's CLAUDE.md.
 *
 * @param {{ vaultRoot: string, entitySlug: string, learnings: string }} opts
 * @returns {{ entitySlug: string, path: string }}
 */
export function updateContext({ vaultRoot, entitySlug, learnings }) {
  const { entityDir } = findEntityBySlugCli(entitySlug, vaultRoot);
  const claudeMdPath = join(entityDir, 'CLAUDE.md');

  const timestamp = new Date().toISOString().split('T')[0];
  const entry = `\n## Session Learnings (${timestamp})\n\n${learnings}\n`;

  if (existsSync(claudeMdPath)) {
    const existing = readFileSync(claudeMdPath, 'utf-8');
    writeFileSync(claudeMdPath, existing + entry, 'utf-8');
  } else {
    writeFileSync(claudeMdPath, `# ${entitySlug}\n${entry}`, 'utf-8');
  }

  return { entitySlug, path: claudeMdPath };
}

// ---------------------------------------------------------------------------
// fileToEntity — Pure filesystem, NO DB writes
// ---------------------------------------------------------------------------

/**
 * Write a file into an entity's directory.
 *
 * @param {{ vaultRoot: string, entitySlug: string, filename: string, content: string }} opts
 * @returns {{ path: string }}
 */
export function fileToEntity({ vaultRoot, entitySlug, filename, content }) {
  const { entityDir } = findEntityBySlugCli(entitySlug, vaultRoot);

  // SECURITY: Block absolute paths
  if (isAbsolute(filename)) {
    throw new Error('Path traversal blocked: filename must stay within entity directory');
  }

  const filePath = join(entityDir, filename);

  // Path containment check — block traversal attacks (e.g., ../../../etc/passwd)
  const resolved = resolve(filePath);
  const resolvedBase = resolve(entityDir);
  if (!resolved.startsWith(resolvedBase + sep) && resolved !== resolvedBase) {
    throw new Error('Path traversal blocked: filename must stay within entity directory');
  }

  // Create parent dirs if needed (e.g., notes/research.md)
  const parentDir = dirname(filePath);
  if (parentDir !== entityDir) {
    mkdirSync(parentDir, { recursive: true });
  }

  writeFileSync(filePath, content, 'utf-8');

  return { path: filePath };
}

// ---------------------------------------------------------------------------
// captureResource — the Phase-8 R2 capture sink (fetch + frontmatter + dedup)
//
// The ONE new capture primitive. Fetches a URL with Node `fetch` (IN-CLI, so
// BOTH engines reach it via Bash — WebFetch/exa/firecrawl are Claude-only),
// normalizes the body (HTML->markdown via readdown, PDF->text via unpdf, else
// raw), and writes a LIGHT typed resource file under Resources/<type>/<slug>.md
// with provenance frontmatter (title/source_url/captured_at/type/tags +
// content_hash). DEDUP is enforced HERE (the DB UNIQUE is on path only) on BOTH
// source_url AND content-hash by scanning existing capture frontmatter.
//
// Granularity (#9): this writes a LIGHT typed FILE, not a folder-entity with a
// para_resources DB row — that is `create-entity` (the promote-on-demand path).
//
// Reindex: the file is written to disk; the substrate reindexes on Rust's own
// writes only, so a CLI-written file needs a triggered reindex. The CLI has NO
// bridge to the in-process reindex queue (reindex_queue.rs is an mpsc channel
// reachable only from the long-running sidecar), so captureResource returns
// `needsReindex: true` to mark the seam — it does NOT silently claim the body is
// searchable yet. The capture SKILLS close the seam (R9) by calling the `reindex`
// MCP tool (which DOES have the invoke bridge) on the returned `path`.
// ---------------------------------------------------------------------------

/** Controlled resource sub-type vocabulary (mirrors create-resource SKILL.md). */
export const CAPTURE_RESOURCE_TYPES = ['bookmark', 'paper', 'transcript', 'note', 'collection'];

/** Infer a sub-type from the URL when the caller did not classify it. */
function inferResourceType(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    if (host === 'arxiv.org' || /\.pdf($|\?)/i.test(u.pathname)) return 'paper';
    if (host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com') return 'transcript';
    return 'bookmark';
  } catch {
    return 'bookmark';
  }
}

/** A human title from a URL when nothing better is available. */
function titleFromUrl(url) {
  try {
    const u = new URL(url);
    const tail = u.pathname.split('/').filter(Boolean).pop();
    if (tail) return decodeURIComponent(tail).replace(/[-_]+/g, ' ').replace(/\.[a-z0-9]+$/i, '').trim();
    return u.hostname.replace(/^www\./, '');
  } catch {
    return 'Captured resource';
  }
}

/** Pull a <title> out of raw HTML (best-effort). */
function titleFromHtml(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}

/** Pull the first `# heading` out of markdown (best-effort). */
function titleFromMarkdown(md) {
  const m = /^#\s+(.+)$/m.exec(md || '');
  return m ? m[1].trim() : null;
}

/** Split a leading `---` YAML fence from a file's body. */
function splitFence(text) {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) return { frontmatter: null, body: text };
  let frontmatter = null;
  try { frontmatter = parseYaml(m[1]); } catch { frontmatter = null; }
  return { frontmatter, body: m[2] };
}

/**
 * Scan the typed capture subdirs for existing resources' dedup keys.
 * @returns {Array<{ path: string, source_url: string|null, content_hash: string|null }>}
 */
function scanCapturedResources(vaultRoot) {
  const out = [];
  for (const t of CAPTURE_RESOURCE_TYPES) {
    const dir = join(vaultRoot, 'Resources', t);
    if (!existsSync(dir)) continue;
    let names = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith('.md')) continue;
      const p = join(dir, name);
      try {
        const { frontmatter } = splitFence(readFileSync(p, 'utf-8'));
        out.push({
          path: p,
          source_url: frontmatter?.source_url ?? null,
          content_hash: frontmatter?.content_hash ?? null,
        });
      } catch { /* skip unreadable */ }
    }
  }
  return out;
}

/**
 * Fetch a URL and normalize its body to markdown/text.
 * @returns {Promise<{ markdown: string, htmlTitle: string|null }>}
 */
async function fetchAndNormalize({ url, doFetch, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await doFetch(url, {
      headers: { 'user-agent': 'OrionResourceCapture/1.0 (+https://orion.app)' },
      signal: controller.signal,
    });
  } catch (err) {
    throw new Error(`Fetch failed for ${url}: ${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
  if (!res || res.ok === false) {
    throw new Error(`Fetch failed for ${url}: HTTP ${res?.status ?? '?'}`);
  }

  const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();
  const isPdf = contentType.includes('application/pdf') || /\.pdf($|\?)/i.test(url);
  const isHtml = contentType.includes('text/html') || contentType.includes('xhtml');

  if (isPdf) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    const { extractText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(bytes);
    const { text } = await extractText(pdf, { mergePages: true });
    return { markdown: typeof text === 'string' ? text : String(text ?? ''), htmlTitle: null };
  }
  if (isHtml) {
    const html = await res.text();
    const htmlTitle = titleFromHtml(html);
    const { readdown } = await import('readdown');
    const r = readdown(html);
    return { markdown: (r && r.markdown) ? r.markdown : '', htmlTitle };
  }
  return { markdown: await res.text(), htmlTitle: null };
}

/**
 * Capture a URL into a typed, deduped, provenanced resource file.
 *
 * @param {object} opts
 * @param {string} opts.vaultRoot
 * @param {string} opts.url
 * @param {string} [opts.type]  - controlled sub-type; inferred from the URL when omitted
 * @param {string|string[]} [opts.tags]
 * @param {string} [opts.title]
 * @param {Function} [opts.fetchImpl] - injectable fetch (defaults to global fetch; tests pass a fake)
 * @param {number} [opts.timeoutMs]
 * @param {() => Date} [opts.now]
 * @returns {Promise<object>} { deduped, path, slug, resourceType, title, sourceUrl, contentHash, capturedAt?, reason?, needsReindex? }
 */
export async function captureResource({ vaultRoot, url, type, tags, title, fetchImpl, timeoutMs = 15000, now = () => new Date() }) {
  if (!vaultRoot) throw new Error('Cannot capture resource: no active vault. Sign in first.');
  if (!url || typeof url !== 'string') throw new Error('capture-resource requires --url');

  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('No fetch implementation available for capture-resource');

  // 1-2. Fetch + normalize.
  const { markdown, htmlTitle } = await fetchAndNormalize({ url, doFetch, timeoutMs });

  // 3. Content hash (the second dedup key).
  const contentHash = createHash('sha256').update(markdown).digest('hex');

  // 4. Type + title + slug.
  const resourceType = type && CAPTURE_RESOURCE_TYPES.includes(type) ? type : inferResourceType(url);
  const finalTitle = (title && title.trim()) || htmlTitle || titleFromMarkdown(markdown) || titleFromUrl(url);
  const slug = toSlug(finalTitle);
  if (!slug) throw new Error('Could not derive a slug from the resource title');

  // 5. DEDUP guard — source_url OR content_hash already captured.
  const existing = scanCapturedResources(vaultRoot);
  const dup = existing.find(
    (e) => (e.source_url && e.source_url === url) || (e.content_hash && e.content_hash === contentHash),
  );
  if (dup) {
    return {
      deduped: true,
      path: dup.path,
      slug,
      resourceType,
      title: finalTitle,
      sourceUrl: url,
      contentHash,
      reason: dup.source_url === url ? 'source_url' : 'content_hash',
    };
  }

  // 6. Typed-subdir write with a path-traversal guard (mirrors fileToEntity).
  const typeDir = join(vaultRoot, 'Resources', resourceType);
  let filePath = join(typeDir, `${slug}.md`);
  const resolvedBase = resolve(typeDir);
  if (!resolve(filePath).startsWith(resolvedBase + sep)) {
    throw new Error('Path traversal blocked: resource slug must stay within its type directory');
  }
  mkdirSync(typeDir, { recursive: true });
  // A same-slug-but-different-content collision is a genuinely different
  // resource (dedup already cleared url + hash) — suffix it instead of clobbering.
  if (existsSync(filePath)) {
    filePath = join(typeDir, `${slug}-${contentHash.slice(0, 8)}.md`);
  }

  const capturedAt = now().toISOString();
  const tagStr = Array.isArray(tags) ? tags.join(',') : (tags || '');
  const frontmatter = {
    type: 'resource',
    resource_type: resourceType,
    title: finalTitle,
    source_url: url,
    captured_at: capturedAt,
    content_hash: contentHash,
  };
  if (tagStr) frontmatter.tags = tagStr;

  // Only prepend a title heading when the normalized body doesn't already lead
  // with an h1 (readdown often emits the page's own <h1>) — avoids a duplicate.
  const heading = /^\s*#\s+/.test(markdown) ? '' : `# ${finalTitle}\n\n`;
  const fileContent = `---\n${stringifyYaml(frontmatter)}---\n\n${heading}${markdown}\n`;
  writeFileSync(filePath, fileContent, 'utf-8');

  // 7. Reindex seam — R9 owns the actual trigger; the file is durable on disk.
  return {
    deduped: false,
    path: filePath,
    slug,
    resourceType,
    title: finalTitle,
    sourceUrl: url,
    contentHash,
    capturedAt,
    needsReindex: true,
  };
}

// ---------------------------------------------------------------------------
// distillResource — the Phase-8 R8 distill write primitive (deterministic)
//
// The distill SKILL proposes the essence + key points + tags (the MINIMUM-AI
// stage — the user accepts/edits; the click is the thinking). This verb does the
// deterministic WRITE: it merges the distillation INTO the resource file so it
// lives beside the source and is searchable —
//   - frontmatter: `summary` (essence), merged `tags`, `distilled_at`
//   - body: a sentinel-delimited `## Distilled` section (essence + key points),
//     IDEMPOTENTLY replaced on re-distill (never appended twice).
// Scoped to files under Resources/ (traversal-guarded). No DB row, no new table.
// ---------------------------------------------------------------------------

const DISTILL_OPEN = '<!-- orion:distilled -->';
const DISTILL_CLOSE = '<!-- /orion:distilled -->';

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Merge a proposed distillation into a resource file.
 *
 * @param {object} opts
 * @param {string} opts.vaultRoot
 * @param {string} opts.path - the resource file (absolute, or relative to vaultRoot); MUST be under Resources/
 * @param {string} opts.summary - the essence (required)
 * @param {string|string[]} [opts.keyPoints] - `|`-delimited string or array
 * @param {string|string[]} [opts.tags] - comma string or array; merged with existing
 * @param {() => Date} [opts.now]
 * @returns {{ path: string, distilledAt: string, tags: string, keyPointCount: number }}
 */
export function distillResource({ vaultRoot, path, summary, keyPoints, tags, now = () => new Date() }) {
  if (!vaultRoot) throw new Error('Cannot distill: no active vault. Sign in first.');
  if (!path) throw new Error('distill-resource requires --path');
  if (!summary || !String(summary).trim()) throw new Error('distill-resource requires a non-empty --summary');

  const targetPath = isAbsolute(path) ? path : join(vaultRoot, path);
  const resolved = resolve(targetPath);
  const resourcesBase = resolve(join(vaultRoot, 'Resources'));
  if (resolved !== resourcesBase && !resolved.startsWith(resourcesBase + sep)) {
    throw new Error('distill-resource: path must be a file under Resources/');
  }
  if (!existsSync(resolved)) throw new Error(`distill-resource: file not found: ${resolved}`);

  const raw = readFileSync(resolved, 'utf-8');
  const { frontmatter, body } = splitFence(raw);
  const fm = frontmatter && typeof frontmatter === 'object' ? { ...frontmatter } : {};

  // Merge tags (existing comma-string + new), dedup, preserve order.
  const existingTags = typeof fm.tags === 'string' ? fm.tags.split(',').map((t) => t.trim()).filter(Boolean) : [];
  const incomingTags = (Array.isArray(tags) ? tags : tags ? String(tags).split(',') : []).map((t) => t.trim()).filter(Boolean);
  const mergedTags = [...new Set([...existingTags, ...incomingTags])];
  if (mergedTags.length) fm.tags = mergedTags.join(',');

  const essence = String(summary).trim();
  fm.summary = essence;
  fm.distilled_at = now().toISOString();

  const points = (Array.isArray(keyPoints) ? keyPoints : keyPoints ? String(keyPoints).split('|') : [])
    .map((p) => p.trim())
    .filter(Boolean);

  const sectionInner = [
    '## Distilled',
    '',
    essence,
    ...(points.length ? ['', '**Key points:**', '', ...points.map((p) => `- ${p}`)] : []),
  ].join('\n');
  const block = `${DISTILL_OPEN}\n${sectionInner}\n${DISTILL_CLOSE}`;

  // Idempotent: replace an existing sentinel-delimited block, else append one.
  const blockRe = new RegExp(`${escapeRegExp(DISTILL_OPEN)}[\\s\\S]*?${escapeRegExp(DISTILL_CLOSE)}`);
  let bodyText = body.replace(/\s+$/, '');
  if (blockRe.test(bodyText)) {
    bodyText = bodyText.replace(blockRe, block);
  } else {
    bodyText = (bodyText ? bodyText + '\n\n' : '') + block;
  }

  const out = `---\n${stringifyYaml(fm)}---\n\n${bodyText}\n`;
  writeFileSync(resolved, out, 'utf-8');

  return { path: resolved, distilledAt: fm.distilled_at, tags: fm.tags || '', keyPointCount: points.length };
}
