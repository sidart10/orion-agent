/**
 * Tool Span Tracking - Active tool spans for Langfuse
 * Extracted from sdk-runner.mjs (TD-009)
 */

import { log } from '../protocol/emit.mjs';
import { TOOL_SPAN_TIMEOUT_MS } from '../config/constants.mjs';

// Track active tool spans for completion matching
const activeToolSpans = new Map();

export function getActiveToolSpans() { return activeToolSpans; }

/**
 * Create cleanup interval for stale tool spans
 * Returns the interval ID so it can be cleared on shutdown
 */
export function createToolSpanCleanupInterval() {
  return setInterval(() => {
    const now = Date.now();
    for (const [toolId, toolData] of activeToolSpans) {
      if (now - toolData.startTime > TOOL_SPAN_TIMEOUT_MS) {
        log(`Cleaning up stale tool span: ${toolId}`);
        if (toolData.span?.update) {
          toolData.span.update({ level: 'WARNING', statusMessage: 'Tool timeout' });
          toolData.span.end();
        }
        activeToolSpans.delete(toolId);
      }
    }
  }, 60000);
}
