/**
 * Avatar client -- AI avatar generation.
 * Extends MuapiBase for shared POST + poll plumbing.
 *
 * Public API:
 *   createAvatar(imageSource, audioSource, opts) -- static image + audio -> talking head video
 */

import { MuapiBase } from './muapi-base.mjs';
import { resolveMediaOutputDir } from './output-resolver.mjs';

// =============================================================================
// POLL DEFAULTS
// =============================================================================

/** Avatar generation is slow: 180 attempts * 3s = 9 min max. */
const AVATAR_POLL = { maxAttempts: 180, interval: 3000 };

// =============================================================================
// AVATAR CLIENT
// =============================================================================

export class AvatarClient extends MuapiBase {

  // ===========================================================================
  // CREATE AVATAR
  // ===========================================================================

  /**
   * Generate a talking-head avatar video from a static image and audio.
   *
   * @param {string} imageSource -- Local file path or URL (face/portrait image)
   * @param {string} audioSource -- Local file path or URL (speech audio)
   * @param {object} [opts]
   * @param {string} [opts.prompt] -- Optional text prompt for guidance
   * @param {string} [opts.outputDir] -- Custom output directory
   * @returns {Promise<{ success: boolean, video_path?: string, model?: string, error?: string }>}
   */
  async createAvatar(imageSource, audioSource, {
    prompt,
    outputDir,
  } = {}) {
    try {
      const image_url = await this._resolveInput(imageSource);
      const audio_url = await this._resolveInput(audioSource);

      const params = { image_url, audio_url };
      if (prompt) params.prompt = prompt;

      const result = await this._submitAndPoll('kling-v2-avatar-pro', params, AVATAR_POLL);
      const outputUrl = this._extractOutputUrl(result);

      if (!outputUrl) {
        return { success: false, error: 'Avatar generation completed but no output URL returned' };
      }

      const outDir = outputDir || resolveMediaOutputDir('videos');
      const videoPath = await this._downloadOutput(outputUrl, outDir, '.mp4', 'avatar');

      return { success: true, video_path: videoPath, model: 'kling-v2-avatar-pro' };
    } catch (err) {
      return { success: false, error: err.message };
    }
  }

}
