/**
 * Music generation, remixing, and extension via Suno.
 * All methods route through MuapiBase's POST+poll transport.
 *
 * Constructor: (proxyUrl, deviceId) -- inherited from MuapiBase.
 *
 * Public API:
 *   createSong(prompt, opts)              -- text-to-music (Suno)
 *   remix(audioSource, prompt, opts)      -- restyle existing audio (Suno)
 *   extend(audioSource, prompt, opts)     -- extend track maintaining style (Suno)
 *
 * SECURITY: proxyUrl and deviceId are inherited privately from MuapiBase.
 * They MUST NOT appear in return values, logs, or error messages.
 */

import { MuapiBase } from './muapi-base.mjs';
import { resolveMediaOutputDir } from './output-resolver.mjs';

// =============================================================================
// POLL CONFIGURATION
// =============================================================================

/** Music generation can take up to 3 minutes. */
const MUSIC_POLL = { maxAttempts: 90, interval: 2000 };

// =============================================================================
// MUSIC CLIENT
// =============================================================================

export class MusicClient extends MuapiBase {

  // ===========================================================================
  // TEXT-TO-MUSIC
  // ===========================================================================

  /**
   * Generate a new song from a text prompt via Suno.
   *
   * @param {string} prompt -- Song description / lyrics / style cues
   * @param {object} opts
   * @param {string} opts.style         -- REQUIRED. Musical style (e.g. 'lo-fi hip hop', 'jazz', 'electronic')
   * @param {string} [opts.vocalGender] -- 'male' | 'female' | null
   * @param {boolean} [opts.instrumental] -- If true, no vocals
   * @param {string} [opts.outputDir]   -- Custom output directory (PARA-aware default)
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async createSong(prompt, { style, vocalGender, instrumental, outputDir } = {}) {
    if (!style) throw new Error('style is required for Suno music generation (e.g. "electronic", "jazz", "pop")');
    const model = 'suno-create-music';

    const result = await this._submitAndPoll(model, {
      prompt,
      style,
      vocal_gender: vocalGender,
      instrumental,
    }, MUSIC_POLL);

    return this._formatResult(result, model, outputDir, '.mp3', 'audio');
  }

  // ===========================================================================
  // REMIX
  // ===========================================================================

  /**
   * Remix/restyle an existing audio track via Suno.
   *
   * @param {string} audioSource -- Local audio file path or URL
   * @param {string} prompt -- Remix direction (e.g. 'make it jazzy')
   * @param {object} opts
   * @param {string} opts.style          -- REQUIRED. Target style
   * @param {number} [opts.audioWeight]  -- 0-1, how much original audio to preserve
   * @param {number} [opts.weirdness]    -- Creativity constraint
   * @param {string} [opts.negativeTags] -- Tags to avoid
   * @param {string} [opts.outputDir]    -- Custom output directory
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async remix(audioSource, prompt, { style, audioWeight, weirdness, negativeTags, outputDir } = {}) {
    if (!style) throw new Error('style is required for Suno remix (e.g. "electronic", "jazz", "pop")');
    const model = 'suno-remix-music';
    const audio_url = await this._resolveInput(audioSource);

    const result = await this._submitAndPoll(model, {
      audio_url,
      prompt,
      style,
      audio_weight: audioWeight,
      weirdness_constraint: weirdness,
      negative_tags: negativeTags,
    }, MUSIC_POLL);

    return this._formatResult(result, model, outputDir, '.mp3', 'audio');
  }

  // ===========================================================================
  // EXTEND
  // ===========================================================================

  /**
   * Extend an existing audio track, maintaining style continuity.
   *
   * @param {string} audioSource -- Local audio file path or URL
   * @param {string} prompt -- Extension direction
   * @param {object} [opts]
   * @param {string} [opts.style]        -- Style guidance
   * @param {number} [opts.continueAt]   -- Timestamp (seconds) to continue from
   * @param {boolean} [opts.instrumental] -- If true, instrumental extension
   * @param {string} [opts.negativeTags] -- Tags to avoid
   * @param {string} [opts.outputDir]    -- Custom output directory
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async extend(audioSource, prompt, { style, continueAt, instrumental, negativeTags, outputDir } = {}) {
    const model = 'suno-extend-music';
    const audio_url = await this._resolveInput(audioSource);

    const result = await this._submitAndPoll(model, {
      audio_url,
      prompt,
      style,
      continue_at: continueAt,
      instrumental,
      negative_tags: negativeTags,
    }, MUSIC_POLL);

    return this._formatResult(result, model, outputDir, '.mp3', 'audio');
  }

  // ===========================================================================
  // SOUND EFFECTS
  // ===========================================================================

  /**
   * Generate a sound effect from a text prompt via MMAudio.
   *
   * @param {string} prompt -- Description of the sound effect
   * @param {object} [opts]
   * @param {number} [opts.duration]   -- Duration in seconds
   * @param {string} [opts.outputDir]  -- Custom output directory (PARA-aware default)
   * @returns {Promise<{ success: boolean, outputPath: string, outputUrl: string, model: string }>}
   */
  async generateSFX(prompt, { duration, outputDir } = {}) {
    const model = 'mmaudio-v2';

    const params = { prompt };
    if (duration !== undefined) params.duration = duration;

    const result = await this._submitAndPoll(model, params, MUSIC_POLL);

    return this._formatResult(result, model, outputDir, '.mp3', 'audio');
  }

  // ===========================================================================
  // RESULT FORMATTING (private)
  // ===========================================================================

  /**
   * Extract output URL from prediction result, optionally download, return standard shape.
   *
   * @param {object} result    -- Raw prediction result from _submitAndPoll
   * @param {string} model     -- Model slug used
   * @param {string} outputDir -- Target directory (null = use PARA default)
   * @param {string} ext       -- File extension (e.g. '.mp3')
   * @param {string} subfolder -- PARA media subfolder (e.g. 'audio')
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

