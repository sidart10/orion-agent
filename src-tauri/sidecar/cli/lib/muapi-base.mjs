/**
 * muapi.ai Base Client -- shared POST + poll plumbing.
 * All domain clients (music, enhance, effects, avatar, muapi-image, muapi-video) extend this.
 *
 * Constructor: (proxyUrl, deviceId) -- same as ImageClient/VideoClient.
 * All requests route through CF Worker at {proxyUrl}/muapi.
 *
 * Core transport (used by all domain clients):
 *   _submit(modelSlug, params)          -- POST /api/v1/{slug} -> { requestId }
 *   _poll(requestId, opts)              -- GET /api/v1/predictions/{id}/result -> completed output
 *   _submitAndPoll(modelSlug, params, opts) -- submit + poll combined
 *   upload(filePath)                    -- POST /api/v1/upload_file -> hosted URL
 *   _downloadOutput(url, outputDir, ext)     -- Download result URL to PARA-aware dir
 *   _resolveInput(localPathOrUrl)       -- If local file -> upload(); if URL -> pass through
 *
 * SECURITY: proxyUrl and deviceId are held privately. They MUST NOT appear in
 * return values, logs, error messages, or metadata.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join, basename, extname } from 'path';
import { resolveMediaOutputDir, generateFilename } from './output-resolver.mjs';
import { withRetry } from './retry.mjs';

// =============================================================================
// DEFAULTS
// =============================================================================

/** Default poll configuration. Domain clients can override per-call.
 *  muapi's official scripts use MAX_WAIT=300s (images) / 600s (video).
 *  150 attempts × 2s = 300s max wait -- matches muapi's image default. */
const POLL_DEFAULTS = {
  maxAttempts: 150,
  interval: 2000,
};

// =============================================================================
// MUAPI BASE
// =============================================================================

export class MuapiBase {
  /**
   * @param {string} proxyUrl -- Orion CF Worker proxy base URL
   * @param {string} deviceId -- Device identifier (Worker swaps with real MUAPI_API_KEY)
   */
  constructor(proxyUrl, deviceId) {
    if (!proxyUrl || !deviceId) {
      throw new Error('muapi client requires proxy configuration');
    }
    /** @private */
    this._baseUrl = `${proxyUrl}/muapi`;
    /** @private */
    this._headers = {
      'x-api-key': deviceId,
      'Content-Type': 'application/json',
    };
  }

  // ===========================================================================
  // CORE TRANSPORT
  // ===========================================================================

  /**
   * Submit a prediction request to a muapi model.
   *
   * @param {string} modelSlug -- e.g. 'suno-create-music', 'flux-kontext-dev-t2i'
   * @param {object} params    -- Model-specific parameters (prompt, image_url, etc.)
   * @returns {Promise<string>} requestId for polling
   * @throws {Error} On HTTP error or missing requestId
   */
  async _submit(modelSlug, params) {
    const url = `${this._baseUrl}/api/v1/${modelSlug}`;

    const doRequest = async () => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { ...this._headers },
        body: JSON.stringify(params),
      });

      if (!response.ok) {
        const errBody = await _safeParseBody(response);
        throw new Error(
          `${response.status}: ${_describeError(errBody, response.statusText)}`
        );
      }

      return response.json();
    };

    const retryableRequest = withRetry(doRequest, {
      maxAttempts: 3,
      baseDelay: 2.0,
      maxDelay: 30.0,
      retryableCodes: [429, 500, 502, 503],
    });

    const result = await retryableRequest();
    const requestId = result.requestId || result.request_id || result.id;

    if (!requestId) {
      throw new Error(
        `Submit to ${modelSlug} succeeded but no requestId returned`
      );
    }

    return requestId;
  }

  /**
   * Poll a prediction until it completes or fails.
   *
   * @param {string} requestId -- ID returned by _submit
   * @param {object} [opts]
   * @param {number} [opts.maxAttempts=90] -- Max poll iterations before timeout
   * @param {number} [opts.interval=2000]  -- Milliseconds between polls
   * @returns {Promise<object>} Completed prediction result (the full response body)
   * @throws {Error} On timeout or prediction failure
   */
  async _poll(requestId, { maxAttempts, interval } = {}) {
    const max = maxAttempts ?? POLL_DEFAULTS.maxAttempts;
    const delay = interval ?? POLL_DEFAULTS.interval;
    const url = `${this._baseUrl}/api/v1/predictions/${requestId}/result`;

    for (let attempt = 0; attempt < max; attempt++) {
      const response = await fetch(url, {
        method: 'GET',
        headers: { ...this._headers },
      });

      if (!response.ok) {
        // Transient server errors -- keep polling.
        // Also retry 408 (timeout) and 429 (rate limit); muapi's poll endpoint
        // occasionally returns these while Suno's upstream is slow.
        if (response.status >= 500 || response.status === 408 || response.status === 429) {
          await _sleep(delay);
          continue;
        }
        const errBody = await _safeParseBody(response);
        throw new Error(
          `Poll failed (${response.status}): ${_describeError(errBody, response.statusText)}`
        );
      }

      const data = await response.json();
      const status = (data.status || '').toLowerCase();

      if (status === 'completed' || status === 'succeeded') {
        return data;
      }

      if (status === 'failed' || status === 'error') {
        const errMsg =
          data.error ||
          data.message ||
          data.detail ||
          data.error_message ||
          data.failure_reason ||
          (typeof data.errors?.[0] === 'string' ? data.errors[0] : data.errors?.[0]?.message) ||
          'Prediction failed';
        throw new Error(`Prediction ${requestId} failed: ${errMsg}`);
      }

      // Still processing -- wait and retry
      await _sleep(delay);
    }

    throw new Error(
      `Prediction ${requestId} timed out after ${max} attempts (${(max * delay / 1000).toFixed(0)}s)`
    );
  }

  /**
   * Submit a prediction and poll until completion.
   * Combines _submit + _poll with configurable timeout defaults.
   *
   * @param {string} modelSlug -- muapi model slug
   * @param {object} params    -- Model-specific parameters
   * @param {object} [opts]
   * @param {number} [opts.maxAttempts] -- Override default poll attempts
   * @param {number} [opts.interval]    -- Override default poll interval (ms)
   * @returns {Promise<object>} Completed prediction result
   */
  async _submitAndPoll(modelSlug, params, opts = {}) {
    const requestId = await this._submit(modelSlug, params);
    return this._poll(requestId, opts);
  }

  // ===========================================================================
  // FILE UPLOAD
  // ===========================================================================

  /**
   * Upload a local file to muapi's hosted storage.
   * Returns a URL that can be passed as image_url/audio_url/video_url to model params.
   *
   * @param {string} filePath -- Absolute path to local file
   * @returns {Promise<string>} Hosted URL for the uploaded file
   * @throws {Error} On missing file or upload failure
   */
  async upload(filePath) {
    if (!existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }

    const fileBuffer = readFileSync(filePath);
    const fileName = basename(filePath);
    const ext = extname(filePath).toLowerCase();

    const mimeType = MIME_TYPES[ext] || 'application/octet-stream';

    const formData = new FormData();
    formData.append('file', new Blob([fileBuffer], { type: mimeType }), fileName);

    // Multipart: remove Content-Type so fetch auto-sets boundary. Keep x-api-key.
    const { 'Content-Type': _, ...uploadHeaders } = this._headers;

    const url = `${this._baseUrl}/api/v1/upload_file`;

    const doUpload = async () => {
      const response = await fetch(url, {
        method: 'POST',
        headers: uploadHeaders,
        body: formData,
      });

      if (!response.ok) {
        const errBody = await _safeParseBody(response);
        throw new Error(
          `Upload failed (${response.status}): ${_describeError(errBody, response.statusText)}`
        );
      }

      return response.json();
    };

    const retryableUpload = withRetry(doUpload, {
      maxAttempts: 3,
      baseDelay: 2.0,
      maxDelay: 30.0,
      retryableCodes: [429, 500, 502, 503],
    });

    const result = await retryableUpload();
    const hostedUrl = result.url || result.file_url || result.fileUrl;

    if (!hostedUrl) {
      throw new Error('Upload succeeded but no URL returned');
    }

    return hostedUrl;
  }

  // ===========================================================================
  // OUTPUT DOWNLOAD
  // ===========================================================================

  /**
   * Download a result URL to a PARA-aware output directory.
   *
   * @param {string} url       -- Remote URL to download
   * @param {string} outputDir -- Target directory (created if needed)
   * @param {string} ext       -- File extension including dot (e.g. '.mp3', '.mp4', '.png')
   * @param {string} [prefix='muapi'] -- Filename prefix for generateFilename
   * @returns {Promise<string>} Absolute path to the saved file
   */
  async _downloadOutput(url, outputDir, ext, prefix = 'muapi') {
    mkdirSync(outputDir, { recursive: true });

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Download failed (${response.status}): ${response.statusText}`);
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    const filename = generateFilename(prefix, ext);
    const outputPath = join(outputDir, filename);
    writeFileSync(outputPath, buffer);

    return outputPath;
  }

  // ===========================================================================
  // OUTPUT URL EXTRACTION
  // ===========================================================================

  /**
   * Extract the output URL from a muapi prediction result.
   * Handles all known muapi response shapes across all domain clients.
   *
   * @param {object} result -- Completed prediction result from _poll
   * @returns {string|null} Output URL or null if not found
   */
  _extractOutputUrl(result) {
    if (!result) return null;

    // muapi canonical: result.outputs[] (plural) -- used by all official muapi scripts
    if (Array.isArray(result.outputs) && result.outputs.length > 0) {
      const first = result.outputs[0];
      if (typeof first === 'string') return first;
      return first?.url || first?.file_url || first?.video_url || first?.image_url || null;
    }

    // Direct string output
    if (typeof result.output === 'string') return result.output;

    // Array output (singular)
    if (Array.isArray(result.output) && result.output.length > 0) {
      const first = result.output[0];
      if (typeof first === 'string') return first;
      return first?.url || first?.file_url || null;
    }

    // Nested output object
    if (result.output?.url) return result.output.url;
    if (result.output?.file_url) return result.output.file_url;
    if (result.output?.video_url) return result.output.video_url;
    if (result.output?.image_url) return result.output.image_url;

    // Top-level fallbacks
    return result.output_url || result.file_url || result.video_url || result.image_url || result.result_url || result.url || null;
  }

  // ===========================================================================
  // INPUT RESOLUTION
  // ===========================================================================

  /**
   * Resolve a local file path or URL to a hosted URL suitable for muapi params.
   * - If the input looks like a URL (http:// or https://), pass through unchanged.
   * - If the input is a local file path, upload it via upload() and return the hosted URL.
   *
   * @param {string} localPathOrUrl -- Local file path or remote URL
   * @returns {Promise<string>} URL suitable for muapi model params
   */
  async _resolveInput(localPathOrUrl) {
    if (!localPathOrUrl) {
      throw new Error('Input path or URL is required');
    }

    // URL passthrough
    if (localPathOrUrl.startsWith('http://') || localPathOrUrl.startsWith('https://')) {
      return localPathOrUrl;
    }

    // Local file -- upload to muapi hosted storage
    return this.upload(localPathOrUrl);
  }
}

// =============================================================================
// PRIVATE HELPERS (module-scoped)
// =============================================================================

/**
 * MIME type lookup for common media files.
 */
const MIME_TYPES = {
  // Images
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
  // Audio
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  // Video
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
};

/**
 * Safely parse a response body. Reads as text first (body can only be consumed
 * once), then optimistically parses as JSON. Always preserves the raw text so
 * callers can surface unrecognized error shapes (e.g. HTML, plain text, or
 * JSON with keys like `detail` / `code`).
 * @param {Response} response
 * @returns {Promise<{ message?: string, error?: string, detail?: string, raw: string }>}
 */
async function _safeParseBody(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    return { raw: '', message: 'Unknown error (could not read response body)' };
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object') {
      return { ...parsed, raw: text };
    }
    return { message: text, raw: text };
  } catch {
    return { message: text, raw: text };
  }
}

/**
 * Build a diagnostic error message from a parsed response body.
 * Checks all known muapi error shapes: message, error, detail, errors[0].
 * Falls back to the raw body (truncated) so unrecognized shapes are still visible.
 * @param {object} errBody -- Parsed body from _safeParseBody
 * @param {string} fallbackStatusText -- response.statusText
 */
function _describeError(errBody, fallbackStatusText) {
  const detail =
    errBody.message ||
    errBody.error ||
    errBody.detail ||
    errBody.errors?.[0]?.message ||
    errBody.errors?.[0];
  if (detail && typeof detail === 'string') return detail;
  const raw = (errBody.raw || '').trim();
  if (raw && raw !== fallbackStatusText) {
    return raw.length > 500 ? raw.slice(0, 500) + '…' : raw;
  }
  return fallbackStatusText;
}

/**
 * Sleep for a given number of milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function _sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
