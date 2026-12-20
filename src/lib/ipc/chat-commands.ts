/**
 * Chat IPC Commands
 *
 * Tauri invoke wrappers for chat operations.
 * Extracted from chat.ts - these are stateless functions that call Rust backend.
 */

import { invoke } from '@tauri-apps/api/core'
import { logger } from '@/lib/logger'
import type { SendMessageOptions } from './chat-types'

// =============================================================================
// IPC Commands
// =============================================================================

/**
 * Send a chat message via Tauri IPC (TIGER-5: Multi-Sidecar Architecture)
 *
 * @param conversationId - The conversation ID for routing to correct sidecar
 * @param requestId - Client-generated request ID for event correlation
 * @param prompt - The user's message
 * @param options - Optional query options
 */
export async function sendMessage(
  conversationId: string,
  requestId: string,
  prompt: string,
  options?: SendMessageOptions
): Promise<void> {
  // Validate required parameters
  if (!conversationId) {
    throw new Error('conversationId is required for sendMessage')
  }
  if (!requestId || requestId === '') {
    throw new Error('requestId is required for sendMessage')
  }

  try {
    // Build invoke payload - only include defined values
    const invokePayload: Record<string, unknown> = {
      conversationId,
      requestId,
      prompt,
    }

    // Only add optional fields if they are defined
    if (options?.sessionId !== undefined) {
      invokePayload.sessionId = options.sessionId
    }
    if (options?.model !== undefined) {
      invokePayload.model = options.model
    }
    if (options?.maxTurns !== undefined) {
      invokePayload.maxTurns = options.maxTurns
    }
    // Always emit an explicit value. Legacy/direct callers without a bound
    // session safely normalize to Sandboxed at this final renderer boundary.
    invokePayload.accessMode = options?.accessMode ?? 'sandboxed'
    if (options?.timeoutTier !== undefined) {
      invokePayload.timeoutTier = options.timeoutTier
    }
    if (options?.maxThinkingTokens !== undefined) {
      invokePayload.maxThinkingTokens = options.maxThinkingTokens
    }
    if (options?.projectPath !== undefined) {
      invokePayload.projectPath = options.projectPath
    }
    if (options?.contentBlocks && options.contentBlocks.length > 0) {
      invokePayload.contentBlocks = options.contentBlocks
    }
    if (options?.effort !== undefined) {
      invokePayload.effort = options.effort
    }
    // Spec 7 (F2): resume-classifier inputs — run-pi-engine.mjs consumes
    // these off ctx.options for the probe/bridge short-circuit.
    if (options?.runtimeKind !== undefined && options.runtimeKind !== null) {
      invokePayload.runtimeKind = options.runtimeKind
    }
    if (options?.runtimeSessionId !== undefined && options.runtimeSessionId !== null) {
      invokePayload.runtimeSessionId = options.runtimeSessionId
    }
    if (options?.legacySdkSessionId !== undefined && options.legacySdkSessionId !== null) {
      invokePayload.legacySdkSessionId = options.legacySdkSessionId
    }
    if (options?.sessionType !== undefined) {
      invokePayload.sessionType = options.sessionType
    }
    if (options?.activeProjectName !== undefined) {
      invokePayload.activeProjectName = options.activeProjectName
    }
    // Phase 5B: Onboarding context for AI awareness
    if (options?.onboardingDisplayName !== undefined) {
      invokePayload.onboardingDisplayName = options.onboardingDisplayName
    }
    if (options?.onboardingCompletedSteps !== undefined) {
      invokePayload.onboardingCompletedSteps = options.onboardingCompletedSteps
    }
    // VAL-A5: Agent identity binding (top-level chat agent slug)
    if (options?.agentSlug !== undefined) {
      invokePayload.agentSlug = options.agentSlug
    }

    logger.debug('[sendMessage] Invoking send_message with:', JSON.stringify(invokePayload))

    await invoke('send_message', invokePayload)

    logger.debug('[sendMessage] send_message completed')
  } catch (error) {
    throw new Error(`Failed to send message: ${error}`)
  }
}

/**
 * Cancel an ongoing chat request
 *
 * @param requestId - The request ID to cancel
 */
export async function chatCancel(requestId: string): Promise<void> {
  try {
    // CRITICAL: Tauri v2 IPC converts Rust snake_case to JavaScript camelCase
    await invoke('chat_cancel', { requestId })
  } catch (error) {
    throw new Error(`Failed to cancel chat request: ${error}`)
  }
}

/**
 * Phase 6: Stop a running background SDK sub-agent
 * Routes through SidecarRegistry to the correct per-conversation sidecar.
 */
export async function stopBackgroundTask(conversationId: string, requestId: string, taskId: string): Promise<void> {
  if (!conversationId) {
    throw new Error('conversationId is required for stopBackgroundTask')
  }
  try {
    await invoke('stop_background_task', { conversationId, requestId, taskId })
  } catch (error) {
    throw new Error(`Failed to stop background task: ${error}`)
  }
}

/**
 * Check if the chat backend (sidecar) is ready
 *
 * @returns true if the sidecar is running and responsive
 */
export async function chatReady(): Promise<boolean> {
  try {
    const ready = await invoke<boolean>('chat_ready')
    return ready
  } catch {
    return false
  }
}
