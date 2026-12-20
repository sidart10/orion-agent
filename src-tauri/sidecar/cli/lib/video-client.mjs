/**
 * Video Client — Veo 3.1 video generation via @google/genai SDK
 *
 * Provides Veo 3.1 video generation via @google/genai SDK:
 *   - Text-to-video with native audio
 *   - Image-to-video animation (first frame)
 *   - Video extension (up to 148s total)
 *   - Frame interpolation (first + last frame)
 *   - Reference image guidance (up to 3 images)
 *
 * Constructor takes (proxyUrl, deviceId) — these are NEVER logged or exposed.
 * httpOptions.baseUrl is set to `${proxyUrl}/gemini` to route through the CF Worker proxy.
 */

import { GoogleGenAI } from '@google/genai';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, extname, basename } from 'path';
import { resolveMediaOutputDir, generateFilename } from './output-resolver.mjs';
import { withRetry } from './retry.mjs';

// =============================================================================
// MODELS
// =============================================================================

const MODELS = {
  quality: 'veo-3.1-generate-preview',
  fast: 'veo-3.1-fast-generate-preview',
  // Allow full model names as pass-through
  'veo-3.1-generate-preview': 'veo-3.1-generate-preview',
  'veo-3.1-fast-generate-preview': 'veo-3.1-fast-generate-preview',
};

// =============================================================================
// PLATFORM PRESETS (ported from veo.py PLATFORM_PRESETS)
// =============================================================================

const PLATFORM_PRESETS = {
  // Landscape platforms (16:9)
  youtube: {
    aspectRatio: '16:9',
    resolution: '1080p',
    duration: 8,
    description: 'YouTube main video (landscape, high quality)',
  },
  linkedin: {
    aspectRatio: '16:9',
    resolution: '720p',
    duration: 8,
    description: 'LinkedIn video post (professional)',
  },
  twitter: {
    aspectRatio: '16:9',
    resolution: '720p',
    duration: 8,
    description: 'Twitter/X video (landscape feed)',
  },

  // Portrait platforms (9:16)
  'youtube-short': {
    aspectRatio: '9:16',
    resolution: '720p',
    duration: 8,
    description: 'YouTube Shorts (vertical mobile)',
  },
  'instagram-reel': {
    aspectRatio: '9:16',
    resolution: '720p',
    duration: 8,
    description: 'Instagram Reels (vertical)',
  },
  tiktok: {
    aspectRatio: '9:16',
    resolution: '720p',
    duration: 8,
    description: 'TikTok video (vertical, short attention)',
  },
  'instagram-story': {
    aspectRatio: '9:16',
    resolution: '720p',
    duration: 8,
    description: 'Instagram Stories (vertical)',
  },

  // Default
  default: {
    aspectRatio: '16:9',
    resolution: '720p',
    duration: 8,
    description: 'Default video settings',
  },
};

// =============================================================================
// VALIDATION HELPERS
// =============================================================================

const VALID_ASPECT_RATIOS = ['16:9', '9:16'];
const VALID_RESOLUTIONS = ['720p', '1080p'];
const VALID_DURATIONS = [4, 6, 8];

const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/**
 * Resolve the MIME type for an image file extension.
 * @param {string} filePath
 * @returns {string}
 */
function imageMimeType(filePath) {
  const ext = extname(filePath).toLowerCase();
  return MIME_MAP[ext] || 'image/png';
}

/**
 * Validate a video generation prompt.
 * @param {string} prompt
 * @throws {Error} if invalid
 */
function validatePrompt(prompt) {
  if (!prompt || !prompt.trim()) {
    throw new Error('Prompt cannot be empty. Provide a detailed description.');
  }
  if (prompt.trim().length < 10) {
    throw new Error(
      `Prompt too short (${prompt.trim().length} chars). Provide a detailed description for better results.`
    );
  }
}

/**
 * Format API errors into user-friendly messages.
 * SECURITY: strips any credential information from error strings.
 * @param {Error} error
 * @returns {string}
 */
function formatApiError(error) {
  const errorStr = String(error);

  if (errorStr.includes('401') || errorStr.includes('Unauthorized')) {
    return 'Veo API error: 401 - Invalid API key. Check your credentials.';
  }
  if (errorStr.includes('403') || errorStr.includes('Forbidden')) {
    return 'Veo API error: 403 - Access denied. API key may lack permissions.';
  }
  if (errorStr.includes('429') || errorStr.toLowerCase().includes('quota')) {
    return 'Veo API error: Rate limit exceeded. Wait before retrying.';
  }
  if (errorStr.includes('500') || errorStr.toLowerCase().includes('internal')) {
    return 'Veo API error: Server error. Try again later.';
  }
  if (errorStr.toLowerCase().includes('timeout')) {
    return `Veo API timeout. Generation may still complete. Error: ${errorStr}`;
  }
  return `Veo API error: ${errorStr}`;
}

/**
 * Resolve the model name from a shorthand or full name.
 * @param {string|undefined} model
 * @returns {string}
 */
function resolveModel(model) {
  if (!model) return MODELS.quality;
  return MODELS[model] || MODELS.quality;
}

/**
 * Apply platform preset overrides to options.
 * @param {string|undefined} platform
 * @param {object} opts - mutable options object
 */
function applyPlatformPreset(platform, opts) {
  if (!platform) return;
  const preset = PLATFORM_PRESETS[platform.toLowerCase()];
  if (!preset) {
    throw new Error(
      `Unknown platform preset: ${platform}. Available: ${Object.keys(PLATFORM_PRESETS).join(', ')}`
    );
  }
  opts.aspectRatio = preset.aspectRatio;
  opts.resolution = preset.resolution;
  if (preset.duration) opts.duration = preset.duration;
}

/**
 * Validate video config values.
 * @param {{ aspectRatio?: string, resolution?: string, duration?: number }} opts
 * @returns {{ warnings: string[], aspectRatio: string, resolution: string, duration: number }}
 */
function validateConfig(opts) {
  const warnings = [];
  const aspectRatio = opts.aspectRatio || '16:9';
  let resolution = opts.resolution || '720p';
  let duration = opts.duration || 8;

  if (!VALID_ASPECT_RATIOS.includes(aspectRatio)) {
    throw new Error(`Invalid aspect_ratio: ${aspectRatio}. Valid: ${VALID_ASPECT_RATIOS.join(', ')}`);
  }
  if (!VALID_RESOLUTIONS.includes(resolution)) {
    throw new Error(`Invalid resolution: ${resolution}. Valid: ${VALID_RESOLUTIONS.join(', ')}`);
  }
  if (!VALID_DURATIONS.includes(duration)) {
    throw new Error(`Invalid duration: ${duration}s. Valid: ${VALID_DURATIONS.join(', ')}`);
  }

  // 1080p only available for 8-second videos
  if (resolution === '1080p' && duration !== 8) {
    warnings.push(`1080p resolution only supports 8s duration, changing from ${duration}s to 8s`);
    duration = 8;
  }

  return { warnings, aspectRatio, resolution, duration };
}

// =============================================================================
// VIDEO CLIENT
// =============================================================================

export class VideoClient {
  /**
   * @param {string} proxyUrl - Orion CF Worker proxy URL (NEVER logged)
   * @param {string} deviceId - Device identifier used as API key (NEVER logged)
   * @param {{ geminiApiKey?: string|null }} [opts] - BYOK: when a non-empty
   *   geminiApiKey is supplied, requests go DIRECTLY to Google with the user's
   *   own key (no Orion proxy), so their generations never touch the shared
   *   pooled key. Supplied by the sidecar via the 0o600 media-creds file.
   */
  constructor(proxyUrl, deviceId, opts = {}) {
    const geminiApiKey = opts.geminiApiKey || null;
    // SECURITY: creds held in closure via the GoogleGenAI instance.
    // Never stored as enumerable properties, logged, or included in results.
    if (geminiApiKey) {
      // BYOK — direct to Google with the user's key, bypassing the Orion proxy.
      this.ai = new GoogleGenAI({ apiKey: geminiApiKey });
      this.byok = true;
    } else {
      this.ai = new GoogleGenAI({
        apiKey: deviceId,
        httpOptions: { baseUrl: `${proxyUrl}/gemini` },
      });
      this.byok = false;
    }

    // Wrap the initial generateVideos call with retry (3 attempts, 5s base)
    this._startGeneration = withRetry(
      async (params) => this.ai.models.generateVideos(params),
      { maxAttempts: 3, baseDelay: 5.0, maxDelay: 60.0 }
    );
  }

  // ===========================================================================
  // TEXT-TO-VIDEO GENERATION
  // ===========================================================================

  /**
   * Generate a video from a text prompt.
   *
   * @param {string} prompt - Detailed text description of the video
   * @param {object} [opts]
   * @param {string} [opts.model] - 'quality' | 'fast' (default: 'quality')
   * @param {number} [opts.duration] - 4 | 6 | 8 seconds (default: 8)
   * @param {string} [opts.resolution] - '720p' | '1080p' (default: '720p')
   * @param {string} [opts.aspectRatio] - '16:9' | '9:16' (default: '16:9')
   * @param {string} [opts.negativePrompt] - What NOT to include
   * @param {string} [opts.platform] - Platform preset name
   * @param {string} [opts.personGeneration] - 'allow_all' | 'allow_adult' (default: 'allow_all')
   * @param {string} [opts.outputDir] - Output directory (uses resolver if not set)
   * @param {number} [opts.pollInterval] - Seconds between polls (default: 10)
   * @param {number} [opts.timeout] - Max wait seconds (default: 600)
   * @returns {Promise<{ success: boolean, video_path?: string, metadata?: object, error?: string }>}
   */
  async generateVideo(prompt, opts = {}) {
    // Validate prompt
    try {
      validatePrompt(prompt);
    } catch (e) {
      return { error: e.message, success: false };
    }

    // Apply platform preset if provided
    try {
      applyPlatformPreset(opts.platform, opts);
    } catch (e) {
      return { error: e.message, success: false };
    }

    // Validate config
    let aspectRatio, resolution, duration;
    try {
      const validated = validateConfig(opts);
      aspectRatio = validated.aspectRatio;
      resolution = validated.resolution;
      duration = validated.duration;
      for (const w of validated.warnings) {
        process.stderr.write(`[warn] ${w}\n`);
      }
    } catch (e) {
      return { error: e.message, success: false };
    }

    const modelName = resolveModel(opts.model);
    const personGeneration = opts.personGeneration || 'allow_all';

    process.stderr.write(`\n[veo] Generating video with Veo 3.1...\n`);
    process.stderr.write(`   Model: ${modelName}\n`);
    process.stderr.write(`   Duration: ${duration}s | Resolution: ${resolution}\n`);
    process.stderr.write(`   Aspect ratio: ${aspectRatio}\n`);
    process.stderr.write(`   Prompt: ${prompt.slice(0, 100)}${prompt.length > 100 ? '...' : ''}\n`);

    // Build generation config
    const config = {
      aspectRatio,
      personGeneration,
    };
    if (opts.negativePrompt) config.negativePrompt = opts.negativePrompt;

    // Start video generation
    let operation;
    try {
      operation = await this._startGeneration({
        model: modelName,
        source: { prompt },
        config,
      });
    } catch (e) {
      return { error: formatApiError(e), success: false };
    }

    // Poll for completion
    const pollResult = await this._pollOperation(
      operation,
      opts.pollInterval || 10,
      opts.timeout || 600,
    );

    if (!pollResult.success) return pollResult;

    // Download and save
    return this._downloadVideo(pollResult.operation, {
      prompt,
      modelName,
      resolution,
      duration,
      aspectRatio,
      negativePrompt: opts.negativePrompt || null,
      personGeneration,
      operationType: 'generation',
      outputDir: opts.outputDir,
    });
  }

  // ===========================================================================
  // IMAGE-TO-VIDEO ANIMATION
  // ===========================================================================

  /**
   * Generate a video using an image as the first frame.
   *
   * @param {string} imagePath - Path to the first frame image
   * @param {string} prompt - Description of desired animation
   * @param {object} [opts]
   * @param {string} [opts.model] - 'quality' | 'fast'
   * @param {number} [opts.duration] - 4 | 6 | 8 seconds
   * @param {string} [opts.aspectRatio] - '16:9' | '9:16'
   * @param {string} [opts.negativePrompt]
   * @param {string} [opts.outputDir]
   * @param {number} [opts.pollInterval]
   * @param {number} [opts.timeout]
   * @returns {Promise<{ success: boolean, video_path?: string, metadata?: object, error?: string }>}
   */
  async animateImage(imagePath, prompt, opts = {}) {
    // For image-to-video, person_generation must be allow_adult
    const personGeneration = 'allow_adult';

    // Validate config
    let aspectRatio, resolution, duration;
    try {
      const validated = validateConfig(opts);
      aspectRatio = validated.aspectRatio;
      resolution = validated.resolution;
      duration = validated.duration;
      for (const w of validated.warnings) {
        process.stderr.write(`[warn] ${w}\n`);
      }
    } catch (e) {
      return { error: e.message, success: false };
    }

    // Read the image file
    let imageBytes;
    try {
      imageBytes = readFileSync(imagePath);
    } catch (e) {
      return { error: `Image not found: ${imagePath}`, success: false };
    }

    const mimeType = imageMimeType(imagePath);
    const modelName = resolveModel(opts.model);

    process.stderr.write(`\n[veo] Generating video from image with Veo 3.1...\n`);
    process.stderr.write(`   First frame: ${basename(imagePath)}\n`);
    process.stderr.write(`   Model: ${modelName}\n`);
    process.stderr.write(`   Duration: ${duration}s | Resolution: ${resolution}\n`);

    // Build generation config
    const config = {
      aspectRatio,
      personGeneration,
    };
    if (opts.negativePrompt) config.negativePrompt = opts.negativePrompt;

    // Start video generation with image as first frame
    let operation;
    try {
      operation = await this._startGeneration({
        model: modelName,
        source: {
          prompt,
          image: {
            imageBytes: imageBytes.toString('base64'),
            mimeType,
          },
        },
        config,
      });
    } catch (e) {
      return { error: formatApiError(e), success: false };
    }

    // Poll for completion
    const pollResult = await this._pollOperation(
      operation,
      opts.pollInterval || 10,
      opts.timeout || 600,
    );

    if (!pollResult.success) return pollResult;

    // Download and save
    return this._downloadVideo(pollResult.operation, {
      prompt,
      modelName,
      resolution,
      duration,
      aspectRatio,
      negativePrompt: opts.negativePrompt || null,
      personGeneration,
      operationType: 'animation',
      sourceImage: imagePath,
      outputDir: opts.outputDir,
    });
  }

  // ===========================================================================
  // VIDEO EXTENSION
  // ===========================================================================

  /**
   * Extend an existing Veo-generated video by ~7 seconds.
   *
   * IMPORTANT:
   * - Only works with videos previously generated by Veo
   * - Maximum total length: 148 seconds (original + up to 20 extensions)
   * - Resolution forced to 720p for extension
   * - Input video must be 720p, 16:9 or 9:16, max 141 seconds
   *
   * @param {string} videoPath - Path to the Veo-generated video to extend
   * @param {string} prompt - Description of how to continue the video
   * @param {object} [opts]
   * @param {string} [opts.model] - 'quality' | 'fast'
   * @param {string} [opts.outputDir]
   * @param {number} [opts.pollInterval]
   * @param {number} [opts.timeout]
   * @returns {Promise<{ success: boolean, video_path?: string, metadata?: object, error?: string }>}
   */
  async extendVideo(videoPath, prompt, opts = {}) {
    // Extension only supports 720p
    const resolution = '720p';

    // Read the video file
    let videoBytes;
    try {
      videoBytes = readFileSync(videoPath);
    } catch (e) {
      return { error: `Video not found: ${videoPath}`, success: false };
    }

    const modelName = resolveModel(opts.model);

    process.stderr.write(`\n[veo] Extending video with Veo 3.1...\n`);
    process.stderr.write(`   Source video: ${basename(videoPath)}\n`);
    process.stderr.write(`   Extension prompt: ${prompt.slice(0, 80)}...\n`);

    // Build generation config for extension
    const config = {
      numberOfVideos: 1,
      resolution,
    };

    // Start the extension operation
    let operation;
    try {
      operation = await this._startGeneration({
        model: modelName,
        source: {
          prompt,
          video: {
            videoBytes: videoBytes.toString('base64'),
            mimeType: 'video/mp4',
          },
        },
        config,
      });
    } catch (e) {
      return { error: formatApiError(e), success: false };
    }

    // Poll for completion
    const pollResult = await this._pollOperation(
      operation,
      opts.pollInterval || 10,
      opts.timeout || 600,
    );

    if (!pollResult.success) return pollResult;

    // Download and save
    // Video extensions produce ~7 seconds of additional content (Veo 3.1 spec).
    // The API response does not include the exact extension duration.
    const EXTENSION_DURATION_SECONDS = 7;
    return this._downloadVideo(pollResult.operation, {
      prompt,
      modelName,
      resolution,
      duration: EXTENSION_DURATION_SECONDS,
      aspectRatio: null,
      negativePrompt: null,
      personGeneration: null,
      operationType: 'extension',
      sourceVideo: videoPath,
      outputDir: opts.outputDir,
    });
  }

  // ===========================================================================
  // FRAME INTERPOLATION
  // ===========================================================================

  /**
   * Generate a video by specifying the first and last frames.
   * Veo 3.1 creates a smooth transition between the two frames.
   *
   * @param {string} startPath - Path to the first frame image
   * @param {string} endPath - Path to the last frame image
   * @param {string} prompt - Optional guidance prompt for the interpolation
   * @param {object} [opts]
   * @param {string} [opts.model] - 'quality' | 'fast'
   * @param {string} [opts.aspectRatio] - '16:9' | '9:16'
   * @param {string} [opts.outputDir]
   * @param {number} [opts.pollInterval]
   * @param {number} [opts.timeout]
   * @returns {Promise<{ success: boolean, video_path?: string, metadata?: object, error?: string }>}
   */
  async interpolateVideo(startPath, endPath, prompt, opts = {}) {
    // Interpolation requires 8s duration and allow_adult
    const duration = 8;
    const personGeneration = 'allow_adult';
    const aspectRatio = opts.aspectRatio || '16:9';

    if (!VALID_ASPECT_RATIOS.includes(aspectRatio)) {
      return { error: `Invalid aspect_ratio: ${aspectRatio}. Valid: ${VALID_ASPECT_RATIOS.join(', ')}`, success: false };
    }

    // Read both frame images
    let firstBytes, lastBytes;
    try {
      firstBytes = readFileSync(startPath);
    } catch (e) {
      return { error: `First frame not found: ${startPath}`, success: false };
    }
    try {
      lastBytes = readFileSync(endPath);
    } catch (e) {
      return { error: `Last frame not found: ${endPath}`, success: false };
    }

    const firstMime = imageMimeType(startPath);
    const lastMime = imageMimeType(endPath);
    const modelName = resolveModel(opts.model);

    process.stderr.write(`\n[veo] Generating interpolation video with Veo 3.1...\n`);
    process.stderr.write(`   First frame: ${basename(startPath)}\n`);
    process.stderr.write(`   Last frame: ${basename(endPath)}\n`);

    // Build generation config with lastFrame
    const config = {
      aspectRatio,
      personGeneration,
      lastFrame: {
        imageBytes: lastBytes.toString('base64'),
        mimeType: lastMime,
      },
    };

    // Start the interpolation — first frame goes in source.image, last frame in config.lastFrame
    let operation;
    try {
      operation = await this._startGeneration({
        model: modelName,
        source: {
          prompt: prompt || '',
          image: {
            imageBytes: firstBytes.toString('base64'),
            mimeType: firstMime,
          },
        },
        config,
      });
    } catch (e) {
      return { error: formatApiError(e), success: false };
    }

    // Poll for completion
    const pollResult = await this._pollOperation(
      operation,
      opts.pollInterval || 10,
      opts.timeout || 600,
    );

    if (!pollResult.success) return pollResult;

    // Download and save
    return this._downloadVideo(pollResult.operation, {
      prompt: prompt || '',
      modelName,
      resolution: '720p',
      duration,
      aspectRatio,
      negativePrompt: null,
      personGeneration,
      operationType: 'interpolation',
      sourceFrames: [startPath, endPath],
      outputDir: opts.outputDir,
    });
  }

  // ===========================================================================
  // REFERENCE IMAGE GUIDANCE
  // ===========================================================================

  /**
   * Generate a video using reference images for style/content guidance.
   * Provide up to 3 images to guide the video's content (person, product, style).
   *
   * @param {string} prompt - Detailed description referencing the images
   * @param {string[]} refPaths - Array of 1-3 reference image file paths
   * @param {object} [opts]
   * @param {string} [opts.model] - 'quality' | 'fast'
   * @param {string} [opts.outputDir]
   * @param {number} [opts.pollInterval]
   * @param {number} [opts.timeout]
   * @returns {Promise<{ success: boolean, video_path?: string, metadata?: object, error?: string }>}
   */
  async generateWithReferences(prompt, refPaths, opts = {}) {
    // Reference images require: 8s duration, 16:9 aspect, allow_adult
    const duration = 8;
    const aspectRatio = '16:9';
    const personGeneration = 'allow_adult';

    // Validate reference count
    if (!refPaths || refPaths.length === 0) {
      return { error: 'At least 1 reference image required', success: false };
    }

    // Cap at 3 references
    if (refPaths.length > 3) {
      process.stderr.write(`[warn] Only 3 reference images supported, using first 3\n`);
      refPaths = refPaths.slice(0, 3);
    }

    // Validate all image paths exist
    for (const imgPath of refPaths) {
      try {
        readFileSync(imgPath);
      } catch (e) {
        return { error: `Reference image not found: ${imgPath}`, success: false };
      }
    }

    const modelName = resolveModel(opts.model);

    process.stderr.write(`\n[veo] Generating video with ${refPaths.length} reference images...\n`);
    for (let i = 0; i < refPaths.length; i++) {
      process.stderr.write(`   Reference ${i + 1}: ${basename(refPaths[i])}\n`);
    }

    // Build reference image objects
    const referenceImages = refPaths.map(imgPath => {
      const imgBytes = readFileSync(imgPath);
      const mimeType = imageMimeType(imgPath);
      return {
        image: {
          imageBytes: imgBytes.toString('base64'),
          mimeType,
        },
        referenceType: 'ASSET',
      };
    });

    // Build generation config
    const config = {
      aspectRatio,
      personGeneration,
      referenceImages,
    };

    // Start generation
    let operation;
    try {
      operation = await this._startGeneration({
        model: modelName,
        source: { prompt },
        config,
      });
    } catch (e) {
      return { error: formatApiError(e), success: false };
    }

    // Poll for completion
    const pollResult = await this._pollOperation(
      operation,
      opts.pollInterval || 10,
      opts.timeout || 600,
    );

    if (!pollResult.success) return pollResult;

    // Download and save
    return this._downloadVideo(pollResult.operation, {
      prompt,
      modelName,
      resolution: '720p',
      duration,
      aspectRatio,
      negativePrompt: null,
      personGeneration,
      operationType: 'reference',
      sourceReferences: refPaths,
      outputDir: opts.outputDir,
    });
  }

  // ===========================================================================
  // BATCH GENERATION
  // ===========================================================================

  /**
   * Generate multiple videos from a list of prompts.
   *
   * @param {string[]} prompts - List of text prompts
   * @param {object} [opts] - Same options as generateVideo, plus:
   * @param {number} [opts.delayBetween] - Seconds between API calls (default: 5.0)
   * @param {number} [opts.maxItems] - Maximum number of videos (default: 5)
   * @returns {Promise<{ success: boolean, results: object[], errors: object[], count_requested: number, count_generated: number }>}
   */
  async generateVideos(prompts, opts = {}) {
    const delayBetween = opts.delayBetween || 5.0;
    const maxItems = opts.maxItems || 5;
    const items = prompts.slice(0, maxItems);

    const results = [];
    const errors = [];

    for (let i = 0; i < items.length; i++) {
      const prompt = items[i];

      try {
        const result = await this.generateVideo(prompt, opts);
        if (result.success) {
          results.push(result);
        } else {
          errors.push({ prompt: prompt.slice(0, 100), error: result.error });
        }
      } catch (e) {
        errors.push({ prompt: prompt.slice(0, 100), error: String(e) });
      }

      // Delay between calls (skip after last)
      if (i < items.length - 1) {
        await new Promise(r => setTimeout(r, delayBetween * 1000));
      }
    }

    return {
      success: results.length > 0,
      results,
      errors,
      count_requested: items.length,
      count_generated: results.length,
    };
  }

  // ===========================================================================
  // HELPER: OPERATION POLLING
  // ===========================================================================

  /**
   * Poll a video generation operation until complete or timeout.
   *
   * @param {object} operation - The GenerateVideosOperation from the initial call
   * @param {number} pollInterval - Seconds between status checks (default: 10)
   * @param {number} timeout - Maximum wait time in seconds (default: 600)
   * @returns {Promise<{ success: boolean, operation?: object, elapsed?: number, error?: string, operation_name?: string }>}
   */
  async _pollOperation(operation, pollInterval = 10, timeout = 600) {
    const start = Date.now();

    while (!operation.done) {
      const elapsed = Math.floor((Date.now() - start) / 1000);

      if (elapsed >= timeout) {
        return {
          success: false,
          error: `Veo API timeout after ${timeout}s. Operation may still complete.`,
          operation_name: operation.name || null,
        };
      }

      process.stderr.write(`   [poll] Generating... ${elapsed}s elapsed\r`);

      await new Promise(r => setTimeout(r, pollInterval * 1000));

      try {
        operation = await this.ai.operations.getVideosOperation({ operation });
      } catch (e) {
        // Transient poll errors — retry the poll (the loop continues)
        process.stderr.write(`   [poll] Poll error (retrying): ${String(e).slice(0, 120)}\n`);
      }
    }

    const elapsed = Math.floor((Date.now() - start) / 1000);
    process.stderr.write(`   [done] Generation complete in ${elapsed}s\n`);

    return { success: true, operation, elapsed };
  }

  // ===========================================================================
  // HELPER: DOWNLOAD AND SAVE VIDEO
  // ===========================================================================

  /**
   * Download and save a generated video from a completed operation.
   *
   * @param {object} operation - Completed GenerateVideosOperation
   * @param {object} meta - Metadata about the generation
   * @returns {Promise<{ success: boolean, video_path?: string, metadata_path?: string, metadata?: object, error?: string }>}
   */
  async _downloadVideo(operation, meta) {
    try {
      // Resolve output directory
      const outputDir = meta.outputDir || resolveMediaOutputDir('videos');
      mkdirSync(outputDir, { recursive: true });

      // Get the generated video
      const generatedVideos = operation.response?.generatedVideos;
      if (!generatedVideos || generatedVideos.length === 0) {
        return {
          success: false,
          error: 'No video was generated. The API returned an empty response.',
        };
      }

      const generatedVideo = generatedVideos[0];
      const video = generatedVideo.video;
      if (!video) {
        return {
          success: false,
          error: 'Generated video object is missing video data.',
        };
      }

      // Generate filename
      const filename = generateFilename('veo', '.mp4');
      const videoFilePath = join(outputDir, filename);

      // Save the video — handle both URI (GCS URL) and videoBytes (base64)
      if (video.uri) {
        // Use SDK's built-in download which routes through the configured proxy
        // and includes auth headers automatically (mirrors Python video.save()).
        // Passing the GeneratedVideo object (not the inner Video) — the SDK's
        // DownloadableFileUnion type accepts GeneratedVideo directly.
        await this.ai.files.download({
          file: generatedVideo,
          downloadPath: videoFilePath,
        });

        // Phase 4 (ephemeral provider storage) — delete the generated file
        // provider-side after download so nothing lingers. ONLY on the BYOK
        // path: there the user's own key talks directly to Google (no Orion
        // proxy), so DELETE is permitted and it tidies the user's own Files
        // store. On the POOLED path this is intentionally skipped — the Phase 1
        // allowlist blocks DELETE (cross-tenant mutation surface) and shared
        // files auto-expire (~48h). Best-effort: never fail the generation.
        if (this.byok) {
          const fileName = video.name || generatedVideo.video?.name || null;
          if (fileName) {
            try {
              await this.ai.files.delete({ name: fileName });
            } catch {
              /* best-effort cleanup — auto-expiry is the backstop */
            }
          }
        }
      } else if (video.videoBytes) {
        // Decode base64 and write to disk
        writeFileSync(videoFilePath, Buffer.from(video.videoBytes, 'base64'));
      } else {
        return {
          success: false,
          error: 'Video response contains neither URI nor videoBytes.',
        };
      }

      process.stderr.write(`\n   [saved] Video saved: ${videoFilePath}\n`);

      // Create metadata
      const metadata = {
        video_path: videoFilePath,
        operation_type: meta.operationType,
        model: meta.modelName,
        resolution: meta.resolution,
        duration: meta.duration,
        aspect_ratio: meta.aspectRatio,
        negative_prompt: meta.negativePrompt,
        person_generation: meta.personGeneration,
        created_at: new Date().toISOString(),
        generator: 'Veo 3.1 Video Suite',
      };

      // Add source info based on operation type
      if (meta.sourceImage) metadata.source_image = meta.sourceImage;
      if (meta.sourceVideo) metadata.source_video = meta.sourceVideo;
      if (meta.sourceFrames) metadata.source_frames = meta.sourceFrames;
      if (meta.sourceReferences) metadata.source_references = meta.sourceReferences;

      // Save metadata JSON alongside video
      const metadataPath = videoFilePath.replace(/\.mp4$/, '.json');
      writeFileSync(metadataPath, JSON.stringify(metadata, null, 2));
      process.stderr.write(`   [saved] Metadata saved: ${metadataPath}\n`);

      return {
        success: true,
        video_path: videoFilePath,
        metadata_path: metadataPath,
        metadata,
      };
    } catch (e) {
      return { success: false, error: String(e) };
    }
  }
}

// =============================================================================
// EXPORTS
// =============================================================================

export { PLATFORM_PRESETS, MODELS };
