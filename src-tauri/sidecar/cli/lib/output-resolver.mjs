/**
 * Output path resolver for media files.
 * PARA-aware: resolves output paths relative to vault root.
 * Port of tools/_shared/output_resolver.py to Node.js.
 */
import { mkdirSync } from 'fs';
import { join } from 'path';
import { createHash, randomBytes } from 'crypto';
import { getConfig } from '../config.mjs';

/**
 * Resolve the output directory for media files.
 * Creates the directory if it doesn't exist.
 * @param {string} subfolder - 'images' | 'videos'
 * @returns {string} Absolute path to output directory
 */
export function resolveMediaOutputDir(subfolder = 'images') {
  const { vaultRoot } = getConfig();
  const mediaBase = join(vaultRoot, 'Resources', 'media');
  const outputDir = join(mediaBase, subfolder);
  mkdirSync(outputDir, { recursive: true });
  return outputDir;
}

/**
 * Generate a unique filename with timestamp and short hash.
 * @param {string} prefix - e.g. 'gemini-image', 'veo-video'
 * @param {string} ext - e.g. '.png', '.mp4'
 * @returns {string} Filename like 'gemini-image-20260320T143025-a1b2.png'
 */
export function generateFilename(prefix, ext = '.png') {
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
  const hex4 = createHash('md5')
    .update(`${Date.now()}-${randomBytes(4).toString('hex')}`)
    .digest('hex').slice(0, 4);
  return `${prefix}-${ts}-${hex4}${ext}`;
}
