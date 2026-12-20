/**
 * Session IPC Functions
 * Phases 3+4: Session Query Commands
 *
 * Frontend functions for querying sessions via Tauri IPC.
 * Phase 3: Query sessions by project
 * Phase 4: Get project session counts
 */

import { invoke } from '@tauri-apps/api/core'
import type { SessionMetadata } from '@/stores/sessionStore'
import { logger } from '@/lib/logger'

// =============================================================================
// Types
// =============================================================================

/**
 * Project session count for sidebar display
 * Phase 4: Get session counts grouped by project
 */
export interface ProjectSessionCount {
  projectId: string
  sessionCount: number
}

// =============================================================================
// IMPL-009 (WFS-harness-grade-continuity-2026-05-27): structured continuity
// payload carried alongside the existing context summary string.
//
// The Rust serde struct `ContinuitySnapshot` (src-tauri/src/sidecar/events.rs)
// uses #[serde(rename_all = "camelCase")] and skips empty/None fields on
// serialize, so every field below is optional from the TS side. Entry shapes
// match the JS continuity schema (src-tauri/sidecar/continuity/schema.mjs)
// after IMPL-001 + IMPL-007 normalization.
//
// Structured UI rendering of these fields is gated on a future task
// (post-mockup-approval). Today, the only consumer is the harness validation
// script (IMPL-010) and the listener tolerance test in
// tests/unit/hooks/useNotificationListener.spec.ts.
// =============================================================================

export interface ContinuityDecisionEntry {
  id?: string | null
  text: string
  source?: 'user' | 'assistant' | 'compact' | 'system'
  ts?: string | null
}

export interface ContinuityActionEntry {
  id?: string | null
  text: string
  owner?: 'user' | 'agent' | 'system'
  status?: 'pending' | 'in_progress' | 'blocked' | 'done'
}

export interface ContinuityQuestionEntry {
  id?: string | null
  text: string
  blocking?: boolean
}

export interface ContinuityFileEntry {
  path: string
  operations?: Array<'read' | 'write' | 'edit'>
  lastTouchedAt?: string | null
}

export interface ContinuityVerificationEntry {
  command: string
  status?: 'passed' | 'failed' | 'not_run'
  ts?: string | null
}

export interface ContinuityCompactSummaryEntry {
  trigger?: 'manual' | 'auto' | 'provider' | 'unknown'
  engine?: 'claude' | 'pi'
  summary: string
  ts?: string | null
}

export interface ContinuityCompactEventEntry {
  phase: 'start' | 'end'
  engine?: 'claude' | 'pi'
  trigger?: 'manual' | 'auto' | 'provider' | 'unknown'
  ts?: string | null
}

export interface ContinuitySnapshot {
  currentObjective?: string
  userDirectives?: string[]
  decisions?: ContinuityDecisionEntry[]
  pendingActions?: ContinuityActionEntry[]
  openQuestions?: ContinuityQuestionEntry[]
  filesTouched?: ContinuityFileEntry[]
  verification?: ContinuityVerificationEntry[]
  compactSummaries?: ContinuityCompactSummaryEntry[]
  compactEvents?: ContinuityCompactEventEntry[]
  updatedAt?: string
}

/**
 * IMPL-009: Payload shape for the `context-summary-updated` Tauri event.
 *
 * Wire shape is camelCase per `docs/architecture/sdk-ipc-naming-convention.md`.
 * `continuity` is OPTIONAL — pre-IMPL-009 sidecars emit `{requestId,
 * conversationId, summary}` only and the listener tolerates absence. New
 * sidecars include the structured snapshot when the continuity store has a
 * persisted record for the conversation at PostCompact time.
 */
export interface ContextSummaryPayload {
  requestId: string
  conversationId: string
  summary: string
  /**
   * Optional structured snapshot. Frontend listener IGNORES this field today —
   * the canonical DB-write path stays `updateContextSummary(conversationId,
   * summary)`. Rendering is gated on a future task.
   */
  continuity?: ContinuitySnapshot
}

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * Get sessions filtered by project ID
 *
 * Phase 3: Query sessions belonging to a specific project.
 * Returns sessions ordered by last_active DESC.
 *
 * @param projectId - The project ID to filter by
 * @param limit - Maximum number of sessions to return (default: 10)
 * @returns Array of sessions for the project
 * @throws Error if query fails
 */
export async function getSessionsByProject(
  projectId: string,
  limit = 10,
  offset = 0
): Promise<SessionMetadata[]> {
  try {
    const sessions = await invoke<SessionMetadata[]>('get_sessions_by_project', {
      projectId,
      limit,
      offset,
    })
    logger.debug('[session] Got sessions for project:', projectId, `(${sessions.length} sessions)`)
    return sessions
  } catch (error) {
    logger.error('[session] Failed to get sessions by project:', error)
    throw new Error(`Failed to get sessions by project: ${error}`)
  }
}

/**
 * Get session counts grouped by project
 *
 * Phase 4: Returns counts for sidebar project list display.
 * Only includes projects that have active sessions.
 *
 * @returns Array of project IDs with their session counts
 * @throws Error if query fails
 */
export async function getProjectSessionCounts(): Promise<ProjectSessionCount[]> {
  try {
    const counts = await invoke<ProjectSessionCount[]>('get_project_session_counts')
    logger.debug('[session] Got project session counts:', counts.length, 'projects')
    return counts
  } catch (error) {
    logger.error('[session] Failed to get project session counts:', error)
    throw new Error(`Failed to get project session counts: ${error}`)
  }
}

/**
 * Tag a session with metadata labels
 *
 * @param conversationId - The conversation ID to tag
 * @param tags - Array of tag strings (e.g., ['project:orion', 'type:daily'])
 */
export async function tagSession(
  conversationId: string,
  tags: string[]
): Promise<void> {
  try {
    await invoke('tag_session', {
      conversationId,
      tags: tags.join(','),
    })
    logger.debug('[session] Tagged session:', conversationId, tags)
  } catch (error) {
    logger.error('[session] Failed to tag session:', error)
    throw new Error(`Failed to tag session: ${error}`)
  }
}

/**
 * Update context summary for a session (PostCompact hook)
 *
 * @param conversationId - The conversation ID
 * @param summary - The compactor's summary text
 */
export async function updateContextSummary(
  conversationId: string,
  summary: string
): Promise<void> {
  try {
    await invoke('update_context_summary', {
      conversationId,
      summary,
    })
    logger.debug('[session] Updated context summary for:', conversationId)
  } catch (error) {
    logger.error('[session] Failed to update context summary:', error)
    throw new Error(`Failed to update context summary: ${error}`)
  }
}
