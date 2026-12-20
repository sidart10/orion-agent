/**
 * Thin wrapper around the Langfuse v5 client for the eval pipeline.
 *
 * Resolves @langfuse/client from the sidecar's node_modules to avoid
 * duplicating the dependency. Adds retry logic for transient API errors.
 */

import { createRequire } from 'module';
import { join } from 'path';

// Resolve @langfuse/client from sidecar's node_modules
const sidecarDir = process.env.ORION_SIDECAR_DIR
  || join(process.env.CLAUDE_PROJECT_DIR || '.', 'src-tauri', 'sidecar');
const require = createRequire(join(sidecarDir, 'node_modules', 'placeholder.js'));
const { LangfuseClient } = require('@langfuse/client');

/**
 * Determines if an error is retryable (429 rate limit or 5xx server error).
 */
function isRetryable(error) {
  const status = error?.statusCode || error?.status || error?.response?.status;
  if (status === 429) return true;
  if (status >= 500 && status < 600) return true;
  return false;
}

/**
 * Executes an async function with retry logic for transient errors.
 * @param {Function} fn - Async function to execute
 * @param {number} maxRetries - Maximum number of attempts (default 3)
 * @param {number} delayMs - Base delay between retries in ms (default 2000)
 * @returns {Promise<any>}
 */
async function withRetry(fn, maxRetries = 3, delayMs = 2000) {
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < maxRetries && isRetryable(error)) {
        console.log(
          `[LangfuseEvalClient] Retryable error (attempt ${attempt}/${maxRetries}), ` +
          `waiting ${delayMs}ms: ${error.message}`,
        );
        await new Promise(resolve => setTimeout(resolve, delayMs));
      } else if (!isRetryable(error)) {
        // Non-retryable error, throw immediately
        throw error;
      }
    }
  }
  throw lastError;
}

export class LangfuseEvalClient {
  /**
   * @param {{ publicKey: string, secretKey: string, baseUrl?: string }} params
   */
  constructor({ publicKey, secretKey, baseUrl }) {
    this.client = new LangfuseClient({
      publicKey,
      secretKey,
      baseUrl: baseUrl || 'https://us.cloud.langfuse.com',
    });
  }

  /**
   * Fetch a single trace by ID with retry logic.
   * @param {string} traceId
   * @returns {Promise<object>}
   */
  async fetchTrace(traceId) {
    return withRetry(() => this.client.api.trace.get(traceId));
  }

  /**
   * Fetch all observations for a trace with retry logic.
   * Requests all field groups to get full observation data.
   * @param {string} traceId
   * @returns {Promise<object>} - { data: ObservationV2[] }
   */
  async fetchObservations(traceId) {
    return withRetry(() =>
      this.client.api.observations.getMany({
        traceId,
        fields: 'core,basic,time,io,metadata,model,usage,metrics',
        limit: 1000,
      }),
    );
  }

  /**
   * List traces by session ID.
   * @param {string} sessionId
   * @param {number} limit
   * @returns {Promise<object>}
   */
  async listTracesBySession(sessionId, limit = 1) {
    return this.client.api.trace.list({ sessionId, limit });
  }

  /**
   * List traces with optional filters.
   * @param {{ tags?: string[], limit?: number, page?: number, fromTimestamp?: string }} params
   * @returns {Promise<{ data: object[], meta: object }>}
   */
  async listTraces(params = {}) {
    return withRetry(() => this.client.api.trace.list(params));
  }

  /**
   * Fetch scores for a trace.
   * @param {string} traceId
   * @returns {Promise<{ data: object[] }>}
   */
  async fetchScores(traceId) {
    return withRetry(() =>
      this.client.api.score.getMany({ traceId, limit: 100 }),
    );
  }

  /**
   * Create a score on a trace.
   * @param {{ traceId: string, name: string, value: number|string, dataType: string, comment?: string }} data
   */
  async createScore({ traceId, name, value, dataType, comment }) {
    this.client.score.create({ traceId, name, value, dataType, comment });
  }

  /**
   * Get the dashboard URL for a trace.
   * @param {string} traceId
   * @returns {Promise<string>}
   */
  async getTraceUrl(traceId) {
    return this.client.getTraceUrl(traceId);
  }

  /**
   * Flush all pending events.
   * @returns {Promise<void>}
   */
  async flush() {
    await this.client.flush();
  }

  /**
   * Gracefully shut down the client.
   * @returns {Promise<void>}
   */
  async shutdown() {
    await this.client.shutdown();
  }
}
