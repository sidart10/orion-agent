/**
 * Image generation, editing, blending, and understanding client.
 * Gemini image generation via @google/genai SDK.
 *
 * Uses @google/genai npm package for Gemini API access.
 * All requests route through the Orion CF Worker proxy at {proxyUrl}/gemini.
 *
 * Public API:
 *   generateImage(prompt, opts)    — text-to-image
 *   generateImages(prompt, opts)   — batch text-to-image (sequential with delay)
 *   editImage(inputPath, instruction, opts)   — image editing
 *   blendImages(inputPaths, instruction, opts) — multi-image composition (2-14 images)
 *   describeImage(inputPath, opts) — image understanding (image-to-text)
 */

import { GoogleGenAI } from '@google/genai';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, extname, dirname } from 'path';
import { resolveMediaOutputDir, generateFilename } from './output-resolver.mjs';
import { withRetry } from './retry.mjs';

// =============================================================================
// CONFIGURATION & CONSTANTS
// =============================================================================

/**
 * Model identifiers — Nano Banana Pro is the PRIMARY model.
 * Keys match Python NanoBananaClient exactly.
 */
const MODELS = {
  // PRIMARY: Advanced model for professional production
  // Features: thinking mode, Google Search, up to 4K, 14 reference images
  // GA id (the `-preview` suffix was superseded — verified against ai.google.dev 2026-06-11).
  pro: 'gemini-3-pro-image',
  'nano-banana-pro': 'gemini-3-pro-image',
  default: 'gemini-3-pro-image',

  // SECONDARY: Fast model for quick iterations (use when speed > quality)
  fast: 'gemini-2.5-flash-image',
  'nano-banana': 'gemini-2.5-flash-image',
};

/**
 * Valid aspect ratios supported by Nano Banana Pro.
 * Map of ratio string → description (for validation and help text).
 */
const ASPECT_RATIOS = {
  '1:1': 'Square (default) - Instagram, profile pics',
  '2:3': 'Portrait - Pinterest, posters',
  '3:2': 'Landscape - Photography standard',
  '3:4': 'Portrait - Social media stories',
  '4:3': 'Standard - Presentations, TV',
  '4:5': 'Portrait - Instagram posts',
  '5:4': 'Landscape - Print photos',
  '9:16': 'Vertical - TikTok, Reels, Stories',
  '16:9': 'Widescreen - YouTube thumbnails',
  '21:9': 'Ultra-wide - Cinematic banners',
};

/**
 * Image sizes (Pro supports all, Fast only supports 1K equivalent).
 */
const IMAGE_SIZES = {
  '1K': '1024px - Fast, social media (default)',
  '2K': '2048px - High quality, web content',
  '4K': '4096px - Professional, print-ready',
};

/**
 * Platform-specific presets for workflows.
 * Copied from nano_banana.py lines 128-169 exactly.
 */
const PLATFORM_PRESETS = {
  linkedin: {
    aspect_ratio: '1:1',
    size: '1K',
    description: 'LinkedIn post image (1024x1024)',
  },
  'linkedin-banner': {
    aspect_ratio: '21:9',
    size: '2K',
    description: 'LinkedIn banner (ultra-wide)',
  },
  'youtube-thumbnail': {
    aspect_ratio: '16:9',
    size: '2K',
    description: 'YouTube thumbnail (1280x720 standard)',
  },
  'instagram-post': {
    aspect_ratio: '1:1',
    size: '1K',
    description: 'Instagram square post',
  },
  'instagram-story': {
    aspect_ratio: '9:16',
    size: '2K',
    description: 'Instagram/TikTok story/reel',
  },
  twitter: {
    aspect_ratio: '16:9',
    size: '1K',
    description: 'Twitter/X post image',
  },
  pinterest: {
    aspect_ratio: '2:3',
    size: '2K',
    description: 'Pinterest pin (vertical)',
  },
  professional: {
    aspect_ratio: '4:3',
    size: '4K',
    description: 'Professional/print quality',
  },
};

/**
 * MIME type lookup for image files.
 */
const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.tiff': 'image/tiff',
  '.tif': 'image/tiff',
};

// Export constants for use by media-runner.mjs and help text
export { MODELS, ASPECT_RATIOS, IMAGE_SIZES, PLATFORM_PRESETS };

// =============================================================================
// IMAGE CLIENT
// =============================================================================

export class ImageClient {
  /**
   * @param {string} proxyUrl — Orion CF Worker proxy base URL
   * @param {string} deviceId — Device identifier (used as API key placeholder)
   * @param {{ geminiApiKey?: string|null }} [opts] — BYOK: when a non-empty
   *   geminiApiKey is supplied, requests go DIRECTLY to Google with the user's
   *   own key (no Orion proxy), so their generations never touch the shared
   *   pooled key. The sidecar computes this from `isGeminiByok()` and passes the
   *   key via the 0o600 media-creds file (env vars are stripped from the CLI).
   *
   * SECURITY: proxyUrl, deviceId, and geminiApiKey are held in closure scope only.
   * They MUST NOT appear in return values, logs, metadata, or error messages.
   */
  constructor(proxyUrl, deviceId, opts = {}) {
    const geminiApiKey = opts.geminiApiKey || null;
    if (geminiApiKey) {
      // BYOK — direct to Google with the user's key, bypassing the Orion proxy.
      this.ai = new GoogleGenAI({ apiKey: geminiApiKey });
      this.byok = true;
    } else {
      if (!proxyUrl || !deviceId) {
        throw new Error('Image client requires proxy configuration');
      }
      this.ai = new GoogleGenAI({
        apiKey: deviceId,
        httpOptions: { baseUrl: `${proxyUrl}/gemini` },
      });
      this.byok = false;
    }
  }

  // ===========================================================================
  // TEXT-TO-IMAGE GENERATION
  // ===========================================================================

  /**
   * Generate an image from a text prompt.
   *
   * @param {string} prompt — Text description of the image to generate
   * @param {object} [opts]
   * @param {string} [opts.model='pro'] — 'pro' or 'fast'
   * @param {string} [opts.size='1K'] — '1K', '2K', or '4K'
   * @param {string} [opts.aspectRatio='1:1'] — Aspect ratio
   * @param {string} [opts.platform] — Platform preset (overrides size + aspectRatio)
   * @param {boolean} [opts.search=false] — Enable Google Search grounding (Pro only)
   * @param {string} [opts.outputDir] — Custom output directory
   * @returns {Promise<{ success: boolean, image_path?: string, text_response?: string, metadata?: object, error?: string }>}
   */
  async generateImage(prompt, {
    model = 'pro',
    size = '1K',
    aspectRatio = '1:1',
    platform,
    search = false,
    outputDir,
  } = {}) {
    // Apply platform preset if specified
    if (platform) {
      const preset = PLATFORM_PRESETS[platform];
      if (!preset) {
        return {
          success: false,
          error: `Unknown platform: ${platform}. Valid: ${Object.keys(PLATFORM_PRESETS).join(', ')}`,
        };
      }
      aspectRatio = preset.aspect_ratio;
      size = preset.size;
    }

    // Input validation (fail fast before API call)
    const validationError = this._validateInputs(prompt, aspectRatio, size);
    if (validationError) return validationError;

    const modelName = this._getModelName(model);

    // Build config
    const config = this._buildConfig({
      aspectRatio,
      size,
      search,
      modelName,
      responseModalities: ['TEXT', 'IMAGE'],
    });

    try {
      const apiCall = withRetry(
        async () => this.ai.models.generateContent({
          model: modelName,
          contents: [{ text: prompt }],
          config,
        }),
      );
      const response = await apiCall();

      // Process response parts
      const { textResponse, imageData, mimeType } = this._extractResponseParts(response);

      if (!imageData) {
        return {
          success: false,
          error: 'No image generated',
          text_response: textResponse || '',
        };
      }

      // Resolve output path
      const outDir = outputDir || resolveMediaOutputDir('images');
      const outputExt = this._mimeToExt(mimeType);
      const filename = generateFilename('image', outputExt);
      const outputPath = join(outDir, filename);

      // Save image
      this._saveImage(imageData, outputPath);

      // Build metadata (NEVER include credentials)
      const metadata = {
        prompt,
        model: modelName,
        model_alias: model,
        aspect_ratio: aspectRatio,
        size,
        use_google_search: search,
        timestamp: new Date().toISOString(),
        text_response: textResponse || '',
      };

      // Save metadata sidecar JSON
      this._saveMetadata(outputPath, metadata);

      return {
        success: true,
        image_path: outputPath,
        text_response: textResponse || '',
        metadata,
      };
    } catch (e) {
      return this._handleApiError(e);
    }
  }

  // ===========================================================================
  // BATCH IMAGE GENERATION
  // ===========================================================================

  /**
   * Generate multiple images from one prompt. Sequential with delay.
   *
   * @param {string} prompt — Text description for all images
   * @param {object} [opts]
   * @param {number} [opts.count=1] — Number of images to generate (max 10)
   * @param {number} [opts.delayBetween=1.5] — Seconds between API calls
   * @param {string} [opts.model] @param {string} [opts.size] @param {string} [opts.aspectRatio]
   * @param {string} [opts.platform] @param {boolean} [opts.search] @param {string} [opts.outputDir]
   * @returns {Promise<{ success: boolean, images: string[], results: object[], errors: string[]|null, count_requested: number, count_generated: number }>}
   */
  async generateImages(prompt, {
    count = 1,
    delayBetween = 1.5,
    ...imageOpts
  } = {}) {
    const itemCount = Math.min(Math.max(count, 1), 10);
    const results = [];
    const errors = [];

    for (let i = 0; i < itemCount; i++) {
      // Rate limit: delay between calls (skip before first)
      if (i > 0) {
        await new Promise(r => setTimeout(r, delayBetween * 1000));
      }

      try {
        const result = await this.generateImage(prompt, imageOpts);
        if (result.success) {
          results.push(result);
        } else {
          errors.push(result.error || 'Unknown error');
        }
      } catch (e) {
        errors.push(String(e));
      }
    }

    return {
      success: results.length > 0,
      images: results.map(r => r.image_path).filter(Boolean),
      results,
      errors: errors.length > 0 ? errors : null,
      count_requested: itemCount,
      count_generated: results.length,
    };
  }

  // ===========================================================================
  // IMAGE EDITING (TEXT + IMAGE -> IMAGE)
  // ===========================================================================

  /**
   * Edit an existing image using text instructions.
   *
   * @param {string} inputPath — Path to the image to edit
   * @param {string} instruction — Text describing the desired edits
   * @param {object} [opts]
   * @param {string} [opts.model='pro'] @param {string} [opts.size='1K']
   * @param {string} [opts.aspectRatio] @param {string} [opts.outputDir]
   * @returns {Promise<{ success: boolean, image_path?: string, text_response?: string, metadata?: object, error?: string }>}
   */
  async editImage(inputPath, instruction, {
    model = 'pro',
    size = '1K',
    aspectRatio,
    outputDir,
  } = {}) {
    // Validate instruction
    const validationError = this._validateInputs(instruction, aspectRatio, size);
    if (validationError) return validationError;

    // Load input image
    let inputBase64, inputMimeType;
    try {
      ({ base64: inputBase64, mimeType: inputMimeType } = this._loadImageAsBase64(inputPath));
    } catch (e) {
      return {
        success: false,
        error: `Image file not found: ${inputPath}`,
      };
    }

    const modelName = this._getModelName(model);

    // Build config
    const config = this._buildConfig({
      aspectRatio,
      size,
      search: false,
      modelName,
      responseModalities: ['TEXT', 'IMAGE'],
    });

    try {
      const apiCall = withRetry(
        async () => this.ai.models.generateContent({
          model: modelName,
          contents: [
            { text: instruction },
            { inlineData: { data: inputBase64, mimeType: inputMimeType } },
          ],
          config,
        }),
      );
      const response = await apiCall();

      // Process response parts
      const { textResponse, imageData, mimeType } = this._extractResponseParts(response);

      if (!imageData) {
        return {
          success: false,
          error: 'No image generated',
          text_response: textResponse || '',
        };
      }

      // Resolve output path
      const outDir = outputDir || resolveMediaOutputDir('images');
      const outputExt = this._mimeToExt(mimeType);
      const filename = generateFilename('image-edit', outputExt);
      const outputPath = join(outDir, filename);

      // Save image
      this._saveImage(imageData, outputPath);

      // Build metadata (NEVER include credentials)
      const metadata = {
        source_image: inputPath,
        instruction,
        model: modelName,
        model_alias: model,
        aspect_ratio: aspectRatio || null,
        size,
        timestamp: new Date().toISOString(),
        text_response: textResponse || '',
      };

      this._saveMetadata(outputPath, metadata);

      return {
        success: true,
        image_path: outputPath,
        text_response: textResponse || '',
        metadata,
      };
    } catch (e) {
      return this._handleApiError(e);
    }
  }

  // ===========================================================================
  // MULTI-IMAGE BLENDING/COMPOSITION
  // ===========================================================================

  /**
   * Blend/composite multiple images together based on instructions.
   * Supports 2-14 reference images.
   *
   * @param {string[]} inputPaths — Paths to images to blend (2-14)
   * @param {string} instruction — Text describing how to combine the images
   * @param {object} [opts]
   * @param {string} [opts.model='pro'] @param {string} [opts.size='2K']
   * @param {string} [opts.aspectRatio='1:1'] @param {string} [opts.outputDir]
   * @returns {Promise<{ success: boolean, image_path?: string, text_response?: string, metadata?: object, error?: string }>}
   */
  async blendImages(inputPaths, instruction, {
    model = 'pro',
    size = '2K',
    aspectRatio = '1:1',
    outputDir,
  } = {}) {
    // Validate instruction
    const validationError = this._validateInputs(instruction, aspectRatio, size);
    if (validationError) return validationError;

    // Validate image count
    if (!Array.isArray(inputPaths) || inputPaths.length < 2) {
      return {
        success: false,
        error: 'At least 2 images required for blending',
      };
    }
    if (inputPaths.length > 14) {
      return {
        success: false,
        error: 'Maximum 14 images supported for blending',
      };
    }

    // Load all images
    const imageParts = [];
    for (const imgPath of inputPaths) {
      try {
        const { base64, mimeType } = this._loadImageAsBase64(imgPath);
        imageParts.push({ inlineData: { data: base64, mimeType } });
      } catch (e) {
        return {
          success: false,
          error: `Image file not found: ${imgPath}`,
        };
      }
    }

    const modelName = this._getModelName(model);

    // Build config
    const config = this._buildConfig({
      aspectRatio,
      size,
      search: false,
      modelName,
      responseModalities: ['TEXT', 'IMAGE'],
    });

    try {
      // Contents: instruction text + all image parts
      const contents = [{ text: instruction }, ...imageParts];

      const apiCall = withRetry(
        async () => this.ai.models.generateContent({
          model: modelName,
          contents,
          config,
        }),
      );
      const response = await apiCall();

      // Process response parts
      const { textResponse, imageData, mimeType } = this._extractResponseParts(response);

      if (!imageData) {
        return {
          success: false,
          error: 'No image generated',
          text_response: textResponse || '',
        };
      }

      // Resolve output path
      const outDir = outputDir || resolveMediaOutputDir('images');
      const outputExt = this._mimeToExt(mimeType);
      const filename = generateFilename('image-blend', outputExt);
      const outputPath = join(outDir, filename);

      // Save image
      this._saveImage(imageData, outputPath);

      // Build metadata (NEVER include credentials)
      const metadata = {
        source_images: inputPaths,
        instruction,
        model: modelName,
        model_alias: model,
        image_count: inputPaths.length,
        aspect_ratio: aspectRatio,
        size,
        timestamp: new Date().toISOString(),
        text_response: textResponse || '',
      };

      this._saveMetadata(outputPath, metadata);

      return {
        success: true,
        image_path: outputPath,
        text_response: textResponse || '',
        metadata,
      };
    } catch (e) {
      return this._handleApiError(e);
    }
  }

  // ===========================================================================
  // IMAGE UNDERSTANDING (IMAGE -> TEXT)
  // ===========================================================================

  /**
   * Analyze and understand an image, optionally answering a specific question.
   *
   * @param {string} inputPath — Path to the image to analyze
   * @param {object} [opts]
   * @param {string} [opts.question] — Specific question about the image
   * @param {string} [opts.model='pro'] — Model to use
   * @returns {Promise<{ success: boolean, description?: string, metadata?: object, error?: string }>}
   */
  async describeImage(inputPath, {
    question,
    model = 'pro',
  } = {}) {
    // Load input image
    let inputBase64, inputMimeType;
    try {
      ({ base64: inputBase64, mimeType: inputMimeType } = this._loadImageAsBase64(inputPath));
    } catch (e) {
      return {
        success: false,
        error: `Image file not found: ${inputPath}`,
      };
    }

    const modelName = this._getModelName(model);

    // Build the prompt
    const prompt = question
      || 'Describe this image in detail, including the subject, composition, colors, mood, and any notable elements.';

    // For understanding, we want TEXT output only (no image generation)
    const config = {
      responseModalities: ['TEXT'],
    };

    try {
      const apiCall = withRetry(
        async () => this.ai.models.generateContent({
          model: modelName,
          contents: [
            { inlineData: { data: inputBase64, mimeType: inputMimeType } },
            { text: prompt },
          ],
          config,
        }),
      );
      const response = await apiCall();

      // Extract text response
      let textResponse = '';
      const parts = response.candidates?.[0]?.content?.parts || [];
      for (const part of parts) {
        if (part.text != null) {
          textResponse += part.text;
        }
      }

      return {
        success: true,
        description: textResponse,
        metadata: {
          image_path: inputPath,
          question: question || null,
          model: modelName,
          timestamp: new Date().toISOString(),
        },
      };
    } catch (e) {
      return this._handleApiError(e);
    }
  }

  // ===========================================================================
  // PRIVATE HELPERS
  // ===========================================================================

  /**
   * Convert friendly model name to official Gemini model identifier.
   * @param {string} model — 'pro', 'fast', etc.
   * @returns {string} Official model name
   */
  _getModelName(model) {
    if (!model) return MODELS.default;
    return MODELS[model.toLowerCase()] || MODELS.default;
  }

  /**
   * Load an image file and return as base64 + MIME type.
   * @param {string} imagePath — Absolute path to image file
   * @returns {{ base64: string, mimeType: string }}
   * @throws {Error} If file not found
   */
  _loadImageAsBase64(imagePath) {
    const buffer = readFileSync(imagePath);
    const ext = extname(imagePath).toLowerCase();
    const mimeType = MIME_TYPES[ext] || 'image/png';
    return {
      base64: buffer.toString('base64'),
      mimeType,
    };
  }

  /**
   * Save base64 image data to disk.
   * @param {string} base64Data — Base64-encoded image bytes
   * @param {string} outputPath — Absolute path to save to
   */
  _saveImage(base64Data, outputPath) {
    const dir = dirname(outputPath);
    mkdirSync(dir, { recursive: true });
    writeFileSync(outputPath, Buffer.from(base64Data, 'base64'));
  }

  /**
   * Save metadata JSON sidecar file next to the image.
   * Best-effort — does not throw on failure.
   * @param {string} imagePath — Path to the image file
   * @param {object} metadata — Metadata dict to save
   */
  _saveMetadata(imagePath, metadata) {
    try {
      const metaPath = imagePath.replace(/\.[^.]+$/, '.json');
      writeFileSync(metaPath, JSON.stringify(metadata, null, 2));
    } catch {
      // Metadata save is best-effort
    }
  }

  /**
   * Extract text and image data from a generateContent response.
   * @param {object} response — Gemini API response
   * @returns {{ textResponse: string, imageData: string|null, mimeType: string }}
   */
  _extractResponseParts(response) {
    let textResponse = '';
    let imageData = null;
    let mimeType = 'image/png';

    const parts = response.candidates?.[0]?.content?.parts || [];
    for (const part of parts) {
      if (part.text != null) {
        textResponse = part.text;
      } else if (part.inlineData) {
        imageData = part.inlineData.data;
        if (part.inlineData.mimeType) {
          mimeType = part.inlineData.mimeType;
        }
      }
    }

    return { textResponse, imageData, mimeType };
  }

  /**
   * Build a generateContent config object.
   * @param {object} opts
   * @param {string} [opts.aspectRatio]
   * @param {string} [opts.size]
   * @param {boolean} [opts.search]
   * @param {string} [opts.modelName]
   * @param {string[]} [opts.responseModalities]
   * @returns {object} Config for generateContent
   */
  _buildConfig({ aspectRatio, size, search, modelName, responseModalities }) {
    const config = {
      responseModalities: responseModalities || ['TEXT', 'IMAGE'],
    };

    // Build imageConfig if we have aspect ratio or size
    const imageConfig = {};
    if (aspectRatio) {
      imageConfig.aspectRatio = aspectRatio;
    }
    if (size) {
      imageConfig.imageSize = size.toUpperCase();
    }
    if (Object.keys(imageConfig).length > 0) {
      config.imageConfig = imageConfig;
    }

    // Google Search grounding (Pro model only)
    if (search && modelName && (modelName.includes('pro') || modelName.includes('3'))) {
      config.tools = [{ googleSearch: {} }];
    }

    return config;
  }

  /**
   * Convert MIME type to file extension.
   * @param {string} mimeType
   * @returns {string} Extension with leading dot
   */
  _mimeToExt(mimeType) {
    const map = {
      'image/png': '.png',
      'image/jpeg': '.jpg',
      'image/gif': '.gif',
      'image/webp': '.webp',
      'image/bmp': '.bmp',
    };
    return map[mimeType] || '.png';
  }

  /**
   * Validate prompt, aspect ratio, and size before API call.
   * Returns an error dict if invalid, or null if valid.
   * @param {string} prompt
   * @param {string} [aspectRatio]
   * @param {string} [size]
   * @returns {{ success: false, error: string } | null}
   */
  _validateInputs(prompt, aspectRatio, size) {
    // Prompt validation
    if (!prompt) {
      return { success: false, error: 'Prompt cannot be empty' };
    }
    if (typeof prompt !== 'string') {
      return { success: false, error: 'Prompt must be a string' };
    }
    if (!prompt.trim()) {
      return { success: false, error: 'Prompt cannot be empty (whitespace-only)' };
    }
    if (prompt.length > 32000) {
      return { success: false, error: `Prompt too long (${prompt.length} chars). Maximum is 32000 characters.` };
    }

    // Aspect ratio validation
    if (aspectRatio && !(aspectRatio in ASPECT_RATIOS)) {
      const valid = Object.keys(ASPECT_RATIOS).join(', ');
      return { success: false, error: `Invalid aspect_ratio: ${aspectRatio}. Valid: ${valid}` };
    }

    // Size validation
    if (size && !(size.toUpperCase() in IMAGE_SIZES)) {
      const valid = Object.keys(IMAGE_SIZES).join(', ');
      return { success: false, error: `Invalid size: ${size}. Valid: ${valid}` };
    }

    return null;
  }

  /**
   * Handle API errors with clear, categorized messages.
   * SECURITY: Never includes credentials in error output.
   * @param {Error} e
   * @returns {{ success: false, error: string }}
   */
  _handleApiError(e) {
    const errorStr = String(e);

    if (errorStr.includes('401') || errorStr.toLowerCase().includes('unauthorized')) {
      return {
        success: false,
        error: 'API error: 401 - Invalid API key. Check credentials.',
      };
    }
    if (errorStr.includes('403') || errorStr.toLowerCase().includes('forbidden')) {
      return {
        success: false,
        error: 'API error: 403 - Access forbidden. Check API key permissions.',
      };
    }
    if (errorStr.includes('429') || errorStr.toLowerCase().includes('rate')) {
      return {
        success: false,
        error: 'API error: 429 - Rate limit exceeded. Wait and retry.',
      };
    }
    if (errorStr.toLowerCase().includes('timeout')) {
      return {
        success: false,
        error: 'API timeout. Try again or use a smaller image size.',
      };
    }
    if (errorStr.includes('500') || errorStr.toLowerCase().includes('internal')) {
      return {
        success: false,
        error: 'API error: 500 - Internal server error. Retry later.',
      };
    }

    // Generic error — strip any URL-like strings that might contain credentials
    const safeError = errorStr
      .replace(/https?:\/\/[^\s"')]+/g, '[URL]')
      .replace(/[a-zA-Z0-9_-]{20,}/g, '[REDACTED]');

    return {
      success: false,
      error: `API error: ${safeError}`,
    };
  }
}
