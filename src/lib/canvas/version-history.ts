/**
 * Version History Service
 *
 * Manages page version snapshots stored in SQLite.
 * SHA-256 content hashing prevents duplicate saves.
 * Auto-saves pruned at 90 days, manual saves at 365 days.
 *
 * @see src/db/schema/pageVersions.ts for table definition
 */

import { db } from '@/db/client'
import { generateId } from '@/db/schema/id-generator'
import type { PageVersion } from '@/db/schema/pageVersions'

// ─── Constants ───────────────────────────────────────────────────────────────

/** Auto-save retention: 90 days in milliseconds */
const AUTO_SAVE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

/** Manual save retention: 365 days in milliseconds */
const MANUAL_SAVE_RETENTION_MS = 365 * 24 * 60 * 60 * 1000

/** Default number of versions to list */
const DEFAULT_LIST_LIMIT = 50

// ─── SQL Statements ──────────────────────────────────────────────────────────

const INSERT_SQL = `
  INSERT INTO page_versions (
    id, entity_id, entity_type, content_hash, content, label, created_at, is_manual
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`.trim()

const SELECT_BY_ENTITY_SQL = `
  SELECT * FROM page_versions
  WHERE entity_id = ?
  ORDER BY created_at DESC
  LIMIT ?
`.trim()

const SELECT_BY_ID_SQL = `
  SELECT * FROM page_versions
  WHERE id = ?
  LIMIT 1
`.trim()

const SELECT_LATEST_HASH_SQL = `
  SELECT content_hash FROM page_versions
  WHERE entity_id = ?
  ORDER BY created_at DESC
  LIMIT 1
`.trim()

const PRUNE_AUTO_SQL = `
  DELETE FROM page_versions
  WHERE is_manual = 0 AND created_at < ?
`.trim()

const PRUNE_MANUAL_SQL = `
  DELETE FROM page_versions
  WHERE is_manual = 1 AND created_at < ?
`.trim()

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Compute SHA-256 hash of content string.
 * Uses Web Crypto API (available in both browser and Tauri contexts).
 */
async function hashContent(content: string): Promise<string> {
  const encoder = new TextEncoder()
  const data = encoder.encode(content)
  const hashBuffer = await crypto.subtle.digest('SHA-256', data)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('')
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Save a version snapshot of a page.
 * Skips the save if content hash matches the latest version (dedup).
 *
 * @returns The new version ID, or null if skipped (content unchanged)
 */
export async function saveVersion(
  entityId: string,
  entityType: string,
  content: string,
  label?: string,
  isManual?: boolean,
): Promise<string | null> {
  const contentHash = await hashContent(content)

  // Dedup: skip if content matches latest version for this entity
  const latest = await db.select<{ contentHash: string }>(
    SELECT_LATEST_HASH_SQL,
    [entityId],
  )
  if (latest.length > 0 && latest[0].contentHash === contentHash) {
    return null
  }

  const id = generateId('pageVersion')
  const now = Date.now()

  await db.execute(INSERT_SQL, [
    id,
    entityId,
    entityType,
    contentHash,
    content,
    label ?? null,
    now,
    isManual ? 1 : 0,
  ])

  return id
}

/**
 * List version history for an entity, ordered by most recent first.
 *
 * Returns versions without the full content field for performance.
 * Use getVersion() to load the full content of a specific version.
 */
export async function listVersions(
  entityId: string,
  limit: number = DEFAULT_LIST_LIMIT,
): Promise<Omit<PageVersion, 'content'>[]> {
  const rows = await db.select<PageVersion>(
    SELECT_BY_ENTITY_SQL,
    [entityId, limit],
  )
  // Strip content from list results to reduce memory
  return rows.map(({ content: _, ...rest }) => rest)
}

/**
 * Get a single version by ID, including full content.
 */
export async function getVersion(
  versionId: string,
): Promise<PageVersion | null> {
  const rows = await db.select<PageVersion>(
    SELECT_BY_ID_SQL,
    [versionId],
  )
  return rows.length > 0 ? rows[0] : null
}

/**
 * Load version content for restore.
 * Returns the full content string for the caller to apply to the editor.
 */
export async function restoreVersion(
  versionId: string,
): Promise<string | null> {
  const version = await getVersion(versionId)
  return version?.content ?? null
}

/**
 * Prune old versions based on retention policies:
 * - Auto-saves: deleted after 90 days
 * - Manual saves: deleted after 365 days
 */
export async function pruneOldVersions(): Promise<void> {
  const now = Date.now()
  const autoThreshold = now - AUTO_SAVE_RETENTION_MS
  const manualThreshold = now - MANUAL_SAVE_RETENTION_MS

  await db.execute(PRUNE_AUTO_SQL, [autoThreshold])
  await db.execute(PRUNE_MANUAL_SQL, [manualThreshold])
}
