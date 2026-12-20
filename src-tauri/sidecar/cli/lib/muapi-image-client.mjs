/**
 * Alternative image generation via muapi.ai models.
 * NOT a replacement for ImageClient (Gemini) -- this is for model variety.
 *
 * Extends MuapiBase for shared POST + poll + upload + download plumbing.
 *
 * Public API:
 *   generate(prompt, opts)              -- text-to-image with model selection
 *   edit(imageSource, prompt, opts)     -- image-to-image editing (models that support it)
 *
 * Models: Flux Kontext, Flux Kontext Max, Ideogram v3, Midjourney v7,
 *         GPT-4o, Qwen
 *
 * SECURITY: proxyUrl and deviceId are held by MuapiBase.
 * They MUST NOT appear in return values, logs, error messages, or metadata.
 */

import { writeFileSync } from 'fs';
import { MuapiBase } from './muapi-base.mjs';
import { resolveMediaOutputDir } from './output-resolver.mjs';

// =============================================================================
// IMAGE CLIENT
// =============================================================================

export class MuapiImageClient extends MuapiBase {

  // ---------------------------------------------------------------------------
  // MODEL REGISTRY
  // ---------------------------------------------------------------------------

  /** Friendly name -> muapi model slug for text-to-image. */
  static MODELS = {
    'flux-kontext':     'flux-kontext-dev-t2i',
    'flux':             'flux-kontext-dev-t2i',
    'flux-kontext-max': 'flux-kontext-max-t2i',
    'ideogram':         'ideogram-v3-t2i',
    'ideogram-v3':      'ideogram-v3-t2i',
    'midjourney':       'midjourney-v7-text-to-image',
    'gpt4o':            'gpt4o-text-to-image',
    'qwen':             'qwen-text-to-image-2512',
  };

  // ---------------------------------------------------------------------------
  // TEXT-TO-IMAGE
  // ---------------------------------------------------------------------------

  /**
   * Generate an image from a text prompt using an alternative model.
   *
   * @param {string} prompt -- Text description of the image to generate
   * @param {object} [opts]
   * @param {string} [opts.model='flux-kontext'] -- Friendly model name or raw slug
   * @param {string} [opts.aspectRatio]          -- e.g. '16:9', '1:1'
   * @param {string} [opts.outputDir]            -- Custom output directory
   * @returns {Promise<{ success: boolean, image_path?: string, metadata?: object, error?: string }>}
   */
  async generate(prompt, { model = 'flux-kontext', aspectRatio, outputDir } = {}) {
    if (!prompt || !prompt.trim()) {
      return { success: false, error: 'Prompt cannot be empty' };
    }

    const slug = MuapiImageClient.MODELS[model] || model;
    const params = { prompt };
    if (aspectRatio) params.aspect_ratio = aspectRatio;

    try {
      const result = await this._submitAndPoll(slug, params, {
        maxAttempts: 150,  // 300s -- Midjourney/Ideogram can take 60-120s+
      });

      const outputUrl = this._extractOutputUrl(result);
      if (!outputUrl) {
        return { success: false, error: 'Generation completed but no output URL returned' };
      }

      const outDir = outputDir || resolveMediaOutputDir('images');
      const outputPath = await this._downloadOutput(outputUrl, outDir, '.png', 'muapi-image');

      const metadata = {
        prompt,
        model: slug,
        model_alias: model,
        aspect_ratio: aspectRatio || null,
        provider: 'muapi',
        timestamp: new Date().toISOString(),
      };
      _saveMetadata(outputPath, metadata);

      return { success: true, image_path: outputPath, metadata };
    } catch (e) {
      return { success: false, error: _safeErrorMessage(e) };
    }
  }

  // ---------------------------------------------------------------------------
  // IMAGE-TO-IMAGE EDITING
  // ---------------------------------------------------------------------------

  /**
   * Edit an existing image using a text prompt.
   * Supported models: gpt4o (default), flux-kontext.
   *
   * @param {string} imageSource -- Local file path or URL of the source image
   * @param {string} prompt      -- Edit instructions
   * @param {object} [opts]
   * @param {string} [opts.model='gpt4o']  -- 'gpt4o' or 'flux-kontext'
   * @param {string} [opts.outputDir]      -- Custom output directory
   * @returns {Promise<{ success: boolean, image_path?: string, metadata?: object, error?: string }>}
   */
  async edit(imageSource, prompt, { model = 'gpt4o', outputDir } = {}) {
    if (!prompt || !prompt.trim()) {
      return { success: false, error: 'Prompt cannot be empty' };
    }
    if (!imageSource) {
      return { success: false, error: 'Image source is required' };
    }

    const image_url = await this._resolveInput(imageSource);
    const slug = model === 'gpt4o' ? 'gpt4o-image-to-image' : 'flux-kontext-max-i2i';

    try {
      const result = await this._submitAndPoll(slug, { image_url, prompt }, {
        maxAttempts: 150,  // 300s -- Midjourney/Ideogram can take 60-120s+
      });

      const outputUrl = this._extractOutputUrl(result);
      if (!outputUrl) {
        return { success: false, error: 'Edit completed but no output URL returned' };
      }

      const outDir = outputDir || resolveMediaOutputDir('images');
      const outputPath = await this._downloadOutput(outputUrl, outDir, '.png', 'muapi-edit');

      const metadata = {
        source_image: imageSource,
        prompt,
        model: slug,
        model_alias: model,
        provider: 'muapi',
        timestamp: new Date().toISOString(),
      };
      _saveMetadata(outputPath, metadata);

      return { success: true, image_path: outputPath, metadata };
    } catch (e) {
      return { success: false, error: _safeErrorMessage(e) };
    }
  }
}

// =============================================================================
// PRIVATE HELPERS (module-scoped)
// =============================================================================

/**
 * Save metadata JSON sidecar file next to the output.
 * Best-effort -- does not throw on failure.
 * @param {string} outputPath
 * @param {object} metadata
 */
function _saveMetadata(outputPath, metadata) {
  try {
    const metaPath = outputPath.replace(/\.[^.]+$/, '.json');
    writeFileSync(metaPath, JSON.stringify(metadata, null, 2));
  } catch {
    // Metadata save is best-effort
  }
}

/**
 * Sanitize an error message, stripping potential credentials.
 * @param {Error} e
 * @returns {string}
 */
function _safeErrorMessage(e) {
  return String(e)
    .replace(/https?:\/\/[^\s"')]+/g, '[URL]')
    .replace(/[a-zA-Z0-9_-]{20,}/g, '[REDACTED]');
}
