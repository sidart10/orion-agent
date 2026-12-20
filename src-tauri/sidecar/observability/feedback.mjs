/**
 * Feedback Handler - User feedback for Langfuse
 * Extracted from sdk-runner.mjs (TD-009)
 */

import { emit, log } from '../protocol/emit.mjs';

/**
 * Handle user feedback command
 *
 * @param {object} command - Feedback command
 * @param {object|null} langfuseClient - Langfuse client instance
 */
export async function handleFeedback(command, langfuseClient = null) {
  const { traceId, rating, comment, conversationId } = command;

  if (!langfuseClient) {
    log('Feedback ignored - Langfuse disabled');
    emit({ type: 'feedbackError', message: 'Langfuse disabled' });
    return;
  }

  if (!traceId) {
    log('Feedback ignored - no traceId provided');
    emit({ type: 'feedbackError', message: 'No traceId provided' });
    return;
  }

  try {
    await langfuseClient.score.create({
      traceId,
      name: 'user-rating',
      value: rating,
      dataType: 'NUMERIC',
      comment: comment || undefined,
    });

    log(`Score created for trace ${traceId}: ${rating}`);
    emit({ type: 'feedbackCreated', id: conversationId || '', traceId, rating, success: true });

    await langfuseClient.flush();
  } catch (error) {
    log(`Error creating score: ${error.message}`);
    emit({ type: 'feedbackError', message: error.message });
  }
}
