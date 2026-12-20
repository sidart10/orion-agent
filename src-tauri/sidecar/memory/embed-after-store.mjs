/**
 * Post-CLI-store embedding trigger.
 *
 * After a Bash tool completes with `orion knowledge store`, fires a
 * memory_embed_pending invoke to generate vector embeddings for the
 * newly-stored chunk. Fire-and-forget — never blocks the response.
 */

/**
 * Check if a Bash tool result indicates an `orion knowledge store` command ran.
 *
 * @param {string} toolName - Tool name (e.g., 'Bash')
 * @param {object} input - Tool input (e.g., { command: 'orion knowledge store ...' })
 * @param {boolean} isError - Whether the tool failed
 * @returns {boolean}
 */
export function isKnowledgeStoreCommand(toolName, input, isError) {
  if (toolName !== 'Bash') return false;
  if (isError) return false;
  const cmd = input?.command || '';
  // Anchor to command-start or shell operator to avoid matching inside echo/grep/comments.
  // Handles variable whitespace between tokens.
  return /(?:^|[;&|]\s*)orion\s+knowledge\s+store\b/.test(cmd);
}

/**
 * Trigger embedding generation for pending chunks.
 * Fire-and-forget — logs errors but never throws.
 *
 * @param {Function} invoke - Memory invoke bridge function
 * @param {Function} logFn - Logger function
 */
export async function triggerEmbedPending(invoke, logFn) {
  try {
    const result = await invoke('memory_embed_pending', { batchSize: 5 });
    if (result?.embedded > 0) {
      logFn(`[embed-after-store] Embedded ${result.embedded} pending chunks`);
    } else if (result?.skipped) {
      logFn('[embed-after-store] Skipped — fastembed not available');
    }
  } catch (err) {
    logFn(`[embed-after-store] Error (non-fatal): ${err.message}`);
  }
}
