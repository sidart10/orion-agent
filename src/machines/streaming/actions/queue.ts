/**
 * Queue Actions
 * Message Queue Feature
 *
 * Actions for managing the message queue (enqueue, dequeue, clear, remove, reorder).
 */

import { typedAssign as assign } from '../typed-assign'
import { FEATURES } from '@/lib/feature-flags'

// =============================================================================
// Queue Actions
// =============================================================================

/**
 * Enqueue a SEND message when the machine is busy (sending/streaming).
 * Respects maxQueueSize; sets queueOverflow if full.
 */
export const enqueueMessage = assign({
  pendingMessages: ({ context, event }) => {
    if (event.type !== 'SEND') return context.pendingMessages
    if (!FEATURES.ENABLE_MESSAGE_QUEUE) return context.pendingMessages
    if (context.pendingMessages.length >= context.maxQueueSize) {
      return context.pendingMessages // Don't add, overflow will be set
    }
    return [
      ...context.pendingMessages,
      {
        id: `queued_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        content: event.prompt,
        timestamp: Date.now(),
        contentBlocks: event.contentBlocks,
      },
    ]
  },
  queueOverflow: ({ context, event }) => {
    if (event.type !== 'SEND') return context.queueOverflow
    if (!FEATURES.ENABLE_MESSAGE_QUEUE) return context.queueOverflow
    if (context.pendingMessages.length >= context.maxQueueSize) {
      return true // Queue is full, mark overflow
    }
    return context.queueOverflow
  },
})

/**
 * Dequeue the first message from pendingMessages (FIFO).
 * Sets _dequeuedContent and adds a user message to messages array.
 * Clears queueOverflow on successful dequeue.
 */
export const dequeueMessage = assign({
  pendingMessages: ({ context }) => context.pendingMessages.slice(1),
  _dequeuedContent: ({ context }) => {
    const first = context.pendingMessages[0]
    return first ? first.content : null
  },
  _dequeuedContentBlocks: ({ context }) => {
    const first = context.pendingMessages[0]
    return first?.contentBlocks ?? null
  },
  messages: ({ context }) => {
    const first = context.pendingMessages[0]
    if (!first) return context.messages
    return [
      ...context.messages,
      {
        id: `user_${Date.now()}`,
        role: 'user' as const,
        content: first.content,
        timestamp: Date.now(),
        contentBlocks: first.contentBlocks,
      },
    ]
  },
  // Reset transient state for new dequeued message
  toolUses: () => [],
  activityStream: () => [],
  activeQuestion: () => null,
  pendingUserMessage: ({ context }) => {
    const first = context.pendingMessages[0]
    if (!first) return null
    return {
      id: `user_${Date.now()}`,
      role: 'user' as const,
      content: first.content,
      timestamp: Date.now(),
      contentBlocks: first.contentBlocks,
    }
  },
  queueOverflow: () => false,
})

/**
 * Set _dequeuedContent to null on unguarded COMPLETE (empty queue).
 */
export const clearDequeuedContent = assign({
  _dequeuedContent: () => null,
  _dequeuedContentBlocks: () => null,
})

/**
 * Clear the entire queue.
 */
export const clearQueue = assign({
  pendingMessages: () => [],
})

/**
 * Remove a specific message from the queue by ID.
 */
export const removeFromQueue = assign({
  pendingMessages: ({ context, event }) => {
    if (event.type !== 'REMOVE_FROM_QUEUE') return context.pendingMessages
    return context.pendingMessages.filter((m) => m.id !== event.messageId)
  },
})

/**
 * Reorder the queue by moving a message to a new index.
 */
export const reorderQueue = assign({
  pendingMessages: ({ context, event }) => {
    if (event.type !== 'REORDER_QUEUE') return context.pendingMessages
    const queue = [...context.pendingMessages]
    const fromIndex = queue.findIndex((m) => m.id === event.messageId)
    if (fromIndex === -1) return context.pendingMessages
    const [item] = queue.splice(fromIndex, 1)
    const clampedIndex = Math.max(0, Math.min(event.newIndex, queue.length))
    queue.splice(clampedIndex, 0, item)
    return queue
  },
})

/**
 * Mark that the queue was preserved after an error (for UI notification).
 * Only sets true when there are actually pending messages.
 */
export const markQueuePreservedOnError = assign({
  queuePreservedOnError: ({ context }) => context.pendingMessages.length > 0,
})

/**
 * Clear the queuePreservedOnError flag (on RETRY, SEND, RESET from error state).
 */
export const clearQueuePreservedOnError = assign({
  queuePreservedOnError: () => false,
})

/**
 * Re-insert a failed dequeued message at the FRONT of the queue.
 * Called when sendDequeued() IPC fails -- prevents data loss.
 */
export const requeueFailedMessage = assign({
  pendingMessages: ({ context, event }) => {
    if (event.type !== 'REQUEUE_FAILED_MESSAGE') return context.pendingMessages
    return [
      {
        id: `requeued_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        content: event.content,
        timestamp: Date.now(),
        contentBlocks: event.contentBlocks,
      },
      ...context.pendingMessages,
    ]
  },
})
