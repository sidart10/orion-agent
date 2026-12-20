/**
 * Canvas Artifact Persistence Layer
 * Phase 6a: Artifacts Backend + MCP Tools
 *
 * CRUD operations for canvas_artifacts table.
 * Uses raw SQL via OrionDatabase (tauri-plugin-sql) -- Drizzle is schema-only
 * in this codebase since the query builder requires better-sqlite3 (Node-only)
 * but Tauri runs in browser context.
 *
 * @see src/db/schema/canvasArtifacts.ts for table definition
 */

import { db } from '@/db/client'
import { generateId } from '@/db/schema/id-generator'
import type { CanvasArtifact } from '@/db/schema/canvasArtifacts'

// ─── SQL Statements ──────────────────────────────────────────────────────────

const INSERT_SQL = `
  INSERT INTO canvas_artifacts (
    id, name, description, spec, thumbnail, tags,
    project_id, source_conversation_id, is_archived, created_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
`.trim()

const SELECT_ALL_SQL = `
  SELECT * FROM canvas_artifacts
  WHERE is_archived = 0
  ORDER BY created_at DESC
`.trim()

const SELECT_BY_PROJECT_SQL = `
  SELECT * FROM canvas_artifacts
  WHERE is_archived = 0 AND project_id = ?
  ORDER BY updated_at DESC
`.trim()

const SELECT_BY_ID_SQL = `
  SELECT * FROM canvas_artifacts WHERE id = ?
`.trim()

const SEARCH_SQL = `
  SELECT * FROM canvas_artifacts
  WHERE is_archived = 0
  AND (name LIKE ? OR tags LIKE ? OR description LIKE ?)
  ORDER BY created_at DESC
`.trim()

// UPDATE_SQL is now built dynamically in updateArtifact() to support partial updates

const FIND_BY_CONVERSATION_SQL = `
  SELECT id FROM canvas_artifacts
  WHERE source_conversation_id = ? AND is_archived = 0
  LIMIT 1
`.trim()

const UPDATE_SPEC_SQL = `
  UPDATE canvas_artifacts SET name = ?, spec = ?, updated_at = ? WHERE id = ?
`.trim()

const UPDATE_PROJECT_SQL = `
  UPDATE canvas_artifacts SET project_id = ?, updated_at = ? WHERE id = ?
`.trim()

const ARCHIVE_SQL = `
  UPDATE canvas_artifacts SET is_archived = 1, updated_at = ? WHERE id = ?
`.trim()

const DELETE_SQL = `
  DELETE FROM canvas_artifacts WHERE id = ?
`.trim()

// ─── CRUD Operations ─────────────────────────────────────────────────────────

/**
 * Save or update a canvas artifact.
 * If an artifact already exists for this conversation, updates its spec.
 * Otherwise creates a new artifact.
 * Returns the artifact ID.
 */
export async function saveArtifact(data: {
  name: string
  description?: string
  spec: string
  thumbnail?: string
  tags?: string
  projectId?: string
  sourceConversationId?: string
}): Promise<string> {
  // Upsert: if an artifact already exists for this conversation, update it
  if (data.sourceConversationId) {
    const existing = await db.select<{ id: string }>(
      FIND_BY_CONVERSATION_SQL,
      [data.sourceConversationId]
    )
    if (existing.length > 0) {
      const now = new Date().toISOString()
      await db.execute(UPDATE_SPEC_SQL, [data.name, data.spec, now, existing[0].id])
      return existing[0].id
    }
  }

  const id = generateId('artifact')
  const now = new Date().toISOString()
  await db.execute(INSERT_SQL, [
    id,
    data.name,
    data.description ?? null,
    data.spec,
    data.thumbnail ?? null,
    data.tags ?? null,
    data.projectId ?? null,
    data.sourceConversationId ?? null,
    now,
    now,
  ])
  return id
}

/**
 * List non-archived artifacts.
 * When projectId is provided, returns only that project's artifacts.
 * Otherwise returns all global (non-archived) artifacts.
 */
export async function listArtifacts(projectId?: string): Promise<CanvasArtifact[]> {
  if (projectId) {
    return db.select<CanvasArtifact>(SELECT_BY_PROJECT_SQL, [projectId])
  }
  return db.select<CanvasArtifact>(SELECT_ALL_SQL)
}

/**
 * Get a single artifact by ID.
 * Returns null if not found.
 */
export async function getArtifact(id: string): Promise<CanvasArtifact | null> {
  const rows = await db.select<CanvasArtifact>(SELECT_BY_ID_SQL, [id])
  return rows[0] ?? null
}

/**
 * Search artifacts by name, tags, or description (case-insensitive LIKE).
 * Only returns non-archived artifacts.
 */
export async function searchArtifacts(query: string): Promise<CanvasArtifact[]> {
  const pattern = `%${query}%`
  return db.select<CanvasArtifact>(SEARCH_SQL, [pattern, pattern, pattern])
}

/**
 * Partially update an artifact's name, description, and/or tags.
 * Only columns with provided values are updated — omitted fields are untouched.
 * Automatically bumps updated_at.
 */
export async function updateArtifact(
  id: string,
  data: { name?: string; description?: string; tags?: string; projectId?: string | null }
): Promise<void> {
  const setClauses: string[] = []
  const values: unknown[] = []

  if (data.name !== undefined) { setClauses.push('name = ?'); values.push(data.name) }
  if (data.description !== undefined) { setClauses.push('description = ?'); values.push(data.description) }
  if (data.tags !== undefined) { setClauses.push('tags = ?'); values.push(data.tags) }
  if (data.projectId !== undefined) { setClauses.push('project_id = ?'); values.push(data.projectId) }

  if (setClauses.length === 0) return

  const now = new Date().toISOString()
  setClauses.push('updated_at = ?')
  values.push(now, id)

  await db.execute(
    `UPDATE canvas_artifacts SET ${setClauses.join(', ')} WHERE id = ?`,
    values
  )
}

/**
 * Update the project association for an artifact.
 * Pass null to unassign from any project.
 */
export async function updateArtifactProject(
  id: string,
  projectId: string | null,
): Promise<void> {
  const now = new Date().toISOString()
  await db.execute(UPDATE_PROJECT_SQL, [projectId, now, id])
}

/**
 * Archive an artifact (soft-delete).
 * Sets is_archived = 1 and updates updated_at.
 */
export async function archiveArtifact(id: string): Promise<void> {
  const now = new Date().toISOString()
  await db.execute(ARCHIVE_SQL, [now, id])
}

/**
 * Permanently delete an artifact.
 */
export async function deleteArtifact(id: string): Promise<void> {
  await db.execute(DELETE_SQL, [id])
}
