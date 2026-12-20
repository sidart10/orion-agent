/**
 * Conversation IPC Functions
 * Story 3.7: Auto-Save Message on Receive
 * Story 3.8: Atomic Write Transactions
 *
 * Frontend functions for persisting conversations via Tauri IPC.
 * Uses rusqlite backend for atomic transactions.
 */

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { logger } from '@/lib/logger';

// =============================================================================
// Types (aligned with Rust structs in commands/conversation.rs)
// =============================================================================

export interface MessageToSave {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  toolCalls?: string;
  toolResults?: string;
  activityStream?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  // Migration 0014: Completion stats
  costUsd?: number;
  durationMs?: number;
  stopReason?: string;
  // Migration 0017: Content blocks for multimodal messages
  contentBlocks?: string;
}

export interface ConversationUpdate {
  conversationId: string;
  userMessage: MessageToSave;
  assistantMessage: MessageToSave;
  sessionId?: string;
  turnCostUsd?: number;
  turnInputTokens?: number;
  turnOutputTokens?: number;
}

export type SessionType = 'daily' | 'project' | 'inbox' | 'adhoc';

/** Result of create_session — returns both IDs (C-3 tech debt fix) */
export interface CreateSessionResult {
  sessionId: string;
  conversationId: string;
}

// =============================================================================
// IPC Functions
// =============================================================================

/**
 * Save a conversation turn atomically
 *
 * Saves user message, assistant message, and updates conversation metadata
 * in a single transaction. If any operation fails, all are rolled back.
 *
 * @throws Error if save fails
 */
export async function saveConversationTurn(update: ConversationUpdate): Promise<void> {
  try {
    await invoke('save_conversation_turn', { update });
    logger.debug('[conversation] Turn saved:', update.conversationId, '(2 messages)');
  } catch (error) {
    logger.error('[conversation] Failed to save turn:', error);
    throw new Error(`Failed to save conversation: ${error}`);
  }
}

/**
 * Get or create a conversation based on session type
 *
 * @param sessionType - Type of session (daily, project, inbox, adhoc)
 * @param sessionId - Optional SDK session ID
 * @param projectId - Optional project ID (for project type)
 * @returns Conversation ID
 */
export async function getOrCreateConversation(
  sessionType: SessionType,
  sessionId?: string,
  projectId?: string,
): Promise<string> {
  try {
    const conversationId = await invoke<string>('get_or_create_conversation', {
      sessionType,
      sessionId,
      projectId,
    });
    logger.debug('[conversation] Got/created conversation:', conversationId);
    return conversationId;
  } catch (error) {
    logger.error('[conversation] Failed to get/create conversation:', error);
    throw new Error(`Failed to get/create conversation: ${error}`);
  }
}

// =============================================================================
// Helpers
// =============================================================================

/**
 * Check if running in Tauri environment
 */
export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && '__TAURI__' in window;
}

/**
 * Format timestamp for database storage (ISO 8601)
 */
export function formatTimestamp(timestamp: number): string {
  return new Date(timestamp).toISOString();
}

// =============================================================================
// Daily Session Auto-Resume (Epic 5, TIGER-4)
// =============================================================================

/**
 * Get today's daily session if it exists
 *
 * Used for auto-resume on app launch. If a daily session exists for today,
 * it should be loaded instead of the most recent session.
 *
 * @returns The session ID for today's daily, or null if not found
 */
export async function getTodaysDailySession(): Promise<string | null> {
  try {
    const sessionId = await invoke<string | null>('get_todays_daily_session');
    return sessionId;
  } catch (error) {
    // Graceful degradation - return null if lookup fails
    logger.warn('[conversation] Failed to check for daily session:', error);
    return null;
  }
}

// =============================================================================
// Session Creation (Epic 5, TIGER-3)
// =============================================================================

/**
 * Create a new session
 *
 * Creates both session_index record and linked conversation.
 * Used by New Session button.
 *
 * @param sessionType - Type of session to create
 * @param projectId - Optional project ID for project sessions
 * @returns Both session ID and conversation ID (C-3: no more string derivation)
 */
export async function createSession(
  sessionType: SessionType,
  projectId?: string,
): Promise<CreateSessionResult> {
  try {
    const result = await invoke<CreateSessionResult>('create_session', {
      sessionType,
      projectId,
    });
    logger.debug('[conversation] Created new session:', result.sessionId);
    return result;
  } catch (error) {
    logger.error('[conversation] Failed to create session:', error);
    throw new Error(`Failed to create session: ${error}`);
  }
}

// =============================================================================
// Ephemeral-Session Promotion (ISS-20260424-001 TASK-002)
// =============================================================================

/**
 * Idempotent atomic dual-table insert with caller-provided IDs.
 *
 * Used by the launchpad ephemeral-session promotion path. The frontend
 * synthesizes UUIDs up-front so the StreamingSession actor can use them
 * before any DB write happens. On the first successful delta, this wrapper
 * persists both tables atomically. On launchpad error with zero messages,
 * this is never called — so no ghost rows land in session_index.
 *
 * Idempotent: calling twice with the same IDs is safe (second call is
 * a no-op for conversations and an UPDATE for session_index).
 *
 * @param sessionId - Caller-provided session ID (e.g. `orion-adhoc-{uuid}`)
 * @param conversationId - Caller-provided conversation ID (e.g. `conv_{uuid}`)
 * @param sessionType - 'adhoc' | 'project' | 'daily' | 'inbox' | etc.
 * @param displayName - Sidebar display name
 * @param projectId - Optional project FK for project sessions
 * @throws Error if DB write fails
 */
export async function ensureSessionRow(
  sessionId: string,
  conversationId: string,
  sessionType: SessionType,
  displayName: string,
  projectId?: string,
): Promise<void> {
  try {
    await invoke('ensure_session_row', {
      sessionId,
      conversationId,
      sessionType,
      displayName,
      projectId,
    });
    logger.debug('[conversation] ensure_session_row:', sessionId, '→', conversationId);
  } catch (error) {
    logger.error('[conversation] Failed to ensure session row:', error);
    throw new Error(`Failed to ensure session row: ${error}`);
  }
}

/**
 * Best-effort cleanup of a zero-message session pair.
 *
 * ISS-20260424-001 TASK-002 follow-up. The onError handler calls this when
 * dropping an ephemeral launchpad session, so the rare window where
 * `ensure_session_row` succeeded but `promoteEphemeral` lost its store update
 * never leaves a `message_count = 0` row behind.
 *
 * The Rust command is safety-gated: it refuses to delete if `message_count > 0`
 * so a real session (even with a single saved turn) can never be removed.
 * Missing rows, non-empty rows, and successful deletes all resolve without
 * error — it is fully idempotent and safe to call even when no DB row exists.
 *
 * @param sessionId - Session ID whose row should be cleaned if empty
 * @param conversationId - Paired conversation ID (safety-gated on message_count)
 */
export async function deleteEmptySessionRow(
  sessionId: string,
  conversationId: string,
): Promise<void> {
  try {
    await invoke('delete_empty_session_row', { sessionId, conversationId });
    logger.debug('[conversation] delete_empty_session_row:', sessionId);
  } catch (error) {
    // Best-effort — never throw. Caller is already on the error path and must
    // not re-surface a cleanup failure as the user-visible error.
    logger.warn('[conversation] delete_empty_session_row failed (best-effort):', error);
  }
}

// =============================================================================
// Spec 7 (B3/M4): Pi runtime identity write path (migration 0061)
// =============================================================================

export type RuntimeKind = 'unknown' | 'legacy' | 'pi';

/**
 * The runtime identity the DB row actually holds after a stamp — read back
 * by the Rust command AFTER its write. Can differ from what was sent (the
 * sticky-'legacy' rule never relabels a legacy row), which is why the
 * in-memory mirror must consume THIS value, never the complete-event payload.
 */
export interface PersistedRuntimeIdentity {
  runtimeKind: RuntimeKind;
  runtimeSessionId: string | null;
  legacySdkSessionId: string | null;
}

/**
 * Stamp the Pi runtime identity for a conversation (single transactional
 * UPDATE — adaptation 6). Best-effort: a failed stamp only defers
 * classification to the first-resume probe.
 *
 * @param conversationId - The conversation to stamp
 * @param runtimeKind - 'pi' (live Pi complete) | 'legacy' (bridge conversion)
 * @param runtimeSessionId - The REAL Pi session id (JSONL header identity)
 * @param legacySdkSessionId - Preserved Claude SDK id (conversions only)
 * @returns the identity the row holds AFTER the write, or null when the
 *          stamp failed (#613 review: callers must not advance in-memory
 *          state past a stamp that never landed — a memory/DB divergence
 *          fail-closes the send gate).
 */
export async function updateRuntimeIdentity(
  conversationId: string,
  runtimeKind: RuntimeKind,
  runtimeSessionId: string | null,
  legacySdkSessionId: string | null = null,
): Promise<PersistedRuntimeIdentity | null> {
  try {
    const persisted = await invoke<PersistedRuntimeIdentity>('update_runtime_identity', {
      conversationId,
      runtimeKind,
      runtimeSessionId,
      legacySdkSessionId,
    });
    logger.debug(
      '[conversation] Updated runtime identity:',
      persisted.runtimeKind,
      persisted.runtimeSessionId,
    );
    return persisted;
  } catch (error) {
    // Non-critical: the first-resume probe re-classifies on the next resume.
    logger.error('[conversation] Failed to update runtime identity:', error);
    return null;
  }
}

/**
 * Adaptation 6 stamping gate: a `complete` carries `runtimeSessionId` when
 * the sidecar lifecycle surfaces the real Pi session id. A `complete`
 * without one stamps nothing, so the row keeps its `runtime_kind` and the
 * first-resume probe classifies it.
 *
 * @returns the PERSISTED identity when a stamp landed, null when no stamp
 *          was attempted or the write failed. The #609 FM-B in-memory
 *          mirror keys off this return: mirroring the raw event instead
 *          (or mirroring after a failed stamp) desyncs memory from the DB
 *          and reintroduces the fail-closed "history temporarily
 *          unavailable" wedge this gate exists to prevent.
 */
export async function maybeStampRuntimeIdentityFromComplete(event: {
  conversationId: string;
  runtimeSessionId?: string | null;
  runtimeKind?: string | null;
  legacySdkSessionId?: string | null;
}): Promise<PersistedRuntimeIdentity | null> {
  if (!event?.conversationId) return null;
  if (!event.runtimeSessionId) return null;
  // B4: converted conversations classify 'legacy' (the resume classifier
  // stamped the options bag sidecar-side); everything else with a real
  // runtime id is a live Pi session.
  const kind: RuntimeKind = event.runtimeKind === 'legacy' ? 'legacy' : 'pi';
  return updateRuntimeIdentity(
    event.conversationId,
    kind,
    event.runtimeSessionId,
    event.legacySdkSessionId ?? null,
  );
}

// =============================================================================
// Transactional Project Switch (Spec 9 Task 8C/8D)
// =============================================================================

/**
 * Structured `Err` payload from the Rust `switch_conversation_project` command.
 * Tauri rejects the invoke promise with this camelCase object (see
 * `ProjectSwitchCommandError` in `commands/conversation/project_switch.rs`).
 */
export interface StructuredProjectSwitchRejection {
  code: string;
  message: string;
  retryable: boolean;
}

export class ProjectSwitchError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(input: { code: string; message: string; retryable: boolean }) {
    super(input.message);
    this.name = 'ProjectSwitchError';
    this.code = input.code;
    this.retryable = input.retryable;
  }
}

/**
 * The awaited archive control could not be confirmed terminal within the caller
 * window (e.g. `PROJECT_SWITCH_CONTROL_INDETERMINATE`). The supervised core may
 * still commit; treat as re-query / idempotent-retry, NEVER as failed/rollback.
 */
export class ProjectSwitchIndeterminateError extends ProjectSwitchError {
  constructor(input: { code: string; message: string; retryable: boolean }) {
    super(input);
    this.name = 'ProjectSwitchIndeterminateError';
  }
}

function isStructuredProjectSwitchRejection(
  value: unknown,
): value is StructuredProjectSwitchRejection {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  // Must stay in lockstep with the Rust `ProjectSwitchCommandError` struct
  // (commands/conversation/project_switch.rs) — exactly these 3 camelCase fields.
  // If that struct ever gains a field, add it here too, or every rejection would
  // silently downgrade to PROJECT_SWITCH_COMMAND_FAILED (retryable:false) and turn
  // retryable outcomes into permanent drops.
  const expectedKeys = ['code', 'message', 'retryable'];
  return (
    Object.keys(candidate).sort().join('\0') === expectedKeys.sort().join('\0') &&
    typeof candidate.code === 'string' &&
    typeof candidate.message === 'string' &&
    typeof candidate.retryable === 'boolean'
  );
}

function projectSwitchError(rejection: unknown): ProjectSwitchError {
  const structured = isStructuredProjectSwitchRejection(rejection)
    ? rejection
    : {
        code: 'PROJECT_SWITCH_COMMAND_FAILED',
        message: 'Project switch command failed',
        retryable: false,
      };
  return structured.code.includes('INDETERMINATE')
    ? new ProjectSwitchIndeterminateError(structured)
    : new ProjectSwitchError(structured);
}

/**
 * Spec 9 Task 8C/8D, contract updated by #609/#613: switch (or clear) the
 * conversation's project through ONE authenticated command — a pure
 * dual-table SQLite flip. NOTHING is archived and the ENTIRE runtime
 * identity survives (`runtime_session_id` / `sdk_session_id` /
 * `legacy_sdk_session_id` / `runtime_kind` all byte-for-byte): the Pi
 * transcript keeps living under `pi-sessions/{conv}/` and the session
 * resumes under the new project context (the authority fingerprint
 * self-invalidates the live-session cache). A switch to the project the
 * conversation is already in is an idempotent no-op decided inside the
 * Rust transaction. Callers must NOT reset or re-open the in-memory
 * runtime around this call — doing so desyncs the identity from the DB
 * and fail-closes the next send. This is the ONLY project-switch write
 * path (the legacy `clear_sdk_session_id` command that destroyed
 * `sdk_session_id` was removed in the Spec 9 cleanup).
 * Rejects with a typed {@link ProjectSwitchError}
 * ({@link ProjectSwitchIndeterminateError} for unconfirmed-terminal outcomes) —
 * `retryable` codes (incl. `PROJECT_SWITCH_ACTIVE_QUERY` and `*_INDETERMINATE`)
 * mean re-query / idempotent-retry, never rollback.
 *
 * @throws {ProjectSwitchError} on any non-success outcome.
 */
export async function switchConversationProject(
  conversationId: string,
  targetProjectId: string | null,
): Promise<void> {
  try {
    await invoke('switch_conversation_project', {
      args: { conversationId, targetProjectId },
    });
    logger.debug(
      `[conversation] Switched project for ${conversationId} → ${targetProjectId ?? 'none'}`,
    );
  } catch (error) {
    throw projectSwitchError(error);
  }
}

// =============================================================================
// Session Title Generation Feature
// =============================================================================

/**
 * Update conversation title
 *
 * Called after first assistant response to set a meaningful title
 * extracted from the user's first message.
 *
 * This is a non-critical operation - if it fails, the conversation
 * still works, just with the default display name.
 *
 * @param conversationId - The conversation to update
 * @param title - The extracted title
 */
export async function updateConversationTitle(
  conversationId: string,
  title: string,
): Promise<void> {
  try {
    await invoke('update_conversation_title', {
      conversationId,
      title,
    });
    logger.debug('[conversation] Updated title:', title);
  } catch (error) {
    // Non-critical: conversation still usable with default display_name
    logger.error('[conversation] Failed to update title:', error);
    // Don't throw - this is fire-and-forget
  }
}

// =============================================================================
// Slash Commands Discovery (Epic A5: Slash Commands)
// =============================================================================

// =============================================================================
// Compact Boundary Events (Phase 3: Handle compact_boundary)
// =============================================================================

/**
 * Event payload for compact-boundary IPC event
 *
 * Emitted when /compact command runs, containing metadata about
 * the compaction operation.
 */
export interface CompactBoundaryEvent {
  requestId: string;
  conversationId: string;
  preTokens: number;
  trigger: string;
}

/**
 * Listen for compact-boundary events from the SDK runner.
 *
 * Called when the SDK compacts the conversation (via /compact command).
 * This can be used to update UI indicators or log compaction events.
 *
 * @param callback - Function to call with compact boundary data
 * @returns Promise resolving to unlisten function
 */
export async function onCompactBoundary(
  callback: (event: CompactBoundaryEvent) => void,
): Promise<() => void> {
  const unlisten = await listen<CompactBoundaryEvent>('compact-boundary', (event) => {
    callback(event.payload);
  });
  return unlisten;
}

// =============================================================================
// Compacting Status Events (Phase 2: Handle compacting status message)
// =============================================================================

/**
 * Event payload for compacting IPC event
 *
 * Emitted when the SDK begins compacting the conversation context.
 * This is a transient status — the compact-boundary event follows once complete.
 */
export interface CompactingEvent {
  conversationId: string;
  requestId: string;
}

/**
 * Listen for compacting status events from the SDK runner.
 *
 * Called when the SDK begins compacting the conversation context.
 * This can be used to show a "Compacting context..." indicator in the UI.
 *
 * @param callback - Function to call with compacting event data
 * @returns Promise resolving to unlisten function
 */
export async function onCompacting(
  callback: (event: CompactingEvent) => void,
): Promise<() => void> {
  const unlisten = await listen<CompactingEvent>('compacting', (event) => {
    callback(event.payload);
  });
  return unlisten;
}

// =============================================================================
// Conversation Project ID Persistence (Phase 4: Right Sidebar Project Context)
// =============================================================================

/**
 * Update project ID for a conversation
 *
 * Called when user selects a different project in the right sidebar dropdown.
 * This persists the project association to the conversation record.
 *
 * Unlike the fire-and-forget identity stamp ({@link updateRuntimeIdentity}),
 * this function THROWS on error because it's user-initiated and the UI should
 * show feedback on failure.
 *
 * @param conversationId - The conversation to update
 * @param projectId - The project ID to associate, or null to clear
 * @throws Error if update fails
 */
export async function updateConversationProjectId(
  conversationId: string,
  projectId: string | null,
): Promise<void> {
  // Normalize empty string to null
  const normalizedProjectId = projectId === '' ? null : projectId;

  try {
    await invoke('update_conversation_project_id', {
      conversationId,
      projectId: normalizedProjectId,
    });
    logger.debug(
      '[conversation]',
      `Updated project for ${conversationId}: ${normalizedProjectId ?? 'cleared'}`,
    );
  } catch (error) {
    // "Conversation not found" is an expected, recoverable race on a not-yet-
    // persisted (ephemeral) session — callers defer/stage the assignment. Log
    // it at warn so it does not surface as a hard [ERROR]; keep ERROR for real
    // failures. Always re-throw so callers' catch/defer logic still runs.
    const isUnpersistedRace = String(error).includes('Conversation not found');
    if (isUnpersistedRace) {
      logger.warn(
        '[conversation] Project assign raced ahead of conversation persistence (will be applied after the next message):',
        error,
      );
    } else {
      logger.error('[conversation] Failed to update conversation project:', error);
    }
    throw new Error(`Failed to update conversation project: ${error}`);
  }
}

// =============================================================================
// Session Management (Phase 4-7: Rename, Archive, Delete)
// =============================================================================

/**
 * Rename a session
 *
 * Updates the conversation title in the database (both session_index and conversations).
 * The caller should also update the session store for instant UI feedback.
 *
 * @param conversationId - The conversation to rename
 * @param newTitle - The new title
 * @throws Error if rename fails
 */
export async function renameSession(conversationId: string, newTitle: string): Promise<void> {
  try {
    await invoke('rename_session', { conversationId, newTitle });
    logger.debug('[conversation] Renamed session:', conversationId, '->', newTitle);
  } catch (error) {
    logger.error('[conversation] Failed to rename session:', error);
    throw new Error(`Failed to rename session: ${error}`);
  }
}

/**
 * Delete a session permanently
 *
 * Deletes the session, conversation, and all associated messages from the database.
 * The caller should remove it from the session store for instant UI feedback.
 *
 * @param conversationId - The conversation to delete
 * @throws Error if delete fails
 */
export async function deleteSession(conversationId: string): Promise<void> {
  try {
    await invoke('delete_conversation', { conversationId });
    logger.debug('[conversation] Deleted session:', conversationId);
  } catch (error) {
    logger.error('[conversation] Failed to delete session:', error);
    throw new Error(`Failed to delete session: ${error}`);
  }
}
