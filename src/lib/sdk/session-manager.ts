/**
 * Session Manager - High-level Session Management
 * Stories 3.6, 3.11, 3.12
 * Phase 2: Tiered Storage (Hot/Warm/Cold)
 *
 * Provides business logic for session creation, auto-resume, and archival.
 * Uses SessionStore for persistence and session-naming.ts for ID/display generation.
 *
 * Phase 2 Tiered Architecture:
 * - Hot: Full StreamingSession in memory (XState actor running)
 * - Warm: Serialized state in localStorage (quick restore ~50ms)
 * - Cold: Session ID only, full reload from SQLite (~200ms)
 */

import { SessionStore } from "./session-store";
import {
  generateSessionId,
  generateDisplayName,
  isToday,
} from "./session-naming";
import { StreamingSession, SerializedSessionState } from "./streaming-session";
import { sessionLimits, MemoryPressure } from "./session-limits";
import {
  saveWarmSession,
  getWarmSession,
  deleteWarmSession,
  clearWarmTier as clearWarmStorage,
} from "./session-storage";
import type { OrionSession, SessionType } from "./types";
import { logger } from "@/lib/logger";

/** M7: Default number of days to keep daily sessions before auto-archiving */
export const DEFAULT_ARCHIVE_DAYS = 30;

/** Phase 1: Maximum concurrent streaming sessions (hard limit) - DEPRECATED in Phase 2 */
export const MAX_SESSIONS_PHASE1 = 2;

/** Session stats for debugging and UI */
export interface SessionStats {
  hot: number;
  warm: number;
  cold: number;
  maxHot: number;
  memoryPressure: MemoryPressure;
}

/**
 * High-level session management for Orion Agent.
 *
 * Provides business logic for:
 * - Session creation with proper ID/display name generation
 * - Auto-resume on app launch (Story 3.11)
 * - Project session persistence (Story 3.12)
 * - Daily session archival after configurable retention period
 *
 * Uses three-layer architecture:
 * - SessionManager (this) - business logic and orchestration
 * - SessionStore - persistence layer (SQLite/in-memory)
 * - session-naming.ts - ID and display name generation
 *
 * @example
 * ```typescript
 * const store = new SessionStore();
 * await store.initialize();
 * const manager = new SessionManager(store);
 *
 * // Auto-resume or create daily session on app launch
 * const session = await manager.resumeOrCreate();
 *
 * // Get or create project-specific session
 * const projectSession = await manager.getOrCreateProjectSession(
 *   'proj-123',
 *   'My Project'
 * );
 * ```
 */
export class SessionManager {
  private store: SessionStore | null;
  private dailySessionLock: Promise<OrionSession> | null = null;
  private projectSessionLocks: Map<string, Promise<OrionSession>> = new Map();

  // Phase 2: Tiered streaming session management
  private hotSessions: Map<string, StreamingSession> = new Map();
  private warmSessions: Map<string, SerializedSessionState> = new Map();
  private coldSessions: Set<string> = new Set();

  // Phase 1 compatibility alias (points to hotSessions)
  // Getter returns the current hotSessions map
  // Setter replaces hotSessions with the provided map (for test injection)
  private get streamingSessions(): Map<string, StreamingSession> {
    return this.hotSessions;
  }

  private set streamingSessions(value: Map<string, StreamingSession>) {
    // Replace the reference entirely (allows test to inject and track their map)
    this.hotSessions = value;
  }

  // LRU access tracking: sessionId -> last access timestamp
  private accessOrder: Map<string, number> = new Map();

  // TIGER-F: Atomic lock for safe destruction (prevents concurrent destroy race)
  private destroying: Set<string> = new Set();
  // Lock for concurrent getOrCreateStreamingSession calls
  private streamingSessionLocks: Map<string, Promise<StreamingSession>> =
    new Map();

  // Cached limits and pressure (updated on demand)
  private cachedMaxHot: number = MAX_SESSIONS_PHASE1;
  private cachedMaxWarm: number = MAX_SESSIONS_PHASE1 * 5;
  private cachedMemoryPressure: MemoryPressure = "low";

  constructor(store?: SessionStore | null) {
    this.store = store ?? null;
    // Initialize limits asynchronously
    this.refreshLimits().catch(() => {
      // Use fallback if refresh fails
    });
  }

  /**
   * Get the backing store, throwing if none was provided.
   * Store is required for session persistence (daily sessions, project sessions,
   * archival) but NOT for in-memory streaming session management.
   */
  private requireStore(): SessionStore {
    if (!this.store) {
      throw new Error(
        "SessionManager: SessionStore is required for this operation. " +
          "Pass a SessionStore to the constructor to use persistence methods.",
      );
    }
    return this.store;
  }

  /**
   * Refresh cached limits from SessionLimits
   */
  private async refreshLimits(): Promise<void> {
    try {
      const limits = await sessionLimits.getLimits();
      this.cachedMaxHot = limits.hot;
      this.cachedMaxWarm = limits.warm;
      this.cachedMemoryPressure = await sessionLimits.getMemoryPressure();
    } catch {
      // Keep existing cached values on failure
    }
  }

  // ===========================================================================
  // Streaming Session Methods (Phase 2: Tiered Storage)
  // ===========================================================================

  /**
   * Get or create a streaming session
   * Phase 2: Automatic tier promotion (cold → warm → hot)
   *
   * Priority:
   * 1. Return existing hot session
   * 2. Promote from warm tier
   * 3. Promote from cold tier (load from DB)
   * 4. Create new session (evicting if at limit)
   */
  async getOrCreateStreamingSession(
    sessionId: string,
    conversationId: string,
  ): Promise<StreamingSession> {
    // Update access time (LRU tracking)
    this.accessOrder.set(sessionId, Date.now());

    // Case 1: Already hot - return immediately
    const hot = this.hotSessions.get(sessionId);
    if (hot) {
      logger.debug(
        `[SessionManager] Returning existing streaming session: sessionId=${sessionId}`,
      );
      return hot;
    }

    // Check if there's an in-flight creation for this sessionId
    const existingLock = this.streamingSessionLocks.get(sessionId);
    if (existingLock) {
      return existingLock;
    }

    // Acquire lock and handle tiered access
    const lockPromise = this._getOrCreateWithTiers(sessionId, conversationId);
    this.streamingSessionLocks.set(sessionId, lockPromise);

    try {
      const session = await lockPromise;
      return session;
    } finally {
      this.streamingSessionLocks.delete(sessionId);
    }
  }

  /**
   * Internal: Get or create session with tiered storage (called under lock)
   */
  private async _getOrCreateWithTiers(
    sessionId: string,
    conversationId: string,
  ): Promise<StreamingSession> {
    // Double-check hot tier
    const existing = this.hotSessions.get(sessionId);
    if (existing) {
      return existing;
    }

    // Case 2: Warm tier - check both in-memory map and storage
    let warmState = this.warmSessions.get(sessionId);
    if (!warmState) {
      // Also check localStorage (might have been saved in previous session)
      warmState = getWarmSession(sessionId) ?? undefined;
      if (warmState) {
        // Sync to in-memory map
        this.warmSessions.set(sessionId, warmState);
      }
    }
    if (warmState) {
      return this.promoteWarmToHot(sessionId, warmState);
    }

    // Case 3: Cold tier - load from DB and promote
    if (this.coldSessions.has(sessionId)) {
      return this.promoteColdToHot(sessionId, conversationId);
    }

    // Case 4: New session - create in hot tier
    return this.createHotSession(sessionId, conversationId);
  }

  /**
   * Create new session in hot tier, evicting if necessary
   */
  private async createHotSession(
    sessionId: string,
    conversationId: string,
  ): Promise<StreamingSession> {
    // Refresh limits before checking
    await this.refreshLimits();
    const maxHot = this.cachedMaxHot;

    // Evict LRU sessions if at limit
    while (this.hotSessions.size >= maxHot) {
      const evicted = await this.demoteLRUSession();
      if (!evicted) {
        // All sessions have active requests - cannot create new session
        throw new Error(
          `Cannot create new session: all hot sessions have active requests. ` +
            `Wait for a request to complete or increase system RAM.`,
        );
      }
    }

    const session = new StreamingSession(sessionId, conversationId);
    this.hotSessions.set(sessionId, session);
    this.accessOrder.set(sessionId, Date.now());

    logger.debug(
      `[SessionManager] Created new streaming session: sessionId=${sessionId}, conversationId=${conversationId}, totalSessions=${this.hotSessions.size}`,
    );

    return session;
  }

  /**
   * Demote least-recently-used hot session to warm tier
   * TIGER-2: Skip sessions with active requests
   *
   * @returns true if a session was demoted, false if none eligible
   */
  private async demoteLRUSession(): Promise<boolean> {
    // Find LRU session that's safe to demote
    const candidates = Array.from(this.hotSessions.entries())
      .filter(([_, session]) => !session.hasActiveRequest())
      .sort((a, b) => {
        const aTime = this.accessOrder.get(a[0]) ?? 0;
        const bTime = this.accessOrder.get(b[0]) ?? 0;
        return aTime - bTime; // Oldest first
      });

    if (candidates.length === 0) {
      return false;
    }

    const [sessionId, session] = candidates[0];

    // Serialize and move to warm tier
    const serialized = session.serialize();
    session.destroy();

    this.hotSessions.delete(sessionId);
    this.warmSessions.set(sessionId, serialized);
    saveWarmSession(serialized);

    // Check warm tier limit
    await this.refreshLimits();
    while (this.warmSessions.size > this.cachedMaxWarm) {
      this.demoteOldestWarmToCold();
    }

    logger.debug(`[SessionManager] Demoted ${sessionId} to warm tier`);

    return true;
  }

  /**
   * Demote oldest warm session to cold tier
   */
  private demoteOldestWarmToCold(): void {
    // Find oldest warm session by serializedAt
    let oldestId: string | null = null;
    let oldestTime = Infinity;

    for (const [id, state] of this.warmSessions.entries()) {
      if (state.serializedAt < oldestTime) {
        oldestTime = state.serializedAt;
        oldestId = id;
      }
    }

    if (oldestId) {
      this.warmSessions.delete(oldestId);
      deleteWarmSession(oldestId);
      this.coldSessions.add(oldestId);

      logger.debug(`[SessionManager] Demoted ${oldestId} to cold tier`);
    }
  }

  /**
   * Promote warm session to hot tier
   */
  private async promoteWarmToHot(
    sessionId: string,
    state: SerializedSessionState,
  ): Promise<StreamingSession> {
    await this.refreshLimits();
    const maxHot = this.cachedMaxHot;

    // Make room if needed
    while (this.hotSessions.size >= maxHot) {
      const evicted = await this.demoteLRUSession();
      if (!evicted) {
        throw new Error(
          `Cannot promote session: all hot sessions have active requests.`,
        );
      }
    }

    // Restore session from serialized state
    const session = StreamingSession.restore(state);

    this.warmSessions.delete(sessionId);
    deleteWarmSession(sessionId);
    this.hotSessions.set(sessionId, session);
    this.accessOrder.set(sessionId, Date.now());

    logger.debug(`[SessionManager] Promoted ${sessionId} from warm to hot`);

    return session;
  }

  /**
   * Promote cold session to hot tier (requires DB load)
   */
  private async promoteColdToHot(
    sessionId: string,
    conversationId: string,
  ): Promise<StreamingSession> {
    // Remove from cold tier
    this.coldSessions.delete(sessionId);

    // Create new hot session (will handle eviction if needed)
    // In future, this would load messages from DB
    return this.createHotSession(sessionId, conversationId);
  }

  /**
   * Send a message via streaming session
   * Delegates to StreamingSession.send()
   * @throws Error if session not found
   */
  async sendStreamingMessage(
    sessionId: string,
    content: string,
  ): Promise<string> {
    const session = this.streamingSessions.get(sessionId);
    if (!session) {
      throw new Error(`Streaming session not found: ${sessionId}`);
    }
    return session.send(content);
  }

  /**
   * Destroy a streaming session
   * TIGER-F: Uses atomic lock pattern to prevent concurrent destroy race
   *
   * @param sessionId - Session to destroy
   * @param options.force - Force destroy even if request is in flight
   * @throws Error if session has active request (unless force=true)
   */
  async destroyStreamingSession(
    sessionId: string,
    options?: { force?: boolean },
  ): Promise<void> {
    const session = this.streamingSessions.get(sessionId);

    // Idempotent: session doesn't exist = already destroyed
    if (!session) {
      return;
    }

    // TIGER-F: Check if already being destroyed (atomic lock)
    if (this.destroying.has(sessionId)) {
      // Wait for the existing destroy to complete
      // by polling until session is removed from map
      return new Promise((resolve) => {
        const checkInterval = setInterval(() => {
          if (!this.streamingSessions.has(sessionId)) {
            clearInterval(checkInterval);
            resolve();
          }
        }, 10);
      });
    }

    // TIGER-F: Acquire destroy lock
    this.destroying.add(sessionId);

    // TASK-13: Log destroy attempt
    logger.debug(
      `[SessionManager] Destroying streaming session: sessionId=${sessionId}, force=${options?.force ?? false}`,
    );

    try {
      // Check for in-flight requests (unless force=true)
      if (!options?.force && session.hasActiveRequest()) {
        throw new Error(
          `Cannot destroy session ${sessionId} - active request in flight. ` +
            `Wait for completion or use force=true.`,
        );
      }

      // Cleanup session
      session.destroy();
      this.streamingSessions.delete(sessionId);

      // TASK-13: Log destroy completion
      logger.debug(
        `[SessionManager] Destroyed streaming session: sessionId=${sessionId}, remainingSessions=${this.streamingSessions.size}`,
      );
    } finally {
      // TIGER-F: Always release lock
      this.destroying.delete(sessionId);
    }
  }

  /**
   * Cleanup excess streaming sessions beyond limit
   * ELEPHANT-E: Removes oldest sessions first, preserves sessions with active requests
   *
   * @returns Number of sessions removed
   */
  async cleanupExcessStreamingSessions(): Promise<number> {
    // Refresh limits to get current max
    await this.refreshLimits();
    const maxSessions = this.cachedMaxHot;

    const sessionCount = this.hotSessions.size;
    if (sessionCount <= maxSessions) {
      return 0;
    }

    // Sort sessions by createdAt (oldest first)
    const sessionsWithMetadata = Array.from(this.hotSessions.entries())
      .map(([id, session]) => ({
        id,
        session,
        createdAt: session.createdAt ?? 0,
      }))
      .sort((a, b) => a.createdAt - b.createdAt);

    let removed = 0;
    const excess = sessionCount - maxSessions;

    for (const { id, session } of sessionsWithMetadata) {
      if (removed >= excess) break;

      // Skip sessions with active requests
      if (session.hasActiveRequest()) {
        continue;
      }

      // Remove this session
      session.destroy();
      this.hotSessions.delete(id);
      removed++;
    }

    return removed;
  }

  // ===========================================================================
  // Streaming Session Helper Methods
  // ===========================================================================

  /**
   * Get the number of active streaming sessions (hot tier only for Phase 1 compat)
   */
  getStreamingSessionCount(): number {
    return this.hotSessions.size;
  }

  /**
   * Check if a streaming session exists in any tier
   */
  hasStreamingSession(sessionId: string): boolean {
    return (
      this.hotSessions.has(sessionId) ||
      this.warmSessions.has(sessionId) ||
      this.coldSessions.has(sessionId)
    );
  }

  /**
   * Get all streaming session IDs (hot tier only for Phase 1 compat)
   */
  getStreamingSessionIds(): string[] {
    return Array.from(this.hotSessions.keys());
  }

  /**
   * Get a streaming session by ID (hot tier only)
   */
  getStreamingSession(sessionId: string): StreamingSession | undefined {
    return this.hotSessions.get(sessionId);
  }

  // ===========================================================================
  // Phase 2: Tiered Storage Helper Methods
  // ===========================================================================

  /**
   * Get session stats for debugging/UI
   * Note: Uses cached values for sync access. Call refreshLimits() first for fresh data.
   */
  getSessionStats(): SessionStats {
    // Trigger async refresh for next call (non-blocking)
    this.refreshLimits().catch((err) => {
      logger.debug("[SessionManager] Non-blocking refreshLimits failed:", err);
    });

    return {
      hot: this.hotSessions.size,
      warm: this.warmSessions.size,
      cold: this.coldSessions.size,
      maxHot: this.cachedMaxHot,
      memoryPressure: this.cachedMemoryPressure,
    };
  }

  /**
   * Get session stats with fresh limits (async version)
   */
  async getSessionStatsAsync(): Promise<SessionStats> {
    await this.refreshLimits();
    return {
      hot: this.hotSessions.size,
      warm: this.warmSessions.size,
      cold: this.coldSessions.size,
      maxHot: this.cachedMaxHot,
      memoryPressure: this.cachedMemoryPressure,
    };
  }

  /**
   * Get the least-recently-used session (for testing/debugging)
   */
  getLRUSession(): { sessionId: string; session: StreamingSession } | null {
    // Find LRU session that's safe to demote (no active request)
    const candidates = Array.from(this.hotSessions.entries())
      .filter(([_, session]) => !session.hasActiveRequest())
      .sort((a, b) => {
        const aTime = this.accessOrder.get(a[0]) ?? 0;
        const bTime = this.accessOrder.get(b[0]) ?? 0;
        return aTime - bTime; // Oldest first
      });

    if (candidates.length === 0) {
      return null;
    }

    const [sessionId, session] = candidates[0];
    return { sessionId, session };
  }

  /**
   * Register a cold session (session ID only, not in memory)
   * Used when loading session list from DB
   */
  registerColdSession(sessionId: string): void {
    // Only add to cold if not already in hot or warm
    if (!this.hotSessions.has(sessionId) && !this.warmSessions.has(sessionId)) {
      this.coldSessions.add(sessionId);
    }
  }

  /**
   * Demote specified number of idle sessions from hot to warm
   * Used by MemoryWatchdog for proactive cleanup
   */
  async demoteIdleSessions(count: number): Promise<number> {
    let demoted = 0;
    for (let i = 0; i < count; i++) {
      const success = await this.demoteLRUSession();
      if (!success) break;
      demoted++;
    }
    return demoted;
  }

  /**
   * Demote all idle sessions, keeping only those with active requests
   * Used for high/critical memory pressure response
   */
  async demoteAllExceptActive(): Promise<number> {
    let demoted = 0;
    // Keep trying to demote until we can't anymore
    while (true) {
      const success = await this.demoteLRUSession();
      if (!success) break;
      demoted++;
    }
    return demoted;
  }

  /**
   * Clear all warm tier sessions to cold (emergency cleanup)
   * Used for critical memory pressure response
   */
  clearWarmTier(): void {
    // Move all warm sessions to cold
    for (const sessionId of this.warmSessions.keys()) {
      this.coldSessions.add(sessionId);
    }
    this.warmSessions.clear();
    clearWarmStorage();

    logger.debug("[SessionManager] Cleared warm tier (emergency cleanup)");
  }

  /**
   * Get or create session for app launch
   * Story 3.11: Daily Session Auto-Resume
   *
   * Uses a lock to prevent race conditions when multiple concurrent
   * calls attempt to create the daily session.
   */
  async getOrCreateDailySession(): Promise<OrionSession> {
    // If there's an in-flight creation, wait for it
    if (this.dailySessionLock) {
      return this.dailySessionLock;
    }

    // Check for existing today's active daily session
    const existing = await this.requireStore().findTodaysDailySession();
    if (existing && existing.isActive) {
      return existing;
    }

    // Acquire lock and create new daily session
    this.dailySessionLock = this.createSession("daily");
    try {
      const session = await this.dailySessionLock;
      return session;
    } finally {
      this.dailySessionLock = null;
    }
  }

  /**
   * Create a new session of given type
   */
  async createSession(
    type: SessionType,
    options?: {
      projectId?: string;
      projectName?: string;
      customName?: string;
    },
  ): Promise<OrionSession> {
    // For project sessions, determine slug source (name preferred, fallback to ID)
    let projectSlugSource = options?.projectName ?? options?.projectId;
    if (
      type === "project" &&
      (!projectSlugSource || projectSlugSource.trim() === "")
    ) {
      projectSlugSource = "untitled";
    }

    const id = generateSessionId(type, projectSlugSource);
    const displayName = generateDisplayName(type, {
      projectName: options?.projectName,
      customName: options?.customName,
    });

    const now = new Date().toISOString();
    const session: OrionSession = {
      id,
      type,
      displayName,
      projectId: options?.projectId ?? null,
      isActive: true,
      createdAt: now,
      lastActivity: now,
      tokenCount: 0,
      costUsd: 0,
    };

    await this.requireStore().save(session);
    return session;
  }

  /**
   * Resume or create session on app launch
   * Story 3.11: Daily Session Auto-Resume
   *
   * Returns the most appropriate session to load into chat.
   *
   * Priority order:
   * 1. Today's active daily session (if exists)
   * 2. Most recent active session (project/inbox/adhoc)
   * 3. New daily session (created as fallback)
   *
   * Edge cases:
   * - Yesterday's daily: Creates new daily instead of resuming stale session
   * - Inactive sessions: Skipped entirely (archived/soft-deleted)
   * - No sessions exist: Creates new daily session
   *
   * @returns Promise<OrionSession> - Always returns a valid session (never null)
   */
  async resumeOrCreate(): Promise<OrionSession> {
    const toResume = await this.requireStore().findSessionToResume();

    if (toResume) {
      // Check if daily session is from today
      if (toResume.type === "daily") {
        const createdDate = new Date(toResume.createdAt);
        if (!isToday(createdDate)) {
          // Yesterday's daily - create new one
          return this.createSession("daily");
        }
      }
      return toResume;
    }

    // No session to resume - create new daily
    return this.createSession("daily");
  }

  /**
   * Get or resume a project session
   * Story 3.12: Project sessions persist indefinitely
   *
   * Uses a per-projectId lock to prevent race conditions when multiple
   * concurrent calls attempt to create the same project session.
   *
   * Searches by projectId first, then falls back to ID lookup by name.
   */
  async getOrCreateProjectSession(
    projectId: string,
    projectName: string,
  ): Promise<OrionSession> {
    // Check if there's an in-flight creation for this projectId
    const existingLock = this.projectSessionLocks.get(projectId);
    if (existingLock) {
      return existingLock;
    }

    // Acquire lock and delegate to implementation
    const lockPromise = this._getOrCreateProjectSessionLocked(
      projectId,
      projectName,
    );
    this.projectSessionLocks.set(projectId, lockPromise);

    try {
      return await lockPromise;
    } finally {
      this.projectSessionLocks.delete(projectId);
    }
  }

  /**
   * Internal implementation of getOrCreateProjectSession
   * Called under lock to prevent concurrent creation.
   */
  private async _getOrCreateProjectSessionLocked(
    projectId: string,
    projectName: string,
  ): Promise<OrionSession> {
    // First, try to find by projectId using efficient indexed lookup (M3)
    const existingByProjectId =
      await this.requireStore().findByProjectId(projectId);

    if (existingByProjectId) {
      // Update last activity
      await this.requireStore().updateActivity(existingByProjectId.id, 0, 0);
      // Return updated session (guaranteed to exist since we just updated it)
      const updated = await this.requireStore().get(existingByProjectId.id);
      if (!updated) {
        throw new Error(
          `Session ${existingByProjectId.id} unexpectedly deleted during update`,
        );
      }
      return updated;
    }

    // Fallback: try to find by generated ID (from projectName)
    const expectedId = generateSessionId("project", projectName);
    const existingById = await this.requireStore().get(expectedId);
    if (existingById && existingById.isActive) {
      // Update last activity
      await this.requireStore().updateActivity(existingById.id, 0, 0);
      // Return updated session (guaranteed to exist since we just updated it)
      const updated = await this.requireStore().get(existingById.id);
      if (!updated) {
        throw new Error(
          `Session ${existingById.id} unexpectedly deleted during update`,
        );
      }
      return updated;
    }

    // No existing active session - create new one
    return this.createSession("project", { projectId, projectName });
  }

  /**
   * List all active project sessions (never auto-archived)
   * Sorted by lastActivity descending
   */
  async listProjectSessions(): Promise<OrionSession[]> {
    const all = await this.requireStore().listActive("project");
    // Already sorted by lastActivity DESC from store
    return all;
  }

  /**
   * Archive old daily sessions (but not project sessions)
   * Called periodically or on app launch
   *
   * Only archives 'daily' type sessions. Project, inbox, and adhoc
   * sessions are not auto-archived.
   */
  async archiveOldDailySessions(
    daysToKeep: number = DEFAULT_ARCHIVE_DAYS,
  ): Promise<number> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - daysToKeep);

    const dailySessions = await this.requireStore().list("daily");
    let archived = 0;

    for (const session of dailySessions) {
      const lastActive = new Date(session.lastActivity);
      if (lastActive < cutoff && session.isActive) {
        // Mark as inactive (soft archive)
        await this.requireStore().setActive(session.id, false);
        archived++;
      }
    }

    return archived;
  }
}

// ---------------------------------------------------------------------------
// R3: Transaction ID resume helper (module-level export)
// ---------------------------------------------------------------------------

import { invoke } from "@tauri-apps/api/core";
import type { Conversation } from "@/db/schema/conversations";

/**
 * Resume a session by its R3 transaction_id.
 *
 * Given a txnId written to session_index.transaction_id at query start,
 * returns the matching Conversation row. Uses the `resume_by_transaction_id`
 * Rust command (landed in IMPL-014).
 *
 * Returns null if no session has that txnId or if the Rust command fails.
 */
export async function resumeByTransactionId(
  txnId: string,
): Promise<Conversation | null> {
  try {
    return await invoke<Conversation | null>("resume_by_transaction_id", {
      txnId,
    });
  } catch (err) {
    logger.warn(`[session-manager] resumeByTransactionId failed: ${err}`);
    return null;
  }
}
