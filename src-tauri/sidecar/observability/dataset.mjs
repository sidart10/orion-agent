/**
 * Dataset Handler - Langfuse dataset item creation
 * Extracted from sdk-runner.mjs (TD-009)
 */

import { emit, log } from '../protocol/emit.mjs';

/**
 * Handle dataset item creation command
 *
 * @param {object} command - Dataset command
 * @param {object|null} langfuseClient - Langfuse client instance
 */
export async function handleAddToDataset(command, langfuseClient = null) {
  const { datasetName, input, expectedOutput, metadata, traceId, observationId } = command;

  if (!langfuseClient) {
    log('Dataset add ignored - Langfuse disabled');
    emit({ type: 'datasetError', message: 'Langfuse disabled' });
    return;
  }

  if (!datasetName || !input) {
    log('Dataset add ignored - missing datasetName or input');
    emit({ type: 'datasetError', message: 'Missing datasetName or input' });
    return;
  }

  try {
    await langfuseClient.api.datasetItems.create({
      datasetName,
      input,
      expectedOutput,
      metadata,
      sourceTraceId: traceId,
      sourceObservationId: observationId,
    });

    log(`Dataset item created in ${datasetName}`);
    emit({ type: 'datasetItemCreated', datasetName, success: true });

    await langfuseClient.flush();
  } catch (error) {
    log(`Error creating dataset item: ${error.message}`);
    emit({ type: 'datasetError', message: error.message });
  }
}
