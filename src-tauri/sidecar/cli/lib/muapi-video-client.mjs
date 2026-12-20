/**
 * Alternative video generation via muapi.ai models.
 * NOT a replacement for VideoClient (Veo) -- this is for model variety.
 *
 * Extends MuapiBase for shared POST + poll + upload + download plumbing.
 *
 * Public API:
 *   generate(prompt, opts)                    -- text-to-video with model selection
 *   animate(imageSource, prompt, opts)        -- image-to-video
 *   translate(videoSource, opts)              -- video translation (HeyGen)
 *
 * T2V Models: Kling Master, Seedance Pro/Lite, Hailuo Pro/Std, Hunyuan,
 *             WAN 2.1/2.2, Veo 3, Runway, Pixverse, Vidu
 * I2V Models: Kling Master/Pro/Std, Seedance Pro/Lite, Runway, Hailuo,
 *             WAN, Hunyuan, Veo 3, Pixverse, Vidu, Midjourney
 *
 * SECURITY: proxyUrl and deviceId are held by MuapiBase.
 * They MUST NOT appear in return values, logs, error messages, or metadata.
 */

import { writeFileSync } from 'fs';
import { MuapiBase } from './muapi-base.mjs';
import { resolveMediaOutputDir } from './output-resolver.mjs';

// =============================================================================
// VIDEO CLIENT
// =============================================================================

export class MuapiVideoClient extends MuapiBase {

  // ---------------------------------------------------------------------------
  // MODEL REGISTRIES
  // ---------------------------------------------------------------------------

  /** Friendly name -> muapi model slug for text-to-video.
   *  Slugs verified against muapi official CLI (2026-03-30). */
  static MODELS = {
    'kling':         'kling-master-text-to-video',
    'kling-master':  'kling-master-text-to-video',
    'seedance':      'seedance-pro-text-to-video',
    'seedance-pro':  'seedance-pro-text-to-video',
    'seedance-lite': 'seedance-lite-text-to-video',
    'hailuo':        'minimax-hailuo-02-pro-text-to-video',
    'minimax':       'minimax-hailuo-02-pro-text-to-video',
    'minimax-std':   'minimax-hailuo-02-std-text-to-video',
    'hunyuan':       'hunyuan-text-to-video',
    'wan':           'wan2.2-text-to-video',
    'wan2.1':        'wan2.1-text-to-video',
    'veo3':          'veo3-text-to-video',
    'veo3-fast':     'veo3-fast-text-to-video',
    'runway':        'runway-text-to-video',
    'pixverse':      'pixverse-text-to-video',
    'vidu':          'vidu-text-to-video',
  };

  /** Friendly name -> muapi model slug for image-to-video.
   *  Slugs verified against muapi official CLI (2026-03-30). */
  static I2V_MODELS = {
    'kling':         'kling-master-image-to-video',
    'kling-master':  'kling-master-image-to-video',
    'kling-pro':     'kling-pro-image-to-video',
    'kling-std':     'kling-std-image-to-video',
    'seedance':      'seedance-pro-image-to-video',
    'seedance-pro':  'seedance-pro-image-to-video',
    'seedance-lite': 'seedance-lite-image-to-video',
    'runway':        'runway-image-to-video',
    'hailuo':        'minimax-hailuo-02-pro-image-to-video',
    'minimax':       'minimax-hailuo-02-pro-image-to-video',
    'minimax-std':   'minimax-hailuo-02-std-image-to-video',
    'wan':           'wan2.2-image-to-video',
    'wan2.1':        'wan2.1-image-to-video',
    'hunyuan':       'hunyuan-image-to-video',
    'veo3':          'veo3-image-to-video',
    'veo3-fast':     'veo3-fast-image-to-video',
    'pixverse':      'pixverse-image-to-video',
    'vidu':          'vidu-image-to-video',
    'midjourney':    'midjourney-image-to-video',
  };

  // ---------------------------------------------------------------------------
  // TEXT-TO-VIDEO
  // ---------------------------------------------------------------------------

  /**
   * Generate a video from a text prompt.
   *
   * @param {string} prompt -- Text description of the video to generate
   * @param {object} [opts]
   * @param {string}  [opts.model='kling']  -- Friendly model name or raw slug
   * @param {number}  [opts.duration]       -- Duration in seconds (model-dependent)
   * @param {string}  [opts.aspectRatio]    -- e.g. '16:9', '9:16'
   * @param {string}  [opts.outputDir]      -- Custom output directory
   * @returns {Promise<{ success: boolean, video_path?: string, metadata?: object, error?: string }>}
   */
  async generate(prompt, { model = 'kling', duration, aspectRatio, outputDir } = {}) {
    if (!prompt || !prompt.trim()) {
      return { success: false, error: 'Prompt cannot be empty' };
    }

    const slug = MuapiVideoClient.MODELS[model] || model;
    const params = { prompt };
    if (duration != null) params.duration = duration;
    if (aspectRatio) params.aspect_ratio = aspectRatio;

    try {
      const result = await this._submitAndPoll(slug, params, {
        maxAttempts: 180,
        interval: 3000,
      });

      const outputUrl = this._extractOutputUrl(result);
      if (!outputUrl) {
        return { success: false, error: 'Generation completed but no output URL returned' };
      }

      const outDir = outputDir || resolveMediaOutputDir('videos');
      const outputPath = await this._downloadOutput(outputUrl, outDir, '.mp4', 'muapi-video');

      const metadata = {
        prompt,
        model: slug,
        model_alias: model,
        duration: duration || null,
        aspect_ratio: aspectRatio || null,
        provider: 'muapi',
        timestamp: new Date().toISOString(),
      };
      _saveMetadata(outputPath, metadata);

      return { success: true, video_path: outputPath, metadata };
    } catch (e) {
      return { success: false, error: _safeErrorMessage(e) };
    }
  }

  // ---------------------------------------------------------------------------
  // IMAGE-TO-VIDEO (ANIMATION)
  // ---------------------------------------------------------------------------

  /**
   * Animate an image into a video using a text prompt.
   *
   * @param {string} imageSource -- Local file path or URL of the source image
   * @param {string} prompt      -- Motion/animation instructions
   * @param {object} [opts]
   * @param {string}  [opts.model='runway']  -- Friendly model name or raw slug
   * @param {number}  [opts.duration]        -- Duration in seconds
   * @param {string}  [opts.aspectRatio]     -- e.g. '16:9'
   * @param {string}  [opts.outputDir]       -- Custom output directory
   * @returns {Promise<{ success: boolean, video_path?: string, metadata?: object, error?: string }>}
   */
  async animate(imageSource, prompt, { model = 'runway', duration, aspectRatio, outputDir } = {}) {
    if (!imageSource) {
      return { success: false, error: 'Image source is required' };
    }

    const image_url = await this._resolveInput(imageSource);
    const slug = MuapiVideoClient.I2V_MODELS[model] || model;

    const params = { image_url };
    if (prompt) params.prompt = prompt;
    if (duration != null) params.duration = duration;
    if (aspectRatio) params.aspect_ratio = aspectRatio;

    try {
      const result = await this._submitAndPoll(slug, params, {
        maxAttempts: 180,
        interval: 3000,
      });

      const outputUrl = this._extractOutputUrl(result);
      if (!outputUrl) {
        return { success: false, error: 'Animation completed but no output URL returned' };
      }

      const outDir = outputDir || resolveMediaOutputDir('videos');
      const outputPath = await this._downloadOutput(outputUrl, outDir, '.mp4', 'muapi-animate');

      const metadata = {
        source_image: imageSource,
        prompt: prompt || null,
        model: slug,
        model_alias: model,
        duration: duration || null,
        aspect_ratio: aspectRatio || null,
        provider: 'muapi',
        timestamp: new Date().toISOString(),
      };
      _saveMetadata(outputPath, metadata);

      return { success: true, video_path: outputPath, metadata };
    } catch (e) {
      return { success: false, error: _safeErrorMessage(e) };
    }
  }

  // ---------------------------------------------------------------------------
  // VIDEO TRANSLATION (HEYGEN)
  // ---------------------------------------------------------------------------

  /**
   * Translate a video's spoken audio to another language using HeyGen.
   *
   * @param {string} videoSource      -- Local file path or URL of the source video
   * @param {object} [opts]
   * @param {string}  [opts.targetLanguage] -- Target language code (e.g. 'es', 'fr', 'ja')
   * @param {string}  [opts.outputDir]      -- Custom output directory
   * @returns {Promise<{ success: boolean, video_path?: string, metadata?: object, error?: string }>}
   */
  async translate(videoSource, { targetLanguage, outputDir } = {}) {
    if (!videoSource) {
      return { success: false, error: 'Video source is required' };
    }
    if (!targetLanguage) {
      return { success: false, error: 'Target language is required' };
    }

    const video_url = await this._resolveInput(videoSource);

    try {
      const result = await this._submitAndPoll('heygen-video-translate', {
        video_url,
        target_language: targetLanguage,
      }, {
        maxAttempts: 180,
        interval: 3000,
      });

      const outputUrl = this._extractOutputUrl(result);
      if (!outputUrl) {
        return { success: false, error: 'Translation completed but no output URL returned' };
      }

      const outDir = outputDir || resolveMediaOutputDir('videos');
      const outputPath = await this._downloadOutput(outputUrl, outDir, '.mp4', 'muapi-translate');

      const metadata = {
        source_video: videoSource,
        target_language: targetLanguage,
        model: 'heygen-video-translate',
        provider: 'muapi',
        timestamp: new Date().toISOString(),
      };
      _saveMetadata(outputPath, metadata);

      return { success: true, video_path: outputPath, metadata };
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
