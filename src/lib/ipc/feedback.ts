/**
 * Feedback IPC Module
 *
 * Provides frontend API for sending user feedback to Langfuse
 * via the sidecar process.
 */

import { invoke } from '@tauri-apps/api/core';

/**
 * Payload for user feedback submission
 */
export interface FeedbackPayload {
  /** The Langfuse trace ID to attach feedback to */
  traceId: string;
  /** Rating value 0-1 (0 = thumbs down, 1 = thumbs up, 0.5 = neutral) */
  rating: number;
  /** Optional user comment explaining the rating */
  comment?: string;
  /** Required — the conversation ID for routing feedback through the sidecar */
  conversationId: string;
}

/**
 * Send user feedback to Langfuse via the sidecar
 *
 * @param payload - The feedback data to submit
 * @returns Promise that resolves when the command is sent
 * @throws Error if conversationId is not provided or if command fails
 *
 * @example
 * ```ts
 * // Thumbs up
 * await sendFeedback({
 *   conversationId: 'conv_123',
 *   traceId: 'trace_123',
 *   rating: 1
 * });
 *
 * // Thumbs down with comment
 * await sendFeedback({
 *   conversationId: 'conv_123',
 *   traceId: 'trace_123',
 *   rating: 0,
 *   comment: 'Response was not helpful'
 * });
 * ```
 */
export async function sendFeedback(payload: FeedbackPayload): Promise<void> {
  await invoke('send_feedback', {
    conversationId: payload.conversationId,
    traceId: payload.traceId,
    rating: payload.rating,
    comment: payload.comment,
  });
}

/**
 * Payload for adding an item to a Langfuse dataset
 */
export interface DatasetItemPayload {
  /** The conversation ID to route through */
  conversationId: string;
  /** Name of the dataset to add to */
  datasetName: string;
  /** The input data */
  input: unknown;
  /** Optional expected output */
  expectedOutput?: unknown;
  /** Optional additional metadata */
  metadata?: Record<string, unknown>;
  /** Optional trace ID to link the item to */
  traceId?: string;
}

/**
 * Add an item to a Langfuse dataset for training/evaluation
 *
 * @param payload - The dataset item data
 * @returns Promise that resolves when the command is sent
 *
 * @example
 * ```ts
 * await addToDataset({
 *   conversationId: 'conv_123',
 *   datasetName: 'qa-examples',
 *   input: { question: 'What is 2+2?' },
 *   expectedOutput: { answer: '4' },
 *   traceId: 'trace_123'
 * });
 * ```
 */
export async function addToDataset(payload: DatasetItemPayload): Promise<void> {
  await invoke('add_to_dataset', {
    conversationId: payload.conversationId,
    datasetName: payload.datasetName,
    input: payload.input,
    expectedOutput: payload.expectedOutput,
    metadata: payload.metadata,
    traceId: payload.traceId,
  });
}
