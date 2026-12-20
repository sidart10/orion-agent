/**
 * StreamingSession - Wraps XState actor for Claude SDK streaming
 *
 * Extracted from useStreamingMachine hook to allow multiple sessions
 * to exist outside React component tree.
 *
 * Phase 1: Simplified version without ref-counting (Phase 2 concern)
 *
 * Pre-Mortem Mitigations:
 * - TIGER-D: Track subscriptions in Set, unsubscribe in destroy()
 * - TIGER-E: NO registerSession() call in constructor
 * - ELEPHANT-C: Persist state on streaming/complete/error, restore on creation
 */

import { createActor, Actor } from 'xstate'
import { streamingMachine, ChatMessage } from '@/machines/streamingMachine'
import { requestRegistry } from '@/lib/ipc/request-registry'
import { chatEventBuffer } from '@/lib/ipc/event-buffer'
import { chatCancel, sendMessage } from '@/lib/ipc/chat'
import { saveConversationTurnToDb } from './streaming-session/conversation-persistence'
import { invoke } from '@tauri-apps/api/core'
import { useSessionStore } from '@/stores/sessionStore'
import type { SerializedSessionState } from './session-storage'
import { logger } from '@/lib/logger'
import type { RuntimeKind } from '@/lib/ipc/conversation'
import { setupTauriEventSubscription as setupTauriEvents, type TauriEventContext, type TokenUsage } from './streaming-session/tauri-event-handlers'
import { serializeSessionState, parseAndValidateSnapshot, createRestoredActor, logRestoration } from './streaming-session/session-serialization'
import { FEATURES } from '@/lib/feature-flags'
import type { AccessMode } from '@/lib/access-mode'

// Re-export for convenience
export type { SerializedSessionState }

/**
 * IMPL-026 — serialize a captured canvas DOM selection into a structured
 * `<canvas_selection>{...JSON}</canvas_selection>` block.
 *
 * When the visual editor (IMPL-025) has captured an element and the user sends
 * the next chat message, ChatInput prepends this block to the user's text so the
 * agent receives the DOM context AND the instruction in the same turn (e.g.
 * "make this bolder" alongside the selector/styles/source it refers to).
 *
 * The payload is the validated `SelectionSelectInput`
 * (`{selector, computedStyle?, dataAttrs?, sourceFile?, textContent?}`) — the
 * exact shape `canvasStore.recordSelection` stores. We JSON-stringify it
 * verbatim (no lossy projection) so the agent sees every captured field.
 *
 * @param selection the captured selection from `canvasStore.lastSelection`
 * @returns a single-line-prefixed block ending in a newline, ready to prepend
 */
export function buildSelectionContextBlock(
  selection: import('@/lib/canvas/bridge').SelectionSelectInput,
): string {
  return `<canvas_selection>${JSON.stringify(selection)}</canvas_selection>\n\n`
}

export class StreamingSession {
  private actor: Actor<typeof streamingMachine>
  private sessionId: string
  private conversationId: string
  private currentRequestId: string | null = null
  private destroyed = false

  // Phase 4: SDK session ID for Claude conversation continuity
  // Spec 7 (B4): the engine runtime-session identity for resume. Renamed
  // from sdkSessionId — the legacy name survives only at compat/serializer
  // boundaries (SavedSessionState key, wire `sessionId` option).
  private runtimeSessionId: string | null = null
  private runtimeKind: RuntimeKind = 'unknown'
  private legacySdkSessionId: string | null = null

  // Project-Session Context Binding: absolute path to user's project directory
  private projectPath: string | null = null

  private accessMode: AccessMode = 'sandboxed'

  // Model selection: overrides DEFAULT_MODEL in sidecar when set
  private model: string | undefined = undefined

  // Effort level: controls model reasoning depth
  private effort: 'low' | 'medium' | 'high' | 'max' = 'high'

  // Session type for capture-evaluator hook branching
  private sessionType: string = 'adhoc'

  // Active project name for capture-evaluator hook task creation hints
  private activeProjectName: string | null = null

  // Onboarding display name for AI context (Phase 5B)
  private onboardingDisplayName: string | null = null

  // Onboarding completed step IDs, comma-separated (Phase 5B)
  private onboardingCompletedSteps: string | null = null

  // VAL-A5: Agent slug for top-level agent identity binding (selected
  // via LaunchpadView pill or composer agent-prefix pill). Read from
  // chatSettingsStore.selectedAgentSlug by useSessionIPC before each
  // send. Forwarded to sidecar as options.agentSlug so handler.mjs
  // can resolve AGENTS+SOUL+MEMORY for both engines.
  private agentSlug: string | undefined = undefined

  // PRE-MORTEM TIGER-D: Track subscriptions for cleanup
  private subscriptions: Set<() => void> = new Set()

  // FIX: Track pending user message for atomic save (ported from useStreamingMachine)
  private pendingUserMessage: ChatMessage | null = null

  // Last user message dispatched to the sidecar. Unlike pendingUserMessage it
  // survives the save, so retry() can re-send the failed turn under the SAME
  // id (messages are INSERT OR REPLACE by id — no duplicate row).
  private lastSentUserMessage: ChatMessage | null = null
  // Queue id of a dequeued message put back after its IPC send failed. retry() re-sends that
  // message itself (it is lastSentUserMessage), so it must drop this copy first or the queue
  // would send it a second time once the retried turn completes.
  private requeuedFailedMessageId: string | null = null

  // Timestamp for LRU eviction ordering in SessionManager.cleanupExcessStreamingSessions
  readonly createdAt: number = Date.now()

  // Device relink retry guard: max 1 auto-retry per message to prevent loops
  private deviceRelinkRetryCount = 0

  // Intermediate save: periodic + event-driven persistence during streaming
  private static readonly INTERMEDIATE_SAVE_INTERVAL_MS = 30_000
  private intermediateSaveTimer: ReturnType<typeof setInterval> | null = null
  private lastIntermediateSaveAt = 0
  private intermediateSaveInFlight = false
  private finalSaveStarted = false

  constructor(sessionId: string, conversationId: string) {
    this.sessionId = sessionId
    this.conversationId = conversationId

    // Create XState actor
    this.actor = createActor(streamingMachine, {
      input: { conversationId },
    })

    // Start actor
    this.actor.start()

    // TIGER-7 FIX: Subscribe to Tauri events with conversationId for proper routing
    // This replaces the old approach of registering in React components
    this.setupTauriEventSubscription()

    // TASK-13: Log session creation with IDs
    logger.debug(`[StreamingSession] Session created: sessionId=${this.sessionId}, conversationId=${this.conversationId}`)

    // PRE-MORTEM ELEPHANT-C: Subscribe to state changes for persistence + dequeue detection
    this.setupDequeueSubscription()
  }

  /**
   * Subscribe to actor state changes for persistence AND dequeue detection.
   * TIGER-PM2: Combines both concerns into a single subscription to avoid duplicates.
   *
   * Called from:
   * - constructor (new sessions)
   * - restore() (restored sessions — BUG FIX: was missing dequeue detection)
   */
  private setupDequeueSubscription(): void {
    const sub = this.actor.subscribe((snapshot) => {
      this.persistState(snapshot).catch((err) => {
        logger.error('[StreamingSession] Failed to persist state:', err)
      })

      // Auto-dequeue: detect machine transitioned to 'sending' with dequeued content
      if (snapshot.value === 'sending' && snapshot.context._dequeuedContent) {
        const content = snapshot.context._dequeuedContent
        const contentBlocks = snapshot.context._dequeuedContentBlocks ?? undefined
        // Clear _dequeuedContent immediately to prevent re-triggering
        this.actor.send({ type: 'CLEAR_DEQUEUED_CONTENT' })
        // Use queueMicrotask for deterministic scheduling (fires before next macrotask)
        queueMicrotask(() => {
          this.sendDequeued(content, contentBlocks).catch((err) => {
            logger.error('[StreamingSession] Dequeue send failed, requeuing message:', err)
            // FIX: Clear stale currentRequestId to prevent permanent hang.
            // Without this, all subsequent send() calls enqueue into a dead machine.
            // Matches the same cleanup pattern in send() (line 241).
            this.currentRequestId = null
            useSessionStore.getState().setActiveRequest(this.conversationId, false)
            // Requeue the message so user doesn't lose it, then signal error
            this.actor.send({ type: 'REQUEUE_FAILED_MESSAGE', content, contentBlocks })
            this.requeuedFailedMessageId = this.actor.getSnapshot().context.pendingMessages[0]?.id ?? null
            this.actor.send({ type: 'ERROR', error: err instanceof Error ? err : new Error(String(err)) })
          })
        })
      }
    })
    this.subscriptions.add(sub.unsubscribe)
  }

  /**
   * Set the runtime session id for conversation continuity (Phase 4;
   * Spec 7 B4 rename of setSdkSessionId). Called when:
   * - Loading an existing session (runtime_session_id, or the legacy
   *   sdk_session_id at the compat boundary)
   * - After first message completes and the engine returns a session id
   */
  setRuntimeSessionId(id: string | null): void {
    this.runtimeSessionId = id
    this.actor.send({ type: 'SET_RUNTIME_SESSION_ID', runtimeSessionId: id })
    logger.debug(`[StreamingSession] Set runtimeSessionId: ${id} for session ${this.sessionId}`)
  }

  /**
   * Spec 7 (B4): seed the full runtime identity (resume classifier inputs).
   */
  setRuntimeIdentity(identity: {
    runtimeSessionId?: string | null
    runtimeKind?: RuntimeKind | null
    legacySdkSessionId?: string | null
  }): void {
    if (identity.runtimeSessionId !== undefined) {
      this.setRuntimeSessionId(identity.runtimeSessionId)
    }
    if (identity.runtimeKind != null) this.runtimeKind = identity.runtimeKind
    if (identity.legacySdkSessionId !== undefined) this.legacySdkSessionId = identity.legacySdkSessionId
  }

  /**
   * Get the current runtime session id (for debugging/logging)
   */
  getRuntimeSessionId(): string | null {
    return this.runtimeSessionId
  }

  // #609/#613: the old `resetSdkSession()` (null runtimeSessionId so the
  // next send creates a fresh engine session) was REMOVED with the
  // project-switch reset machinery. A project switch preserves the runtime
  // identity end-to-end; clearing it in memory while the DB keeps it
  // fail-closes the next send. Nothing may null the in-memory identity
  // outside session teardown.

  /**
   * Set project path for agent working directory (Project-Session Context Binding)
   */
  setProjectPath(path: string | null): void {
    this.projectPath = path
  }

  /** Bind the public access profile for the next turn. */
  setAccessMode(mode: AccessMode): void {
    this.accessMode = mode
  }

  /**
   * Set model for next SDK query (overrides DEFAULT_MODEL in sidecar)
   */
  setModel(model: string | undefined): void {
    this.model = model
  }

  /**
   * Set effort level for next SDK query
   */
  setEffort(effort: 'low' | 'medium' | 'high' | 'max'): void {
    this.effort = effort
  }

  /**
   * Set session type for capture-evaluator hook branching
   */
  setSessionType(type: string): void {
    this.sessionType = type
  }

  /**
   * Set active project name for capture-evaluator hook task creation hints
   */
  setActiveProjectName(name: string | null): void {
    this.activeProjectName = name
  }

  /**
   * Set onboarding display name for AI context (Plan D Phase 5B)
   */
  setOnboardingDisplayName(name: string | null): void {
    this.onboardingDisplayName = name
  }

  /**
   * Set onboarding completed steps for AI context (Plan D Phase 5B)
   */
  setOnboardingCompletedSteps(steps: string | null): void {
    this.onboardingCompletedSteps = steps
  }

  /**
   * VAL-A5: Set the agent slug to bind this session to a specific agent
   * identity. The slug is forwarded to the sidecar with each send() and
   * sendDequeued() call; handler.mjs resolves AGENTS+SOUL+MEMORY and
   * injects them into the system prompt for both engine paths.
   * Pass `undefined` to clear the binding (default Orion voice).
   */
  setAgentSlug(slug: string | undefined): void {
    this.agentSlug = slug
  }

  /**
   * Send a message to Claude SDK
   * Returns the requestId for tracking
   */
  async send(content: string, contentBlocks?: import('@/lib/sdk/content-blocks').ContentBlockParam[]): Promise<string> {
    // GUARD: If there's an active request AND queue is enabled, delegate to XState queue.
    // The machine's SEND handler in streaming/sending states calls enqueueMessage.
    // Without FEATURES check, messages are silently dropped when queue is disabled
    // (enqueueMessage is a no-op when ENABLE_MESSAGE_QUEUE is false).
    if (this.currentRequestId !== null && FEATURES.ENABLE_MESSAGE_QUEUE) {
      this.actor.send({ type: 'SEND', prompt: content, contentBlocks })
      logger.debug(
        `[StreamingSession] Message queued (active request ${this.currentRequestId}): "${content.slice(0, 50)}..."`
      )
      return `queued_${crypto.randomUUID()}`
    }

    // No active request (or queue disabled) -- proceed with direct send
    // FIX: Capture user message for atomic save on completion
    // This matches the old useStreamingMachine behavior
    const timestamp = Date.now()
    const userMessage: ChatMessage = {
      id: `user_${timestamp}`,
      role: 'user',
      content,
      timestamp,
      // Phase 9: Store content blocks for display + DB persistence
      contentBlocks: contentBlocks?.length ? contentBlocks : undefined,
    }
    return this.dispatchTurn(userMessage, { type: 'SEND', prompt: content, contentBlocks })
  }

  /**
   * Run one turn through the IPC pipeline. `machineEvent` is the transition
   * into 'sending': SEND for a new message (adds the user bubble), RETRY for
   * re-sending a failed turn (no second bubble).
   */
  private async dispatchTurn(
    userMessage: ChatMessage,
    machineEvent:
      | { type: 'SEND'; prompt: string; contentBlocks?: import('@/lib/sdk/content-blocks').ContentBlockParam[] }
      | { type: 'RETRY' },
  ): Promise<string> {
    const content = userMessage.content
    const contentBlocks = userMessage.contentBlocks as
      | import('@/lib/sdk/content-blocks').ContentBlockParam[]
      | undefined
    const requestId = crypto.randomUUID()
    this.currentRequestId = requestId

    // Reset intermediate save state for new turn
    this.finalSaveStarted = false
    this.lastIntermediateSaveAt = 0

    this.pendingUserMessage = userMessage
    this.lastSentUserMessage = userMessage
    this.requeuedFailedMessageId = null

    // Phase 6: Mark conversation as having active request (for running indicator)
    // TIGER-1 FIX: Use conversationId (not sessionId) to match event routing
    useSessionStore.getState().setActiveRequest(this.conversationId, true)

    // Phase 8: Persist active request to DB for crash recovery
    // Uses write-behind batching (100ms) for performance
    requestRegistry.register(requestId, this.conversationId)

    // Register request with buffer
    chatEventBuffer.setCurrentRequest(requestId, this.sessionId)

    // Mark buffer ready (will flush any buffered events)
    chatEventBuffer.setReady()

    // Phase 5.3: Mark message send time for first-token latency measurement
    performance.mark(`message-sent-${requestId}`)

    // Transition machine to streaming state
    this.actor.send(machineEvent)

    // Call Tauri IPC to send message
    // TIGER-7 FIX: Use sendMessage from chat.ts for consistent parameter handling
    // Phase 4: Pass the runtime session id for conversation resume
    try {
      await sendMessage(this.conversationId, requestId, content, {
        // Wire compat name (Spec 7 M7 bound) — carries the runtime id.
        sessionId: this.runtimeSessionId ?? undefined,
        // Spec 7 (B4): resume-classifier inputs (run-pi-engine.mjs).
        runtimeKind: this.runtimeKind,
        runtimeSessionId: this.runtimeSessionId ?? undefined,
        legacySdkSessionId: this.legacySdkSessionId ?? undefined,
        model: this.model,
        // Enable extended thinking (minimum 1024, we use 10000 for thorough reasoning)
        // This allows Claude to "think through" complex problems before responding
        maxThinkingTokens: 10000,
        projectPath: this.projectPath ?? undefined,
        accessMode: this.accessMode,
        // Phase 9: Pass content blocks (images, PDFs) to IPC
        contentBlocks: contentBlocks?.length ? contentBlocks : undefined,
        effort: this.effort,
        // Phase 2.3: Session type for capture-evaluator hook branching
        sessionType: this.sessionType,
        activeProjectName: this.activeProjectName ?? undefined,
        // Phase 5B: Onboarding context for AI awareness
        onboardingDisplayName: this.onboardingDisplayName ?? undefined,
        onboardingCompletedSteps: this.onboardingCompletedSteps ?? undefined,
        // VAL-A5: Agent identity binding
        agentSlug: this.agentSlug,
      })

      logger.debug(`[StreamingSession] Sent message for ${this.sessionId}, requestId: ${requestId}, runtimeSessionId: ${this.runtimeSessionId ?? 'new'}`)

      return requestId
    } catch (err) {
      logger.error(`[StreamingSession] Failed to send message:`, err)
      // PRE-MORTEM TIGER-1: Clear currentRequestId on IPC failure.
      // Without this, the guard above sees a stale non-null currentRequestId
      // and ALL subsequent send() calls enqueue into a machine that never
      // receives IPC events — causing a permanent hang in 'sending' state.
      this.currentRequestId = null
      // Phase 6: Clear active request on error
      useSessionStore.getState().setActiveRequest(this.conversationId, false)
      this.actor.send({ type: 'ERROR', error: err instanceof Error ? err : new Error(String(err)) })
      throw err
    }
  }

  /**
   * Send a dequeued message through the full IPC pipeline.
   * TIGER-PM2: Called from the subscription when the machine auto-dequeues.
   * Reuses the IPC pipeline from send() but does NOT call actor.send({ type: 'SEND' })
   * because the machine has already transitioned to 'sending' via the guard.
   */
  private async sendDequeued(content: string, contentBlocks?: import('@/lib/sdk/content-blocks').ContentBlockParam[]): Promise<void> {
    // PRE-MORTEM TIGER-2: Guard against microtask race.
    // If send() executed between onSessionComplete clearing currentRequestId
    // and this microtask firing, a new request is already in flight.
    // Re-enqueue so the message isn't lost — it'll dequeue after the new request completes.
    if (this.currentRequestId !== null) {
      logger.warn('[StreamingSession] sendDequeued aborted: active request detected, re-enqueueing')
      this.actor.send({ type: 'REQUEUE_FAILED_MESSAGE', content, contentBlocks })
      return
    }

    const requestId = crypto.randomUUID()
    this.currentRequestId = requestId

    // Reset intermediate save state for new turn
    this.finalSaveStarted = false
    this.lastIntermediateSaveAt = 0

    const timestamp = Date.now()
    this.pendingUserMessage = {
      id: `user_${timestamp}`,
      role: 'user',
      content,
      timestamp,
      contentBlocks: contentBlocks?.length ? contentBlocks : undefined,
    }
    // A dequeued message is the turn now in flight: retry() must re-send it, not the turn
    // that ran before it.
    this.lastSentUserMessage = this.pendingUserMessage

    useSessionStore.getState().setActiveRequest(this.conversationId, true)
    requestRegistry.register(requestId, this.conversationId)
    chatEventBuffer.setCurrentRequest(requestId, this.sessionId)
    chatEventBuffer.setReady()

    try {
      await sendMessage(this.conversationId, requestId, content, {
        // Wire compat name (Spec 7 M7 bound) — carries the runtime id.
        sessionId: this.runtimeSessionId ?? undefined,
        // Spec 7 (B4): resume-classifier inputs (run-pi-engine.mjs).
        runtimeKind: this.runtimeKind,
        runtimeSessionId: this.runtimeSessionId ?? undefined,
        legacySdkSessionId: this.legacySdkSessionId ?? undefined,
        model: this.model,
        maxThinkingTokens: 10000,
        projectPath: this.projectPath ?? undefined,
        accessMode: this.accessMode,
        contentBlocks: contentBlocks?.length ? contentBlocks : undefined,
        effort: this.effort,
        sessionType: this.sessionType,
        activeProjectName: this.activeProjectName ?? undefined,
        // Phase 5B: Onboarding context for AI awareness
        onboardingDisplayName: this.onboardingDisplayName ?? undefined,
        onboardingCompletedSteps: this.onboardingCompletedSteps ?? undefined,
        // VAL-A5: Agent identity binding
        agentSlug: this.agentSlug,
      })

      logger.debug(`[StreamingSession] Sent dequeued message for ${this.sessionId}, requestId: ${requestId}`)
    } catch (err) {
      logger.error(`[StreamingSession] Failed to send dequeued message:`, err)
      this.currentRequestId = null
      useSessionStore.getState().setActiveRequest(this.conversationId, false)
      throw err
    }
  }

  // ===========================================================================
  // Message Queue Management (Phase 4)
  // ===========================================================================

  /**
   * Clear all queued messages.
   * Called by hook/UI when user wants to discard pending messages.
   */
  clearQueue(): void {
    this.actor.send({ type: 'CLEAR_QUEUE' })
  }

  /**
   * Remove a specific message from the queue by ID.
   * Called by hook/UI for selective queue management.
   */
  removeFromQueue(messageId: string): void {
    this.actor.send({ type: 'REMOVE_FROM_QUEUE', messageId })
  }

  /**
   * Get current XState state (for React hooks to observe)
   */
  getSnapshot() {
    return this.actor.getSnapshot()
  }

  /**
   * Subscribe to state changes (for React hooks)
   * PRE-MORTEM TIGER-D: Returns unsubscribe function + tracks subscription
   */
  subscribe(callback: (state: unknown) => void) {
    const subscription = this.actor.subscribe(callback)
    this.subscriptions.add(subscription.unsubscribe)
    return subscription.unsubscribe
  }

  /**
   * Cancel the current request
   * TIGER-9: Save partial progress before cancelling to prevent data loss
   * Calls IPC to cancel server-side, then sends CANCEL event to actor
   */
  async cancel(): Promise<void> {
    // TIGER-9: Save partial conversation before cancelling
    // This preserves any messages/tools received so far
    // FIX: Use readActivityStreamFromContext since finalizeMessage hasn't run yet
    const snapshot = this.actor.getSnapshot()
    const messages = snapshot.context?.messages
    if (messages && messages.length > 0) {
      try {
        await this.saveConversationTurn(undefined, undefined, {
          readActivityStreamFromContext: true,
        })
        logger.debug('[StreamingSession] TIGER-9: Saved partial conversation before cancel')
      } catch (err) {
        logger.error('[StreamingSession] Failed to save partial conversation:', err)
        // Continue with cancel even if save fails
      }
    }

    if (this.currentRequestId) {
      try {
        await chatCancel(this.currentRequestId)
      } catch (err) {
        logger.error('[StreamingSession] Cancel IPC failed:', err)
        // Continue to send CANCEL event even if IPC fails
      }
      // Phase 6: Clear active request on cancel
      useSessionStore.getState().setActiveRequest(this.conversationId, false)
      this.currentRequestId = null
    }
    this.actor.send({ type: 'CANCEL' })
  }

  /**
   * Retry the last failed request: re-send the last user message through the
   * IPC pipeline. Previously this only sent RETRY to the machine, which moved
   * it to 'sending' with no request behind it — the UI hung on "Retrying…".
   * The sidecar already rolled the failed turn off the Pi session
   * (rollbackLastFailedTurn), so the re-send replays cleanly.
   */
  async retry(): Promise<void> {
    if (this.currentRequestId !== null) return
    if (!this.actor.getSnapshot().matches('error')) return

    // Fall back to the transcript when the session was restored (no send yet
    // in this instance) — loaded messages carry their DB ids.
    const lastUser =
      this.lastSentUserMessage ??
      [...this.actor.getSnapshot().context.messages]
        .reverse()
        .find((m: ChatMessage) => m.role === 'user') ??
      null
    if (!lastUser) {
      logger.warn('[StreamingSession] retry: no user message to re-send')
      return
    }

    // A failed dequeue put its message back at the head of the queue; this retry re-sends
    // that message, so remove the queued copy or it would run a second time afterwards.
    const requeuedId = this.requeuedFailedMessageId
    if (
      requeuedId &&
      this.actor.getSnapshot().context.pendingMessages.some((m) => m.id === requeuedId)
    ) {
      this.actor.send({ type: 'REMOVE_FROM_QUEUE', messageId: requeuedId })
    }

    try {
      await this.dispatchTurn(lastUser, { type: 'RETRY' })
    } catch (err) {
      // dispatchTurn already moved the machine to 'error'
      logger.warn('[StreamingSession] retry failed:', err)
    }
  }

  /**
   * Reset the session state
   */
  reset(): void {
    this.currentRequestId = null
    this.actor.send({ type: 'RESET' })
  }

  /**
   * Phase 3: Mark that a /clear command is in-flight.
   * UI reset will happen when SDK confirms (COMPLETE event).
   */
  setPendingClear(): void {
    this.actor.send({ type: 'SET_PENDING_CLEAR' })
  }

  /**
   * Send permission response to XState machine
   * This clears the permission from pendingPermissions Map
   * Called after IPC response is sent to sidecar
   */
  sendPermissionResponse(requestId: string, allowed: boolean): void {
    this.actor.send({
      type: 'PERMISSION_RESPONDED',
      requestId,
      decision: allowed ? 'allow' : 'deny',
      timestamp: Date.now(),
    })
  }

  /**
   * Send question response to XState machine (AskUserQuestion feature)
   * This clears activeQuestion and updates activity stream status
   * Called after IPC response is sent to sidecar
   *
   * @param requestId - The question request ID
   * @param answers - Map of question text to answer value
   * @param skipped - Whether the user skipped the question
   */
  /**
   * Advance to next question in multi-question flow (AskUserQuestion feature)
   * Increments currentIndex and accumulates the answer without completing.
   * No IPC is sent — answers are accumulated locally until the final question.
   */
  sendQuestionAdvance(requestId: string, questionText: string, answerValue: string): void {
    this.actor.send({
      type: 'QUESTION_ADVANCE',
      requestId,
      questionText,
      answerValue,
    })
  }

  sendQuestionBack(): void {
    this.actor.send({ type: 'QUESTION_BACK' })
  }

  sendQuestionForward(): void {
    this.actor.send({ type: 'QUESTION_FORWARD' })
  }

  sendQuestionResponse(requestId: string, answers: Record<string, string>, skipped: boolean): void {
    this.actor.send({
      type: 'QUESTION_RESPONSE',
      requestId,
      answers,
      skipped,
    })
  }

  /**
   * TIGER-7 FIX: Set up Tauri event subscription with conversationId for proper routing
   * Events from backend include conversationId, so handlers must be registered with it
   *
   * Delegates to extracted module: streaming-session/tauri-event-handlers.ts
   */
  private setupTauriEventSubscription(): void {
    const ctx: TauriEventContext = {
      conversationId: this.conversationId,
      getCurrentRequestId: () => this.currentRequestId,
      setCurrentRequestId: (id: string | null) => { this.currentRequestId = id },
      actor: this.actor,
      saveConversationTurn: (runtimeSessionId?: string, tokenUsage?: TokenUsage) =>
        this.saveConversationTurn(runtimeSessionId, tokenUsage),
      setProjectPath: (path: string | null) => this.setProjectPath(path),
      // #609 FM-B: keep the in-memory identity in lockstep with the DB stamp so
      // the next send echoes the authoritative runtimeKind to the fail-closed gate.
      setRuntimeIdentity: (identity) => this.setRuntimeIdentity(identity),
      // Intermediate save lifecycle
      onStreamingStarted: () => this.startIntermediateSaveTimer(),
      onStreamingStopped: () => this.stopIntermediateSaveTimer(),
      onMilestoneSave: (trigger) => {
        this.performIntermediateSave(trigger).catch((err) => {
          logger.warn(`[StreamingSession] Milestone save failed (${trigger}):`, err)
        })
      },
      // Phase 4: Auto-resume conversation when background delegation completes
      onDelegationResult: (tool: string, summary: string) => {
        const truncated = summary.length > 4000 ? summary.slice(0, 4000) + '\n\n[...truncated]' : summary
        logger.info(`[StreamingSession] Auto-resuming with delegation result from ${tool} (${summary.length} chars)`)
        this.send(
          `[Background delegation to ${tool} just completed. Here is the result:\n\n${truncated}\n\nPlease present the key findings to the user concisely.]`
        ).catch((err) => {
          logger.warn(`[StreamingSession] Failed to auto-resume with delegation result:`, err)
        })
      },
      // Auto-recovery: retry last message after successful device relink
      onDeviceRelinked: () => {
        if (this.deviceRelinkRetryCount >= 1) {
          logger.warn('[StreamingSession] Device relink retry limit reached, not retrying')
          return
        }
        this.deviceRelinkRetryCount++
        const lastMsg = this.pendingUserMessage
        if (lastMsg?.content) {
          logger.info(`[StreamingSession] Retrying message after device relink: "${lastMsg.content.slice(0, 50)}..."`)
          // Small delay to let the relink propagate to the proxy
          setTimeout(() => {
            this.send(lastMsg.content, lastMsg.contentBlocks).catch((err) => {
              logger.warn('[StreamingSession] Failed to retry after device relink:', err)
            })
          }, 500)
        }
      },
    }
    setupTauriEvents(ctx, this.subscriptions)
  }

  /**
   * Load messages into the session (for session restoration)
   */
  loadMessages(messages: ChatMessage[]): void {
    this.actor.send({ type: 'LOAD_MESSAGES', messages })
  }

  /**
   * Restore activity stream from persistence (Phase 4)
   *
   * Sends RESTORE_ACTIVITY_STREAM event to XState machine.
   * Used when switching to a session with a previously-saved activity stream.
   *
   * @param activityStreamJson - JSON string from database (activity_stream column)
   */
  restoreActivityStream(activityStreamJson: string | undefined | null): void {
    if (!activityStreamJson) {
      return
    }

    try {
      const items = JSON.parse(activityStreamJson)
      if (Array.isArray(items)) {
        this.actor.send({ type: 'RESTORE_ACTIVITY_STREAM', items })
      } else {
        logger.warn('[StreamingSession] restoreActivityStream: parsed value is not an array')
      }
    } catch (error) {
      logger.warn('[StreamingSession] restoreActivityStream: JSON parse error:', error)
    }
  }

  /**
   * Restore context input token count for context usage bar.
   * Called when switching to a session with persisted token data.
   */
  restoreContextTokens(inputTokens: number, breakdown?: {
    cacheReadTokens: number
    cacheCreationTokens: number
    uncachedInputTokens: number
    outputTokens: number
    costUsd: number
    model: string | null
    systemPromptTokensEstimate: number
  }): void {
    if (inputTokens > 0) {
      this.actor.send({ type: 'RESTORE_CONTEXT_TOKENS', inputTokens, breakdown })
    }
  }

  /**
   * Save conversation turn to database
   * FIX: Ported from useStreamingMachine.ts - was missing in new architecture
   *
   * Saves both user message and assistant message atomically.
   * Called after COMPLETE event is sent to XState.
   *
   * Phase 3: Extended to accept tokenUsage for token/cost persistence
   *
   * Delegates to extracted module: streaming-session/conversation-persistence.ts
   */
  private async saveConversationTurn(
    runtimeSessionId?: string,
    tokenUsage?: {
      costUsd?: number
      tokenCount?: number
      durationMs?: number
      stopReason?: string
      inputTokens?: number
      outputTokens?: number
      cacheCreationTokens?: number
      cacheReadTokens?: number
    },
    options?: {
      readActivityStreamFromContext?: boolean
    },
  ): Promise<void> {
    // Signal that the final save is happening -- intermediate saves should bail
    this.finalSaveStarted = true
    this.stopIntermediateSaveTimer()

    // Reset device relink retry counter on successful completion
    this.deviceRelinkRetryCount = 0

    // RACE FIX: Capture the reference BEFORE the async gap.
    // If sendDequeued() fires during the await and overwrites
    // this.pendingUserMessage, we must NOT null it out.
    const messageBeingSaved = this.pendingUserMessage

    const saved = await saveConversationTurnToDb(
      this.conversationId,
      messageBeingSaved,
      this.actor,
      runtimeSessionId,
      tokenUsage,
      options,
    )
    if (saved && this.pendingUserMessage === messageBeingSaved) {
      // Only clear if no other code path has replaced it
      this.pendingUserMessage = null
    } else if (saved) {
      logger.debug('[StreamingSession] pendingUserMessage replaced during save, not clearing')
    }
  }

  /**
   * Check if session has an active request
   * Used by SessionManager to prevent premature cleanup
   */
  hasActiveRequest(): boolean {
    return this.currentRequestId !== null
  }

  /**
   * Get current request ID (for logging/debugging)
   */
  getCurrentRequestId(): string | null {
    return this.currentRequestId
  }

  /**
   * Get the current actor snapshot (for state inspection without subscribing).
   * Used by useStreamingSession to check if actor has in-flight work before loading messages.
   */
  getActorSnapshot() {
    return this.actor.getSnapshot()
  }

  /**
   * Persist XState state snapshot to database
   * PRE-MORTEM ELEPHANT-C: Survive page refresh with streaming state intact
   *
   * NOTE: This is a no-op stub. The update_session_state command is not implemented yet.
   * State persistence will be added in a future epic (Epic 6+).
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- XState snapshot type is opaque, no public type available
  private async persistState(_snapshot: any): Promise<void> {
    // DEFERRED(Epic-6): State persistence via update_session_state command
    // For now, this is a no-op to avoid console errors
  }

  /**
   * Restore state from database (call before starting session)
   * PRE-MORTEM ELEPHANT-C: Restore streaming state after page refresh
   */
  static async restoreState(conversationId: string): Promise<unknown | null> {
    try {
      const stateJson = await invoke<string>('get_session_state', { conversationId })
      return stateJson ? JSON.parse(stateJson) : null
    } catch (err) {
      logger.error('[StreamingSession] State restore failed:', err)
      return null
    }
  }

  // ===========================================================================
  // Phase 2: Serialization for Tiered Storage
  // ===========================================================================

  /**
   * Serialize session state for warm tier storage
   * Called during hot->warm demotion
   *
   * Uses XState v5's getPersistedSnapshot() for machine state serialization.
   *
   * TIGER-1 Mitigation: Includes activityStream to survive tier transitions.
   *
   * Delegates to extracted module: streaming-session/session-serialization.ts
   */
  serialize(): SerializedSessionState {
    return serializeSessionState(
      this.sessionId,
      this.conversationId,
      this.runtimeSessionId,
      this.actor,
      this.pendingUserMessage,
    )
  }

  /**
   * Restore session from serialized state
   * Called during warm->hot promotion
   *
   * Uses XState v5's constructor-based restoration pattern:
   * createActor(machine, { snapshot }) instead of actor.send({ type: 'RESTORE' })
   *
   * Delegates to extracted module: streaming-session/session-serialization.ts
   *
   * @throws Error if snapshot is corrupted or invalid
   */
  static restore(state: SerializedSessionState): StreamingSession {
    // Parse and validate the snapshot (throws on failure)
    const snapshot = parseAndValidateSnapshot(state)

    // Create session instance (this creates a default actor)
    const session = new StreamingSession(state.sessionId, state.conversationId)

    // Stop the default actor (we'll replace it with restored one)
    session.actor.stop()

    // Clear subscriptions from default actor
    session.subscriptions.clear()

    // Create restored actor from snapshot
    session.actor = createRestoredActor(state.conversationId, snapshot)

    // Re-setup Tauri event subscriptions (cleared when old actor stopped)
    session.setupTauriEventSubscription()

    // Re-setup state persistence + dequeue detection subscription
    // BUG FIX: Previously only wired persistState, missing dequeue detection.
    // This caused restored sessions to never send queued messages.
    session.setupDequeueSubscription()

    // Restore other session state
    // Compat serializer boundary: the SavedSessionState key stays
    // `sdkSessionId` so existing saved states restore (Spec 7 B4).
    session.setRuntimeSessionId(state.sdkSessionId)
    session.pendingUserMessage = state.pendingUserMessage

    logRestoration(state.sessionId, state.messages.length, snapshot)

    return session
  }

  // ===========================================================================
  // Intermediate Save: Periodic + Event-Driven Persistence During Streaming
  // ===========================================================================

  /**
   * Start periodic intermediate save timer.
   * Called when streaming begins (STREAM_START event received).
   * Timer fires every INTERMEDIATE_SAVE_INTERVAL_MS and persists current state.
   */
  startIntermediateSaveTimer(): void {
    if (this.intermediateSaveTimer !== null) return

    this.intermediateSaveTimer = setInterval(() => {
      this.performIntermediateSave('periodic').catch((err) => {
        logger.warn('[StreamingSession] Periodic intermediate save failed:', err)
      })
    }, StreamingSession.INTERMEDIATE_SAVE_INTERVAL_MS)

    logger.debug(
      `[StreamingSession] Started intermediate save timer (${StreamingSession.INTERMEDIATE_SAVE_INTERVAL_MS}ms)`
    )
  }

  /**
   * Stop the intermediate save timer.
   * Called on COMPLETE, CANCEL, ERROR, or session destroy.
   */
  stopIntermediateSaveTimer(): void {
    if (this.intermediateSaveTimer !== null) {
      clearInterval(this.intermediateSaveTimer)
      this.intermediateSaveTimer = null
      logger.debug('[StreamingSession] Stopped intermediate save timer')
    }
  }

  /**
   * Perform an intermediate save of the current streaming turn.
   *
   * Key differences from final save (saveConversationTurn):
   * - Does NOT clear pendingUserMessage (turn is still in progress)
   * - Reads activityStream from context (finalizeMessage hasn't run)
   * - Silently returns on failure (non-fatal)
   * - Guards against concurrent saves with intermediateSaveInFlight
   *
   * Pre-mortem Tiger 2: Captures pendingUserMessage into local const
   * to prevent cross-turn mismatch if sendDequeued fires during async gap.
   */
  async performIntermediateSave(
    trigger: 'periodic' | 'tool_complete' | 'subagent_complete'
  ): Promise<void> {
    // Guard: Don't save if final save has started
    if (this.finalSaveStarted) {
      logger.debug('[StreamingSession] Intermediate save skipped (final save started)')
      return
    }

    // Guard: Capture pendingUserMessage BEFORE any async gap (Tiger 2 mitigation)
    const userMsg = this.pendingUserMessage
    if (!userMsg) return

    // Guard: Skip if another intermediate save is in flight
    if (this.intermediateSaveInFlight) {
      logger.debug('[StreamingSession] Intermediate save skipped (in-flight)')
      return
    }

    // Guard: Throttle -- don't save more often than every 10 seconds
    const now = Date.now()
    if (now - this.lastIntermediateSaveAt < 10_000) {
      logger.debug(`[StreamingSession] Intermediate save throttled (trigger=${trigger})`)
      return
    }

    this.intermediateSaveInFlight = true
    this.lastIntermediateSaveAt = now

    try {
      const snapshot = this.actor.getSnapshot()

      // Only save if we're in a streaming-related state
      const state = snapshot.value
      if (state !== 'streaming' && state !== 'sending') {
        return
      }

      // Find the current assistant message
      const assistantMessages = snapshot.context.messages.filter(
        (m: ChatMessage) => m.role === 'assistant'
      )
      const lastAssistantMessage = assistantMessages[assistantMessages.length - 1]
      if (!lastAssistantMessage) return

      // Skip if assistant message has no content yet
      if (!lastAssistantMessage.content && (!lastAssistantMessage.toolUses || lastAssistantMessage.toolUses.length === 0)) {
        return
      }

      // Use the shared save function with readActivityStreamFromContext
      // since finalizeMessage hasn't run during streaming
      await saveConversationTurnToDb(
        this.conversationId,
        userMsg,
        this.actor,
        undefined,
        undefined, // no tokenUsage for intermediate saves
        { readActivityStreamFromContext: true },
      )

      logger.debug(
        `[StreamingSession] Intermediate save completed (trigger=${trigger}, ` +
        `content=${lastAssistantMessage.content?.length ?? 0} chars, ` +
        `tools=${lastAssistantMessage.toolUses?.length ?? 0})`
      )
    } catch (err) {
      logger.warn('[StreamingSession] Intermediate save failed:', err)
    } finally {
      this.intermediateSaveInFlight = false
    }
  }

  /**
   * Destroy session (cleanup)
   * IMPORTANT: Only call when session is no longer needed
   * PRE-MORTEM TIGER-D: Cleanup all subscriptions to prevent leaks
   */
  destroy(): void {
    // Idempotent - only destroy once
    if (this.destroyed) {
      return
    }
    this.destroyed = true

    // TASK-13: Log destroy start with subscription count
    const subscriptionCount = this.subscriptions.size
    logger.debug(`[StreamingSession] Destroying session: sessionId=${this.sessionId}, subscriptions=${subscriptionCount}`)

    // Stop intermediate save timer
    this.stopIntermediateSaveTimer()

    // Clean up any pending requests
    if (this.currentRequestId) {
      requestRegistry.unregister(this.currentRequestId)
      this.currentRequestId = null
    }

    // PRE-MORTEM TIGER-D: Unsubscribe all tracked subscriptions
    for (const unsubscribe of this.subscriptions) {
      try {
        unsubscribe()
      } catch (err) {
        logger.error('[StreamingSession] Error unsubscribing:', err)
      }
    }
    this.subscriptions.clear()

    // Reset event buffer to reject future events
    chatEventBuffer.reset()

    // Stop actor
    this.actor.stop()

    // TASK-13: Log cleanup completion
    logger.debug(`[StreamingSession] Destroyed session: sessionId=${this.sessionId}, cleanup complete`)
  }
}
