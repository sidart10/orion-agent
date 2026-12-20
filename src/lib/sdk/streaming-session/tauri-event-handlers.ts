/**
 * Tauri Event Handlers for StreamingSession
 *
 * Extracted from streaming-session.ts setupTauriEventSubscription() method.
 * Handles all IPC event callbacks for chat streaming events.
 *
 * Module-level imports (subscribeToChatEvents, requestRegistry, useSessionStore, logger)
 * are imported directly so test mocks intercept them identically.
 */

import { subscribeToChatEvents } from '@/lib/ipc/chat'
import type { SessionErrorEvent } from '@/lib/ipc/chat-types'
import { onCompactBoundary, onCompacting } from '@/lib/ipc/conversation'
import type { CompactBoundaryEvent, CompactingEvent, RuntimeKind } from '@/lib/ipc/conversation'
import { requestRegistry } from '@/lib/ipc/request-registry'
import { useSessionStore } from '@/stores/sessionStore'
import { useCommandCenterStore } from '@/stores/commandCenterStore'
import { useChatSettingsStore } from '@/stores/chatSettingsStore'
import { logger } from '@/lib/logger'
import { Sentry } from '@/lib/sentry'
import type { StreamingEvent } from '@/machines/streaming/events'

export interface TokenUsage {
  costUsd?: number
  tokenCount?: number
  durationMs?: number
  stopReason?: string
  inputTokens?: number
  outputTokens?: number
  cacheCreationTokens?: number
  cacheReadTokens?: number
}

/** Build a privacy-bounded Sentry payload for session failures. Tool-surface
 * mismatches carry only the sanitized registration evidence produced by the
 * sidecar; ordinary failures retain the existing request correlation fields. */
export function buildStreamingErrorTelemetry(
  event: SessionErrorEvent,
  conversationId: string,
): { tags: Record<string, string>; extra: Record<string, unknown> } {
  const isToolSurfaceMismatch = event.code === 'PI_TOOL_SURFACE_MISMATCH'
  const diagnostic = event.diagnostic
  if (isToolSurfaceMismatch) {
    return {
      tags: {
        boundary: 'streaming',
        error_code: event.code,
        stage: diagnostic?.stage || 'unknown',
        route: diagnostic?.route || 'unknown',
        api_family: diagnostic?.apiFamily || 'unknown',
      },
      extra: {
        registrationVersion: diagnostic?.registrationVersion,
        expectedToolCount: diagnostic?.expectedToolCount,
        registeredToolCount: diagnostic?.registeredToolCount,
        activeToolCount: diagnostic?.activeToolCount,
        sdkToolCount: diagnostic?.sdkToolCount,
        toolNameFingerprint: diagnostic?.toolNameFingerprint,
        cacheReuse: diagnostic?.cacheReuse,
      },
    }
  }
  return {
    tags: {
      boundary: 'streaming',
      error_code: event.code || 'UNKNOWN',
      conversation_id: conversationId,
    },
    extra: {
      requestId: event.requestId,
      rawMessage: event.message,
    },
  }
}

/** Clean up perf marks for a completed/cancelled/errored request */
function clearPerfMarks(requestId: string): void {
  try {
    performance.clearMarks(`message-sent-${requestId}`)
    performance.clearMarks(`first-token-received-${requestId}`)
    performance.clearMeasures(`first-token-${requestId}`)
  } catch { /* marks may not exist if request was short-circuited */ }
}

/**
 * Returns true (and emits a structured debug log) when an inbound event's
 * requestId doesn't match the active request, so the handler should drop it.
 *
 * ISS-20260419-012: previously every handler had a bare
 * `if (event.requestId !== ctx.getCurrentRequestId()) return` — silent drops
 * with no diagnostic trail. When events disappear in the wild, an operator
 * could not tell whether routing dropped them, the buffer dropped them, or
 * a stale-requestId guard dropped them. With this helper, each drop carries
 * the handler name + both requestIds, and a Sentry breadcrumb is left
 * (best-effort) so postmortems can correlate "events disappeared" reports
 * with their actual cause.
 */
function isStaleRequestId(
  handlerName: string,
  eventRequestId: string,
  currentRequestId: string | null,
): boolean {
  if (eventRequestId === currentRequestId) return false
  logger.debug(
    `[stale-event] ${handlerName} dropped — eventReqId=${eventRequestId} currentReqId=${currentRequestId ?? '(none)'}`,
  )
  // Best-effort breadcrumb for postmortem correlation (no-op until Sentry
  // initializes — same static import the onError captureException path uses).
  try {
    Sentry.addBreadcrumb({
      category: 'ipc.stale-event',
      level: 'debug',
      message: `${handlerName} dropped stale event`,
      data: {
        handler: handlerName,
        eventRequestId,
        currentRequestId: currentRequestId ?? '(none)',
      },
    })
  } catch { /* Sentry unavailable — debug log already fired */ }
  return true
}

export interface TauriEventContext {
  conversationId: string
  getCurrentRequestId: () => string | null
  setCurrentRequestId: (id: string | null) => void
  actor: { send: (event: StreamingEvent) => void; getSnapshot: () => { value: string } }
  saveConversationTurn: (compatibilitySessionId?: string, tokenUsage?: TokenUsage) => Promise<void>
  setProjectPath: (path: string | null) => void
  // #609 FM-B: after the complete-stamper persists the runtime identity, the
  // in-memory session must learn it too — the send path echoes runtimeKind to
  // the fail-closed gate in send_message, and a stale 'unknown' used to reject
  // message 2 of every fresh chat. #613 review: only ever fed the PERSISTED
  // identity returned by the stamp command, never the raw complete event.
  setRuntimeIdentity?: (identity: {
    runtimeSessionId?: string | null
    runtimeKind?: RuntimeKind | null
    legacySdkSessionId?: string | null
  }) => void
  // Intermediate save lifecycle hooks
  onStreamingStarted?: () => void
  onStreamingStopped?: () => void
  onMilestoneSave?: (trigger: 'tool_complete' | 'subagent_complete') => void
  // Phase 4: Auto-resume conversation when background delegation completes
  onDelegationResult?: (tool: string, summary: string) => void
  // Auto-recovery: retry last message after successful device relink
  onDeviceRelinked?: () => void
}

/**
 * Shared teardown for the three terminal events (complete / cancelled / error).
 * The six steps run in this EXACT order — deliberately:
 *   1. Phase 5:   clear any pending AskUser items for this session
 *   2.            stop the intermediate-save timer
 *   3. Phase 8:   unregister from requestRegistry BEFORE clearing currentRequestId
 *   4.            clear currentRequestId
 *   5. Phase 5.3: clean up perf marks for this request
 *   6. Phase 6:   clear the active-request running indicator
 * Per-handler follow-up work (actor sends, saves, relink, ephemeral drop)
 * stays in each handler AFTER this call.
 */
function teardownRequest(ctx: TauriEventContext, requestId: string): void {
  useCommandCenterStore.getState().clearAskUsersForSession(ctx.conversationId)
  ctx.onStreamingStopped?.()
  requestRegistry.unregister(requestId)
  ctx.setCurrentRequestId(null)
  clearPerfMarks(requestId)
  useSessionStore.getState().setActiveRequest(ctx.conversationId, false)
}

/**
 * Pending project assignments deferred because the conversation
 * hadn't been saved yet when the project was detected.
 * Key: conversationId, Value: { projectId, projectName, projectPath }
 */
const pendingProjectAssignments = new Map<string, {
  projectId: string
  projectName: string
  projectPath: string
}>()

/** Guard: prevent duplicate fallback listeners per conversation */
const activeFallbackListeners = new Set<string>()

/**
 * Guard against concurrent ensure_session_row calls for the same conversation
 * (ISS-20260424-001 TASK-002). Cleared after the IPC resolves (success OR
 * failure) so a retry is possible on next delta if the first call fails.
 */
const promotingSessions = new Set<string>()

/**
 * Reset module-level auto-assign state. Called from two places:
 *   - Tests, between cases, to isolate fixtures.
 *   - Production: useNotificationListener hooks this to the synthetic
 *     SIDECAR_CRASHED event so the Maps don't leak across restarts
 *     (ISS-20260419-013).
 *
 * Underscore-prefix preserved for backwards compatibility with test imports.
 */
export function _resetAutoAssignState(): void {
  pendingProjectAssignments.clear()
  activeFallbackListeners.clear()
  promotingSessions.clear()
}

/**
 * Promote an ephemeral launchpad session to a persisted session on first delta.
 * (ISS-20260424-001 TASK-002.)
 *
 * Checks whether the active session is flagged ephemeral. If so, calls
 * ensure_session_row (atomic dual-table insert with caller-provided IDs) and,
 * on success, flips ephemeral: false via promoteEphemeral().
 *
 * Idempotency: guarded by a Set<conversationId> so concurrent deltas don't
 * issue duplicate ensure_session_row IPCs. The Rust command itself is also
 * idempotent (ON CONFLICT DO NOTHING / UPDATE) — this guard is purely to avoid
 * redundant IPC round-trips.
 *
 * Failure mode: if ensure_session_row throws, the session stays ephemeral.
 * The next delta will retry. If all retries fail, onError will drop the
 * ephemeral session entirely (zero-message case) — still no ghost row.
 */
async function promoteEphemeralOnFirstDelta(conversationId: string): Promise<void> {
  const store = useSessionStore.getState()
  const session = store.activeSession
  if (!session || session.conversationId !== conversationId || !session.ephemeral) return
  if (promotingSessions.has(conversationId)) return

  promotingSessions.add(conversationId)
  try {
    const { ensureSessionRow } = await import('@/lib/ipc/conversation')
    await ensureSessionRow(
      session.id,
      session.conversationId,
      session.type,
      session.displayName,
      session.projectId,
    )
    useSessionStore.getState().promoteEphemeral(conversationId)
    logger.debug('[StreamingSession] Promoted ephemeral session on first delta:', session.id)
  } catch (err) {
    logger.error('[StreamingSession] Failed to promote ephemeral session:', err)
    // Leave the session marked ephemeral so onError can drop it cleanly if the
    // turn ultimately fails. Next delta will retry promotion.
  } finally {
    promotingSessions.delete(conversationId)
  }
}

/**
 * Best-effort lookup of the project a conversation is CURRENTLY in, from the
 * session store. Consults the active session first (covers ephemeral /
 * not-yet-promoted sessions and staged assignments) and falls back to the
 * sidebar's recentSessions cache.
 *
 * Returns `undefined` when the store simply doesn't know the conversation —
 * callers must treat that as "unknown", never as "unassigned". This is a UI
 * cache: it may only be used to AVOID queueing redundant work, never to
 * decide that persisted work is unnecessary (the Rust switch command's
 * in-transaction no-op is the authority for that — #613 review).
 */
function currentProjectIdFor(conversationId: string): string | null | undefined {
  const store = useSessionStore.getState()
  const active = store.activeSession
  if (active?.conversationId === conversationId) {
    return active.projectId ?? null
  }
  const recent = store.recentSessions?.find((s) => s.conversationId === conversationId)
  return recent ? (recent.projectId ?? null) : undefined
}

function storePendingProjectAssignment(
  conversationId: string,
  projectId: string,
  projectName: string,
  projectPath: string,
): void {
  pendingProjectAssignments.set(conversationId, { projectId, projectName, projectPath })
  logger.debug(`[StreamingSession] Stored pending project assignment: ${projectName} for ${conversationId}`)
}

/**
 * Apply any pending project assignment through the single transactional switch
 * command (Task 8C/8D). Called from onSessionComplete AFTER saveConversationTurn
 * + runtime stamping (the "durably saved and stamped" signal), and best-effort
 * from onSessionCancelled / onError.
 *
 * The pending assignment is removed ONLY after the IPC succeeds. On a RETRYABLE
 * failure (e.g. a follow-up turn holds the query lease → PROJECT_SWITCH_ACTIVE_QUERY,
 * or an indeterminate control) it is kept so the next durable terminal turn retries.
 * On a NON-retryable failure (e.g. the conversation was never persisted →
 * PROJECT_SWITCH_NOT_FOUND, or corruption) it is dropped to avoid a permanent
 * retry loop — this also preserves the previous ephemeral Map-cleanup behavior.
 *
 * IMPORTANT: Does NOT call setProjectPath() and does NOT reset the in-memory
 * runtime. The Pi session survives the switch untouched (#609 owner decision:
 * transcript + full runtime identity preserved) and resumes under the new
 * project context on the next turn via the authority-fingerprint cache
 * invalidation. The project link is committed in DB + session store (sidebar
 * shows correctly); the live session keeps its original cwd for this turn.
 */
export async function applyPendingProjectAssignment(
  conversationId: string,
): Promise<void> {
  const pending = pendingProjectAssignments.get(conversationId)
  if (!pending) return

  // #613 review: NO store-based same-project skip here. The session store is
  // a UI cache — deciding "already assigned" from it and deleting the pending
  // entry could permanently destroy a genuinely-needed assignment whenever
  // the cache disagreed with the DB. The Rust command decides the no-op
  // authoritatively INSIDE its transaction and is cheap for that case (no
  // sidecar spawn, no archive — a read plus an early return), so the DB is
  // always the arbiter; the queue-side heuristic in onProjectContextChange's
  // applyLink still prevents the common own-project event from queueing at
  // all.
  const conversationIpc = await import('@/lib/ipc/conversation')
  try {
    // ONE authenticated command: a pure dual-table flip (conversations +
    // session_index). Nothing is archived and the ENTIRE runtime identity —
    // runtime_session_id included — survives (#609 owner decision); the Pi
    // transcript keeps living under pi-sessions/{conv}/ and resumes under
    // the new project context. It is the ONLY switch write path — the legacy
    // sdk_session_id-destroying command is gone.
    await conversationIpc.switchConversationProject(conversationId, pending.projectId)
    useSessionStore.getState().updateSessionProject(
      conversationId, pending.projectId, pending.projectName
    )
    // #609: NO in-memory runtime reset — the Pi session survives a real switch
    // (transcript + runtime_session_id preserved in the DB), so the live
    // identity stays valid and must not be cleared; resetting here would
    // desync it from the DB and fail-close the next send.
    pendingProjectAssignments.delete(conversationId)
    logger.debug(`[StreamingSession] Applied deferred project switch: ${pending.projectName} (cwd unchanged to prevent SDK session mismatch)`)
  } catch (error) {
    const retryable =
      error instanceof conversationIpc.ProjectSwitchError ? error.retryable : false
    if (retryable) {
      logger.warn(`[StreamingSession] Deferred project switch kept pending (retryable): ${String(error)}`)
    } else {
      pendingProjectAssignments.delete(conversationId)
      logger.error('[StreamingSession] Deferred project switch dropped (non-retryable):', error)
    }
  }
}

/**
 * Set up Tauri event subscription with conversationId for proper routing.
 * Events from backend include conversationId, so handlers must be registered with it.
 *
 * TIGER-7 FIX: Events are filtered by requestId to prevent stale event handling.
 */
export function setupTauriEventSubscription(
  ctx: TauriEventContext,
  subscriptions: Set<() => void>
): void {
  // Skip if not in Tauri environment
  if (typeof window === 'undefined' || !('__TAURI__' in window)) {
    return
  }

  subscribeToChatEvents(
    {
      onMessageStart: (event) => {
        if (isStaleRequestId('onMessageStart', event.requestId, ctx.getCurrentRequestId())) return

        logger.debug('[StreamingSession] onMessageStart:', event.requestId)
        ctx.actor.send({
          type: 'STREAM_START',
          requestId: event.requestId,
          messageId: event.messageId,
        })
        // Start intermediate save timer now that streaming has begun
        ctx.onStreamingStarted?.()
      },
      onMessageChunk: (event) => {
        if (isStaleRequestId('onMessageChunk', event.requestId, ctx.getCurrentRequestId())) return

        // Phase 5.3: Measure first token latency (once per request)
        const markName = `message-sent-${event.requestId}`
        const measureName = `first-token-${event.requestId}`
        if (performance.getEntriesByName(measureName).length === 0) {
          try {
            performance.mark(`first-token-received-${event.requestId}`)
            performance.measure(measureName, markName, `first-token-received-${event.requestId}`)
            const entry = performance.getEntriesByName(measureName)[0]
            if (entry) {
              logger.info(`[Perf] First token latency: ${Math.round(entry.duration)}ms`)
            }
          } catch { /* mark may not exist if buffer flushed late */ }
        }

        // ISS-20260424-001 TASK-002 — promote ephemeral launchpad session on
        // first delta (fire-and-forget; guarded against concurrent calls).
        // If the active session is not ephemeral, this is a cheap no-op.
        void promoteEphemeralOnFirstDelta(ctx.conversationId)

        // UAN-2026-06-04 (End-state B) — suppress nested subagent text/thinking.
        // A chunk tagged with parentToolUseId was produced by a nested Pi subagent
        // session. Nesting it under the spawn_subagent card was never wired, so it
        // leaked into the top-level stream rendered FLAT — and because the
        // orchestrator also restates the subagent result as the canonical answer,
        // every subagent's output appeared 2-3x with duplicate Thinking + multiple
        // "Processed" markers. The subagent's own card already represents its run;
        // the orchestrator's synthesis is the one user-facing copy. This matches the
        // Claude engine, which never streams subagent text to the UI.
        if (event.parentToolUseId) return

        if (event.type === 'thinking') {
          ctx.actor.send({ type: 'THINKING', text: event.content })
        } else {
          ctx.actor.send({ type: 'CHUNK', text: event.content })
        }
      },
      onToolStarting: (event) => {
        if (isStaleRequestId('onToolStarting', event.requestId, ctx.getCurrentRequestId())) return

        ctx.actor.send({
          type: 'TOOL_STARTING',
          toolId: event.toolId,
          name: event.name,
          parentToolUseId: event.parentToolUseId,
        })
      },
      onToolStart: (event) => {
        if (isStaleRequestId('onToolStart', event.requestId, ctx.getCurrentRequestId())) return

        ctx.actor.send({
          type: 'TOOL_START',
          toolId: event.toolId,
          name: event.name,
          input: event.input,
          parentToolUseId: event.parentToolUseId,
        })
      },
      onToolComplete: (event) => {
        if (isStaleRequestId('onToolComplete', event.requestId, ctx.getCurrentRequestId())) return

        ctx.actor.send({
          type: 'TOOL_COMPLETE',
          toolId: event.toolId,
          result: event.result,
          isError: event.isError,
          parentToolUseId: event.parentToolUseId,
        })
        // Milestone save: tool results are high-value data worth persisting
        ctx.onMilestoneSave?.('tool_complete')
      },
      onToolProgress: (event) => {
        if (isStaleRequestId('onToolProgress', event.requestId, ctx.getCurrentRequestId())) return

        ctx.actor.send({
          type: 'TOOL_PROGRESS',
          toolId: event.toolId,
          toolName: event.toolName,
          elapsedSeconds: event.elapsedSeconds,
          parentToolUseId: event.parentToolUseId,
        })
      },
      // IMPL-033: partial canvas tool-input JSON fragment (HTML streaming source).
      // The standard stale-requestId guard drops deltas from a cancelled turn so
      // they cannot mutate the canvas. ToolInputDeltaEvent carries no toolName, so
      // the machine event's optional toolName is left undefined.
      onToolInputDelta: (event) => {
        // ToolInputDeltaEvent.requestId is optional (IMPL-031); a delta with no
        // requestId can never match the live request and is dropped as stale —
        // the safe default (it cannot mutate the canvas of an unrelated turn).
        if (isStaleRequestId('onToolInputDelta', event.requestId ?? '', ctx.getCurrentRequestId())) return

        ctx.actor.send({
          type: 'TOOL_INPUT_DELTA',
          toolId: event.toolId,
          partialJson: event.partialJson,
          parentToolUseId: event.parentToolUseId,
        })
      },
      onUsageUpdate: (event) => {
        if (isStaleRequestId('onUsageUpdate', event.requestId, ctx.getCurrentRequestId())) return

        ctx.actor.send({
          type: 'USAGE_UPDATE',
          outputTokens: event.outputTokens,
        })
      },
      onContextTokens: (event) => {
        if (isStaleRequestId('onContextTokens', event.requestId, ctx.getCurrentRequestId())) return

        ctx.actor.send({
          type: 'SET_CONTEXT_TOKENS',
          inputTokens: event.inputTokens,
        })
      },
      onSessionComplete: async (event) => {
        if (isStaleRequestId('onSessionComplete', event.requestId, ctx.getCurrentRequestId())) return

        teardownRequest(ctx, event.requestId)

        const cacheRead = event.cacheReadTokens ?? 0
        const cacheCreation = event.cacheCreationTokens ?? 0
        const uncachedInput = event.inputTokens ?? 0
        const totalInput = uncachedInput + cacheCreation + cacheRead

        ctx.actor.send({
          type: 'COMPLETE',
          stopReason: event.stopReason ?? 'end_turn',
          sessionId: event.sessionId,
          runtimeSessionId: event.runtimeSessionId,
          costUsd: event.costUsd,
          tokenCount: event.tokenCount,
          // Total context window = uncached input + cache creation + cache read
          // Raw inputTokens alone is only the non-cached slice (e.g. 10 tokens),
          // while the actual context window includes all cached content (e.g. 241K tokens)
          inputTokens: totalInput,
          durationMs: event.durationMs,
          // Breakdown for context usage tooltip
          cacheReadTokens: cacheRead,
          cacheCreationTokens: cacheCreation,
          uncachedInputTokens: uncachedInput,
          outputTokens: event.outputTokens ?? 0,
          model: event.model || undefined,
          systemPromptTokensEstimate: event.systemPromptTokensEstimate ?? 0,
          // TASK-004: real engine context window for the live gauge (optional).
          contextWindow: event.contextWindow,
          traceId: event.traceId ?? null,
        })

        // Save conversation turn to database -- await to prevent data loss
        // on rapid session switching (previously fire-and-forget)
        try {
          await ctx.saveConversationTurn(undefined, {
            costUsd: event.costUsd,
            tokenCount: event.tokenCount,
            durationMs: event.durationMs,
            stopReason: event.stopReason,
            // Persist total context window tokens so restore shows correct bar
            // (same totalInput computed above for the COMPLETE actor event)
            inputTokens: totalInput,
            outputTokens: event.outputTokens ?? 0,
            // Keep breakdown for analytics
            cacheCreationTokens: event.cacheCreationTokens,
            cacheReadTokens: event.cacheReadTokens,
          })
        } catch (err) {
          // Database errors (e.g., "database is locked") should not cascade to the UI.
          // The conversation data is already in the XState context and will be retried
          // on the next intermediate save or session restore.
          logger.warn('[StreamingSession] Failed to save completed turn (non-fatal):', err)
        }

        // Spec 7 (B4): persist the Pi runtime identity only after the turn-save
        // attempt has had a chance to create the conversation row. Awaiting keeps
        // this stamp ahead of a deferred project switch; failures remain non-fatal
        // and defer classification to the first-resume probe.
        //
        // #609 FM-B / #613 review: the in-memory mirror consumes the identity
        // the stamp command PERSISTED (read back from the row), and only when
        // the stamp actually landed. Mirroring the raw event was wrong twice
        // over: on a failed/skipped stamp it advanced memory past the DB
        // (concrete 'pi' + id vs authoritative 'unknown' + NULL → every send
        // fail-closes until reopen, the exact FM-B wedge), and on turn 1 the
        // sidecar echoes the frontend's own stale kind while the stamper
        // classifies 'pi' — so the mirror stored 'unknown' on the very turn
        // FM-B is about. When no stamp lands, memory and DB both stay at
        // their prior matching state, which the send gate accepts.
        try {
          const { maybeStampRuntimeIdentityFromComplete } = await import('@/lib/ipc/conversation')
          const persisted = await maybeStampRuntimeIdentityFromComplete({
            conversationId: ctx.conversationId,
            runtimeSessionId: event.runtimeSessionId ?? null,
            runtimeKind: event.runtimeKind ?? null,
            legacySdkSessionId: event.legacySdkSessionId ?? null,
          })
          if (persisted) {
            ctx.setRuntimeIdentity?.(persisted)
          }
        } catch {
          // Best-effort identity persistence must not cascade to the UI.
        }

        // Apply deferred project link even if save or identity stamping failed.
        await applyPendingProjectAssignment(ctx.conversationId)
      },
      onSessionCancelled: async (event) => {
        if (isStaleRequestId('onSessionCancelled', event.requestId, ctx.getCurrentRequestId())) return

        teardownRequest(ctx, event.requestId)
        ctx.actor.send({ type: 'CANCEL' })
        // Best-effort: apply any pending project assignment (may fail if conversation
        // was never persisted, but cleans up the pendingProjectAssignments Map)
        await applyPendingProjectAssignment(ctx.conversationId)
      },
      onError: async (event) => {
        // Guard: if currentRequestId has already been cleared (by a prior terminal event
        // or a race with the synthetic SIDECAR_CRASHED event), ignore this event.
        // The synthetic crash error (code: "SIDECAR_CRASHED") uses the same guard —
        // it is harmlessly ignored if a real terminal event already cleared requestId.
        if (isStaleRequestId('onError', event.requestId, ctx.getCurrentRequestId())) return

        teardownRequest(ctx, event.requestId)

        // When the Pi engine emits upstreamErrorMessage (the raw provider error
        // string from AssistantMessage.errorMessage), prefer it over generic boilerplate.
        const pickProviderMessage = () => {
          const upstream = event.upstreamErrorMessage
          if (!upstream) return `[${event.code}] ${event.message}`
          const providerLabel = event.provider && event.model
            ? `${event.provider}/${event.model}`
            : event.provider || event.model || event.code
          const bucket = event.upstreamErrorCode
            ? ` [${event.upstreamErrorCode}]`
            : ''
          return `Provider error (${providerLabel})${bucket}: ${upstream}`
        }
        const errorMessage = pickProviderMessage()

        // Capture operational errors in Sentry.
        // Skip 4004 (model auto-switch) — expected flow, not an error.
        // Sentry.captureException is a no-op if Sentry hasn't initialized yet.
        if (event.code !== '4004') {
          const telemetry = buildStreamingErrorTelemetry(event, ctx.conversationId)
          Sentry.captureException(new Error(errorMessage), {
            tags: telemetry.tags,
            extra: telemetry.extra,
          });
        }

        // Auto-switch model on MODEL_RESTRICTED
        if (event.code === '4004') {
          const { setSelectedModel } = useChatSettingsStore.getState()
          setSelectedModel('claude-sonnet-4-6')
        }

        ctx.actor.send({
          type: 'ERROR',
          error: new Error(errorMessage),
        })

        // ISS-20260424-001 TASK-002 — if this was a launchpad ephemeral session
        // (never promoted via ensure_session_row) AND no messages were ever
        // rendered, drop the session from the store. Since ensure_session_row
        // was never called in the happy case, no DB row was written. Net effect:
        // a launchpad Pi failure produces ZERO ghost rows.
        //
        // Follow-up fix (residual-leak closure): even though ensure_session_row
        // is only supposed to run on first-delta success, the narrow window
        // between its IPC returning and promoteEphemeral's store update is a
        // theoretical failure path where a DB row could exist while the store
        // still reports ephemeral=true. Issue a best-effort
        // delete_empty_session_row cleanup IPC so that window is self-healing.
        // The Rust side is safety-gated on message_count == 0, so a real
        // persisted turn can never be removed.
        //
        // We check `ephemeral === true` (not just truthy) to avoid dropping
        // legitimate already-persisted sessions on mid-conversation errors.
        try {
          const storeState = useSessionStore.getState()
          const session = storeState.activeSession
          if (
            session &&
            session.conversationId === ctx.conversationId &&
            session.ephemeral === true
          ) {
            const actorSnapshot = ctx.actor.getSnapshot() as { context?: { messages?: unknown[] } }
            const messageCount = actorSnapshot.context?.messages?.length ?? 0
            if (messageCount === 0) {
              logger.debug(
                '[StreamingSession] Dropping ephemeral session after error (zero messages):',
                session.id,
              )
              storeState.setActiveSession(null)
              // Best-effort DB cleanup. Never throws (see deleteEmptySessionRow).
              const { deleteEmptySessionRow } = await import('@/lib/ipc/conversation')
              void deleteEmptySessionRow(session.id, session.conversationId)
            }
          }
        } catch (dropErr) {
          logger.warn('[StreamingSession] Failed to drop ephemeral session on error:', dropErr)
        }

        // Best-effort: apply any pending project assignment (cleans up Map even if apply fails)
        await applyPendingProjectAssignment(ctx.conversationId)
      },
      // Phase 6 (Epic A2): Permission request handler - CRITICAL for permission UI
      onPermissionRequest: (event) => {
        // CRITICAL: Use permissionRequestId (UUID) for responses, NOT requestId
        // The SDK waits for responses keyed by permissionRequestId
        logger.debug('[StreamingSession] onPermissionRequest received', {
          permissionRequestId: event.permissionRequestId,
          toolName: event.toolName,
          conversationId: event.conversationId,
          thisConversationId: ctx.conversationId,
        })
        ctx.actor.send({
          type: 'PERMISSION_REQUEST',
          // permissionRequestId is the UUID that SDK expects in response
          requestId: event.permissionRequestId,
          // toolId may be undefined from Rust sidecar - use requestId as fallback
          toolId: event.toolId ?? event.requestId,
          // #587 Phase C: path obligations + the scopes the runtime offers.
          resourceObligations: event.resourceObligations ?? null,
          toolName: event.toolName,
          toolKey: event.toolKey,
          serverName: event.serverName,
          projectPath: event.projectPath,
          // B6 (#587): the access profile the session was in when it asked,
          // so the prompt can say why it is asking.
          accessMode: event.accessMode,
          input: event.input,
          dangerLevel: event.dangerLevel,
          dangerPatterns: event.dangerPatterns,
          // CRITICAL: Include conversationId so FloatingPermissionOverlay can filter correctly
          conversationId: event.conversationId,
        })
        logger.debug('[StreamingSession] PERMISSION_REQUEST sent to XState actor')
      },
      // AskUserQuestion: Question request handler - for interactive user input
      onQuestionRequest: (event) => {
        logger.debug('[StreamingSession] onQuestionRequest:', event)
        ctx.actor.send({
          type: 'QUESTION_REQUEST',
          // questionRequestId is the UUID that SDK expects in response
          requestId: event.questionRequestId,
          conversationId: event.conversationId,
          questions: event.questions,
        })

        // Phase 5: Surface question in Command Center for cross-session visibility
        const firstQuestion = event.questions?.[0]
        if (firstQuestion) {
          const sessionMeta = useSessionStore.getState().recentSessions.find(
            (s) => s.conversationId === ctx.conversationId
          )
          useCommandCenterStore.getState().addAskUser({
            conversationId: ctx.conversationId,
            requestId: event.questionRequestId,
            question: firstQuestion.question,
            options: firstQuestion.options ?? [],
            sessionTitle: sessionMeta?.title || sessionMeta?.displayName || 'Untitled',
            timestamp: Date.now(),
          })
        }
      },
      // Phase 5: Auto-select project when Claude creates/modifies a PARA project
      onProjectContextChange: async (event) => {
        // Defensive guard: ignore events for other conversations in multi-session scenarios
        if (event.conversationId && event.conversationId !== ctx.conversationId) return

        logger.debug('[StreamingSession] onProjectContextChange:', event)

        const RETRY_DELAYS = [200, 500, 1000] // ms
        const { useProjectStore } = await import('@/stores/projectStore')

        // Helper: find project using segment-aware matching (pre-mortem tiger fix)
        const findProject = () => {
          const { allProjects } = useProjectStore.getState()
          return allProjects.find(p => {
            if (!p.path) return false
            const segments = p.path.split('/')
            return segments.includes(event.projectSlug)
          }) ?? null
        }

        // Helper: DEFER the auto project switch (Task 8D).
        // onProjectContextChange fires mid-turn (the emitting query still holds the
        // per-conversation lease), so the switch cannot run now. Record the resolved
        // project as pending; applyPendingProjectAssignment performs the single
        // transactional switch from onSessionComplete, AFTER the terminal turn is
        // durably saved and the runtime identity is stamped.
        const applyLink = async (project: { id: string; name: string; path?: string }) => {
          // #609 FM-A: the conversation's own project never queues a switch —
          // a manifest edit inside the current project used to queue a
          // same-project "switch" that archived the live Pi transcript on
          // every terminal turn. This is a queue-avoidance heuristic only:
          // `undefined` (store doesn't know the conversation) queues anyway,
          // and a queued same-project assignment is absorbed by the Rust
          // command's in-transaction no-op — the store is never trusted to
          // cancel persisted work (#613 review).
          if (currentProjectIdFor(ctx.conversationId) === project.id) {
            logger.debug(`[StreamingSession] Skipped own-project auto switch: ${project.name}`)
            return
          }
          storePendingProjectAssignment(ctx.conversationId, project.id, project.name, event.projectPath)
          logger.debug(`[StreamingSession] Deferred auto project switch: ${project.name}`)
        }

        try {
          // First attempt: project might already be synced
          await useProjectStore.getState().loadAllProjects()
          let project = findProject()

          if (project) {
            await applyLink(project)
            return
          }

          // Retry with backoff: paraSync may still be writing to SQLite
          for (const delay of RETRY_DELAYS) {
            await new Promise(resolve => setTimeout(resolve, delay))
            await useProjectStore.getState().loadAllProjects()
            project = findProject()

            if (project) {
              await applyLink(project)
              return
            }

            logger.debug(`[StreamingSession] Project not found after ${delay}ms retry`)
          }

          // All retries exhausted
          logger.warn(`[StreamingSession] Project not found after all retries: ${event.projectSlug}`)

          // Notify UI so ProjectSelector can show a hint
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('project-auto-assign-failed', {
              detail: {
                projectSlug: event.projectSlug,
                projectPath: event.projectPath,
                conversationId: ctx.conversationId,
              },
            }))

            // Final fallback: listen for the paraSync to complete
            // Guard: only one fallback listener per conversation (prevents accumulation
            // if onProjectContextChange is called twice with retries exhausted both times)
            if (!activeFallbackListeners.has(ctx.conversationId)) {
              activeFallbackListeners.add(ctx.conversationId)

              const onSynced = async (e: Event) => {
                const detail = (e as CustomEvent).detail
                if (detail?.entityType !== 'project') return

                // Re-check if the project we're looking for has arrived
                await useProjectStore.getState().loadAllProjects()
                const found = findProject()
                if (found) {
                  activeFallbackListeners.delete(ctx.conversationId)
                  window.removeEventListener('para-entity-synced', onSynced)
                  await applyLink(found)
                }
              }

              window.addEventListener('para-entity-synced', onSynced)

              // Safety: remove listener after 30s to prevent memory leak
              const fallbackTimeoutId = setTimeout(() => {
                activeFallbackListeners.delete(ctx.conversationId)
                window.removeEventListener('para-entity-synced', onSynced)
              }, 30_000)

              // Register cleanup with subscriptions so session teardown removes
              // both the DOM listener and timeout (prevents resource leak on unmount)
              subscriptions.add(() => {
                clearTimeout(fallbackTimeoutId)
                activeFallbackListeners.delete(ctx.conversationId)
                window.removeEventListener('para-entity-synced', onSynced)
              })
            }
          }
        } catch (error) {
          logger.error('[StreamingSession] onProjectContextChange error:', error)
        }
      },
      // Epic A5: Subagent start handler - for Task tool invocations
      onSubagentStart: (event) => {
        if (isStaleRequestId('onSubagentStart', event.requestId, ctx.getCurrentRequestId())) return
        logger.debug('[StreamingSession] onSubagentStart:', event)
        ctx.actor.send({
          type: 'SUBAGENT_START',
          toolId: event.toolId,
          agentType: event.agentType,
          description: event.description,
          isBackground: event.isBackground ?? false,
        })
      },
      // Epic A5: Subagent complete handler - Task tool result received
      onSubagentComplete: (event) => {
        if (isStaleRequestId('onSubagentComplete', event.requestId, ctx.getCurrentRequestId())) return
        logger.debug('[StreamingSession] onSubagentComplete:', event)
        ctx.actor.send({
          type: 'SUBAGENT_COMPLETE',
          toolId: event.toolId,
          agentId: event.agentId,
          sessionId: event.sessionId,
          isError: event.isError,
          durationMs: event.durationMs,
          cancelled: event.cancelled,
        })
        // Milestone save: subagent results are high-value data
        ctx.onMilestoneSave?.('subagent_complete')
      },
      // Phase 3: Task progress handlers (Agent Robustness)
      onTaskStarted: (event) => {
        if (isStaleRequestId('onTaskStarted', event.requestId, ctx.getCurrentRequestId())) return
        logger.debug('[StreamingSession] onTaskStarted:', event)
        ctx.actor.send({
          type: 'TASK_STARTED',
          taskId: event.taskId,
          toolUseId: event.toolUseId,
          agentType: event.agentType,
        })
      },
      onTaskProgress: (event) => {
        if (isStaleRequestId('onTaskProgress', event.requestId, ctx.getCurrentRequestId())) return
        logger.debug('[StreamingSession] onTaskProgress:', event)
        ctx.actor.send({
          type: 'TASK_PROGRESS',
          taskId: event.taskId,
          toolUseId: event.toolUseId,
          toolUses: event.toolUses,
          durationMs: event.durationMs,
          summary: event.summary,
          lastToolName: event.lastToolName,
        })
      },
      onTaskNotification: (event) => {
        if (isStaleRequestId('onTaskNotification', event.requestId, ctx.getCurrentRequestId())) return
        logger.debug('[StreamingSession] onTaskNotification:', event)
        ctx.actor.send({
          type: 'TASK_NOTIFICATION',
          taskId: event.taskId,
          toolUseId: event.toolUseId,
          status: event.status,
          summary: event.summary,
          totalTokens: event.totalTokens,
          toolUses: event.toolUses,
          durationMs: event.durationMs,
        })
      },
      // Phase 4: Rate limit events (Agent Robustness)
      onRateLimited: (event) => {
        if (isStaleRequestId('onRateLimited', event.requestId, ctx.getCurrentRequestId())) return
        logger.debug('[StreamingSession] onRateLimited:', event)
        ctx.actor.send({
          type: 'RATE_LIMITED',
          status: event.status,
          resetsAt: event.resetsAt,
          rateLimitType: event.rateLimitType,
          utilization: event.utilization,
        })
      },
      // Phase 3 (Billing): Balance warning events
      onBalanceWarning: (event) => {
        // Balance warning is fire-and-forget — no requestId filtering needed
        // since it may arrive after the query's requestId has been cleared
        logger.debug('[StreamingSession] onBalanceWarning:', event)
        ctx.actor.send({
          type: 'BALANCE_WARNING',
          level: event.level,
          message: event.message,
          balance: event.balance ?? 0,
          included: event.included ?? 0,
        })
      },
      // CCW (Claude Code Workflows) events — forward full payload to XState.
      // F-003b: canonical `onOrion*Update` handlers only (the legacy
      // `onCcw*Update` aliases were removed 2026-06-11, F-003b R3 cleanup).
      // The XState event payload type strings `CCW_FLOW_UPDATE` /
      // `CCW_QUEUE_UPDATE` / `CCW_LOOP_UPDATE` stay (deferred rename —
      // F-003c if ever needed; same discipline as F-003 IMPL-008 kept
      // `CCW_CLI_OUTPUT`). The Tauri channels
      // `orion://ccw/{flow,queue,loop}-update` are UNCHANGED per
      // clarification #4.
      onOrionFlowUpdate: (event) => {
        if (isStaleRequestId('onOrionFlowUpdate', event.requestId, ctx.getCurrentRequestId())) return
        const { requestId: _r, conversationId: _c, ...payload } = event
        ctx.actor.send({ type: 'CCW_FLOW_UPDATE', ...payload } as StreamingEvent)
      },
      onOrionQueueUpdate: (event) => {
        if (isStaleRequestId('onOrionQueueUpdate', event.requestId, ctx.getCurrentRequestId())) return
        const { requestId: _r, conversationId: _c, ...payload } = event
        ctx.actor.send({ type: 'CCW_QUEUE_UPDATE', ...payload } as StreamingEvent)
      },
      onOrionLoopUpdate: (event) => {
        if (isStaleRequestId('onOrionLoopUpdate', event.requestId, ctx.getCurrentRequestId())) return
        const { requestId: _r, conversationId: _c, ...payload } = event
        ctx.actor.send({ type: 'CCW_LOOP_UPDATE', ...payload } as StreamingEvent)
      },
      // F-003: CLI delegation output — forward to XState for activity stream.
      // Canonical handler post-IMPL-006: events ride `orion://cli/output`,
      // decoded from the `orionCliOutput` JSON tag (the legacy alias was
      // removed 2026-06-11, F-003 R3 cleanup). The XState event remains
      // `CCW_CLI_OUTPUT` until the activity-stream consumer is renamed
      // (deferred — F-003c).
      onOrionCliOutput: (event) => {
        if (isStaleRequestId('onOrionCliOutput', event.requestId, ctx.getCurrentRequestId())) return
        const { requestId: _r, conversationId: _c, ...payload } = event
        ctx.actor.send({ type: 'CCW_CLI_OUTPUT', ...payload } as StreamingEvent)
      },
      // Phase 4: Background delegation completion
      // CRITICAL (Tiger 7): NO requestId filtering — delegation events may arrive
      // after the parent query's requestId has been cleared by a new user message.
      onDelegationComplete: (event) => {
        logger.debug('[StreamingSession] onDelegationComplete:', event)
        const { requestId: _r, conversationId: _c, ...payload } = event
        ctx.actor.send({ type: 'DELEGATION_COMPLETE', ...payload } as StreamingEvent)

        // Auto-resume: inject delegation result into conversation so Orion can present it.
        // Fires for completed delegations with any summary (even empty — tells user it finished).
        // Also fires for failed delegations so user knows what went wrong.
        if (payload.status && payload.status !== 'stopped' && ctx.onDelegationResult) {
          const machineState = String(ctx.actor.getSnapshot().value)
          if (machineState === 'idle' || machineState === 'complete') {
            const tool = (payload.tool as string) || 'CLI'
            const summary = (payload.summary as string) || `Delegation to ${tool} ${payload.status} (no output captured)`
            setTimeout(() => ctx.onDelegationResult!(tool, summary), 600)
          }
        }
      },
      // PARA Pipeline events (Plan F) — forward to XState for future UI consumption
      onTaskPipelineUpdate: (event) => {
        if (isStaleRequestId('onTaskPipelineUpdate', event.requestId, ctx.getCurrentRequestId())) return
        ctx.actor.send({
          type: 'TASK_PIPELINE_UPDATE',
          taskId: event.taskId,
          stage: event.stage,
          agentId: event.agentId,
          timestamp: event.timestamp,
        })
      },
      onParaTaskProgress: (event) => {
        if (isStaleRequestId('onParaTaskProgress', event.requestId, ctx.getCurrentRequestId())) return
        ctx.actor.send({
          type: 'PARA_TASK_PROGRESS',
          taskId: event.taskId,
          message: event.message,
          filesChanged: event.filesChanged,
          testsPass: event.testsPass,
        })
      },
      onQueueUpdate: (event) => {
        if (isStaleRequestId('onQueueUpdate', event.requestId, ctx.getCurrentRequestId())) return
        ctx.actor.send({
          type: 'QUEUE_UPDATE',
          queueId: event.queueId,
          status: event.status,
          tasksCompleted: event.tasksCompleted,
          tasksRemaining: event.tasksRemaining,
        })
      },
    },
    ctx.conversationId // TIGER-7: Pass conversationId for event routing
  ).then((unsubscribe) => {
    // Track unsubscribe for cleanup
    subscriptions.add(unsubscribe)
    logger.debug(`[StreamingSession] Tauri events subscribed for conversationId: ${ctx.conversationId}`)
  })

  // Phase 2 (Session Resilience): Subscribe to compact boundary events for UI notification
  onCompactBoundary((event: CompactBoundaryEvent) => {
    if (event.conversationId !== ctx.conversationId) return

    logger.debug('[StreamingSession] Compact boundary:', {
      preTokens: event.preTokens,
      trigger: event.trigger,
    })
    ctx.actor.send({
      type: 'COMPACT_BOUNDARY',
      preTokens: event.preTokens,
      trigger: event.trigger,
    })
  }).then((unlisten) => {
    subscriptions.add(unlisten)
  })

  // Subscribe to compacting status events (follows onCompactBoundary pattern)
  onCompacting((event: CompactingEvent) => {
    if (event.conversationId !== ctx.conversationId) return

    logger.debug('[StreamingSession] Compaction in progress')
    ctx.actor.send({ type: 'COMPACTING' })
  }).then((unlisten) => {
    subscriptions.add(unlisten)
  })
}
