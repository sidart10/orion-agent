/**
 * Query Interrupts - Interrupt, Cancel, Rewind handlers
 * Extracted from sdk-runner.mjs (TD-009)
 */

import { emit, log } from '../protocol/emit.mjs';
import { getActiveQuery, deleteActiveQuery } from './active-queries.mjs';
import { cancelPermissionResponsesForOwner } from '../permissions/pending.mjs';

/**
 * Handle interrupt command
 */
export async function handleInterrupt(command) {
  const { id } = command;
  // B2 (#587): Interrupt is the command the Rust registry actually sends on
  // cancel (`cancel_owned_query` → SidecarCommand::Interrupt). Sweep every
  // prompt this query owns FIRST so a cancelled run never leaves a live
  // permission waiter — and a late Allow for it does nothing.
  const swept = cancelPermissionResponsesForOwner(
    id,
    'Permission request cancelled because the query was interrupted',
  );
  if (swept > 0) {
    log(`Interrupt ${id}: cancelled ${swept} pending permission prompt(s)`);
  }
  const q = getActiveQuery(id);

  if (q && typeof q.interrupt === 'function') {
    try {
      await q.interrupt();
      log(`Interrupted query ${id}`);
    } catch (error) {
      log(`Error interrupting query ${id}: ${error.message}`);
    }
  } else if (q && typeof q.close === 'function') {
    // #665: a Pi chat turn registers `{ close: () => controller.abort() }`
    // (engine/pi-query-lifecycle.mjs) and no interrupt(). Abort it here, or
    // Stop leaves the turn running to its natural end. The lifecycle emits
    // `cancelled` once the abort lands and removes its own handle, so this
    // handler does neither.
    try {
      q.close();
      log(`Interrupted query ${id} via close()`);
    } catch (error) {
      log(`Error closing query ${id}: ${error.message}`);
    }
  } else {
    log(`No active query with id ${id} to interrupt`);
  }
}

/**
 * Handle cancel command (SDK 0.2.15: Clean termination via close())
 */
export function handleCancel(command) {
  const { id } = command;
  cancelPermissionResponsesForOwner(id, 'Permission request cancelled with its query');
  const q = getActiveQuery(id);

  if (q && typeof q.close === 'function') {
    q.close();
    deleteActiveQuery(id);
    emit({ type: 'cancelled', id });
    log(`Cancelled query ${id} via close()`);
  } else if (q) {
    log(`Query ${id} has no close() method, attempting interrupt`);
    handleInterrupt(command);
  } else {
    log(`No active query with id ${id} to cancel`);
  }
}

/**
 * Handle rewind command (Task 8: File Checkpointing)
 */
export async function handleRewind(command) {
  const { id, userMessageId, dryRun = false } = command;
  const q = getActiveQuery(id);

  if (!q) {
    emit({
      type: 'error',
      id,
      code: '1001',
      message: 'No active query to rewind. The session may have ended.',
      recoverable: false,
    });
    return;
  }

  if (typeof q.rewindFiles !== 'function') {
    emit({
      type: 'error',
      id,
      code: '1001',
      message: 'rewindFiles not available. File checkpointing may not be enabled.',
      recoverable: false,
    });
    return;
  }

  try {
    log(`Rewinding files to userMessageId: ${userMessageId} (dryRun: ${dryRun})`);
    const result = await q.rewindFiles(userMessageId, { dryRun });

    emit({
      type: 'rewindResult',
      id,
      canRewind: result.canRewind ?? true,
      error: result.error,
      filesChanged: result.filesChanged,
      insertions: result.insertions,
      deletions: result.deletions,
      dryRun,
    });

    log(`Rewind ${dryRun ? '(dry-run) ' : ''}complete: ${result.filesChanged?.length ?? 0} files affected`);
  } catch (error) {
    emit({
      type: 'error',
      id,
      code: '1001',
      message: `Rewind failed: ${error.message}`,
      recoverable: false,
    });
  }
}
