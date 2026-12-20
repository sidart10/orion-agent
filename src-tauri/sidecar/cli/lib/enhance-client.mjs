/**
 * Image enhancement: background removal, face swap, colorize, product shot.
 * All methods route through MuapiBase's POST+poll transport.
 *
 * Constructor: (proxyUrl, deviceId) -- inherited from MuapiBase.
 *
 * Public API:
 *   removeBackground(imageSource, opts)               -- background removal
 *   faceSwap(imageSource, faceSource, opts)           -- face swap between images
 *   colorize(imageSource, opts)                       -- B&W photo colorization
 *   productShot(imageSource, prompt, opts)            -- product photography
 *
 * SECURITY: proxyUrl and deviceId are inherited privately from MuapiBase.
 * They MUST NOT appear in return values, logs, or error messages.
 */

import { MuapiBase } from './muapi-base.mjs';
import { resolveMediaOutputDir } from './output-resolver.mjs';

// =============================================================================
// POLL CONFIGURATION
// =============================================================================

/** Enhancement tasks typically complete within 2 minutes but allow up to 5 min. */
const ENHANCE_POLL = { maxAttempts: 150, interval: 2000 };

// =============================================================================
// ENHANCE CLIENT
// =============================================================================

export class EnhanceClient extends MuapiBase {

  // ===========================================================================
  // REMOVE BACKGROUND
  // ===========================================================================

  /**
   * Remove the background from an image.
   *
   * @param {string} imageSource -- Local image file path or URL
   * @param {object} [opts]
   * @param {string} [opts.outputDir] -- Custom output directory
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async removeBackground(imageSource, { outputDir } = {}) {
    const model = 'ai-background-remover';
    const image_url = await this._resolveInput(imageSource);

    const result = await this._submitAndPoll(model, { image_url }, ENHANCE_POLL);

    return this._formatResult(result, model, outputDir, '.png', 'images');
  }

  // ===========================================================================
  // FACE SWAP
  // ===========================================================================

  /**
   * Swap the face in one image with a face from another image.
   *
   * @param {string} imageSource -- Target image (local path or URL)
   * @param {string} faceSource  -- Face source image (local path or URL)
   * @param {object} [opts]
   * @param {string} [opts.outputDir] -- Custom output directory
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async faceSwap(imageSource, faceSource, { outputDir } = {}) {
    const model = 'ai-image-face-swap';
    const image_url = await this._resolveInput(imageSource);
    const face_url = await this._resolveInput(faceSource);

    const result = await this._submitAndPoll(model, { image_url, swap_url: face_url }, ENHANCE_POLL);

    return this._formatResult(result, model, outputDir, '.png', 'images');
  }

  // ===========================================================================
  // COLORIZE
  // ===========================================================================

  /**
   * Colorize a black-and-white photograph.
   *
   * @param {string} imageSource -- Local image file path or URL
   * @param {object} [opts]
   * @param {string} [opts.outputDir] -- Custom output directory
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async colorize(imageSource, { outputDir } = {}) {
    const model = 'ai-color-photo';
    const image_url = await this._resolveInput(imageSource);

    const result = await this._submitAndPoll(model, { image_url }, ENHANCE_POLL);

    return this._formatResult(result, model, outputDir, '.png', 'images');
  }

  // ===========================================================================
  // PRODUCT SHOT
  // ===========================================================================

  /**
   * Generate professional product photography.
   * Requires a person image, a product image, and a prompt — the API composites them.
   *
   * @param {string} personSource  -- Person/model image (local path or URL)
   * @param {string} productSource -- Product image (local path or URL)
   * @param {object} opts
   * @param {string} opts.prompt   -- REQUIRED. Scene description
   * @param {string} [opts.outputDir] -- Custom output directory
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async productShot(personSource, productSource, { prompt, outputDir } = {}) {
    if (!prompt) throw new Error('prompt is required for product photography');
    const model = 'ai-product-photography';
    const person_image_url = await this._resolveInput(personSource);
    const product_image_url = await this._resolveInput(productSource);

    const result = await this._submitAndPoll(model, { person_image_url, product_image_url, prompt }, ENHANCE_POLL);

    return this._formatResult(result, model, outputDir, '.png', 'images');
  }

  // ===========================================================================
  // UPSCALE
  // ===========================================================================

  /**
   * Upscale an image to higher resolution.
   *
   * @param {string} imageSource -- Local image file path or URL
   * @param {object} [opts]
   * @param {string} [opts.outputDir] -- Custom output directory
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async upscale(imageSource, { outputDir } = {}) {
    const model = 'ai-image-upscaler';
    const image_url = await this._resolveInput(imageSource);

    const result = await this._submitAndPoll(model, { image_url }, ENHANCE_POLL);

    return this._formatResult(result, model, outputDir, '.png', 'images');
  }

  // ===========================================================================
  // RESULT FORMATTING (private)
  // ===========================================================================

  /**
   * Extract output URL from prediction result, download, return standard shape.
   *
   * @param {object} result    -- Raw prediction result from _submitAndPoll
   * @param {string} model     -- Model slug used
   * @param {string} outputDir -- Target directory (null = use PARA default)
   * @param {string} ext       -- File extension (e.g. '.png')
   * @param {string} subfolder -- PARA media subfolder (e.g. 'images')
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   * @private
   */
  async _formatResult(result, model, outputDir, ext, subfolder) {
    const outputUrl = this._extractOutputUrl(result);

    const targetDir = outputDir || resolveMediaOutputDir(subfolder);
    const outputPath = await this._downloadOutput(outputUrl, targetDir, ext, model);

    return {
      success: true,
      outputPath,
      outputUrl,
      model,
      metadata: { model, provider: 'muapi' },
    };
  }
}
