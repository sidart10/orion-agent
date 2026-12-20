/**
 * Effects client -- video effects, style transfer.
 * Extends MuapiBase for shared POST + poll plumbing.
 *
 * Public API:
 *   videoEffect(imageSource, opts)             -- film noir, balloon, glass break
 *   styleTransfer(imageSource, opts)           -- ghibli, anime, cyberpunk, polaroid (image output)
 */

import { MuapiBase } from './muapi-base.mjs';
import { resolveMediaOutputDir } from './output-resolver.mjs';

// =============================================================================
// POLL DEFAULTS
// =============================================================================

/** Effects video generation: 90 attempts * 2s = 3 min max. */
const EFFECTS_POLL = { maxAttempts: 90, interval: 2000 };

// =============================================================================
// EFFECTS CLIENT
// =============================================================================

export class EffectsClient extends MuapiBase {

  // ===========================================================================
  // VIDEO EFFECT
  // ===========================================================================

  /**
   * Apply a predefined video effect to an image (film noir, balloon, glass break).
   *
   * @param {string} imageSource -- Local file path or URL
   * @param {object} [opts]
   * @param {string} [opts.effect] -- Effect name (e.g. 'film-noir', 'balloon', 'glass-break')
   * @param {string} [opts.aspectRatio] -- e.g. '16:9', '9:16'
   * @param {number} [opts.duration] -- Duration in seconds
   * @param {string} [opts.quality] -- Quality preset
   * @param {string} [opts.outputDir] -- Custom output directory
   * @returns {Promise<{ success: boolean, video_path?: string, model?: string, error?: string }>}
   */
  async videoEffect(imageSource, {
    effect,
    aspectRatio,
    duration,
    quality,
    outputDir,
  } = {}) {
    try {
      const image_url = await this._resolveInput(imageSource);

      const params = { image_url };
      if (effect) params.effect_type = effect;
      if (aspectRatio) params.aspect_ratio = aspectRatio;
      if (duration) params.duration = duration;
      if (quality) params.quality = quality;

      const result = await this._submitAndPoll('video-effects', params, EFFECTS_POLL);
      const outputUrl = this._extractOutputUrl(result);

      if (!outputUrl) {
        return { success: false, error: 'Video effect completed but no output URL returned' };
      }

      const outDir = outputDir || resolveMediaOutputDir('videos');
      const videoPath = await this._downloadOutput(outputUrl, outDir, '.mp4', 'fx-video');

      return { success: true, video_path: videoPath, model: 'video-effects' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

  // ===========================================================================
  // STYLE TRANSFER
  // ===========================================================================

  /**
   * Apply artistic style transfer to an image (ghibli, anime, cyberpunk, polaroid).
   * Returns a PNG image (not video).
   *
   * @param {string} imageSource -- Local file path or URL
   * @param {object} [opts]
   * @param {string} [opts.effect] -- Style name (e.g. 'ghibli', 'anime', 'cyberpunk', 'polaroid')
   * @param {string} [opts.outputDir] -- Custom output directory
   * @returns {Promise<{ success: boolean, image_path?: string, model?: string, error?: string }>}
   */
  async styleTransfer(imageSource, {
    effect,
    outputDir,
  } = {}) {
    try {
      const image_url = await this._resolveInput(imageSource);

      const params = { image_url };
      if (effect) params.effect_type = effect;

      const result = await this._submitAndPoll('image-effects', params, EFFECTS_POLL);
      const outputUrl = this._extractOutputUrl(result);

      if (!outputUrl) {
        return { success: false, error: 'Style transfer completed but no output URL returned' };
      }

      const outDir = outputDir || resolveMediaOutputDir('images');
      const imagePath = await this._downloadOutput(outputUrl, outDir, '.png', 'fx-style');

      return { success: true, image_path: imagePath, model: 'image-effects' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }
}
