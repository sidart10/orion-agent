/**
 * list-media.mjs — Vault media enumeration for the canvas `list_media` MCP tool.
 *
 * Lets the agent enumerate media files that already exist in the active vault
 * (Resources/media/{images,videos,audio}) instead of fabricating plausible
 * filenames by hand. Each returned item carries a ready-to-use `assetUrl` the
 * model can drop directly into an <img src="..."> in an HTML canvas artifact.
 *
 * The vault layout is fixed (see docs/architecture/vault-directory-conventions.md):
 *   <vaultRoot>/Resources/media/images/
 *   <vaultRoot>/Resources/media/videos/
 *   <vaultRoot>/Resources/media/audio/
 *
 * SECURITY: every resolved candidate path is validated against the media root
 * via assertSandboxPath() — a category/query that escapes the media directory
 * (path traversal) is rejected, returning an empty result for that category.
 */

import { readdir, stat } from 'fs/promises';
import { join, resolve, extname, sep } from 'path';

/**
 * The three media subdirectories under <vaultRoot>/Resources/media/.
 * Keys map to the `category` enum values; 'all' walks every directory.
 */
const MEDIA_SUBDIRS = {
  images: 'images',
  videos: 'videos',
  audio: 'audio',
};

/** Extension whitelist per category (lowercase, no leading dot). */
const EXTENSION_WHITELIST = {
  images: new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']),
  videos: new Set(['mp4', 'mov', 'webm', 'avi', 'mkv']),
  audio: new Set(['mp3', 'wav', 'aac', 'flac', 'ogg', 'm4a']),
};

/**
 * MIME type lookup by lowercase extension (no external dependency).
 * Covers exactly the whitelisted extensions above plus a couple of aliases.
 */
const MIME_TYPES = {
  // images
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  // videos
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska',
  // audio
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  aac: 'audio/aac',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
};

/** Default + hard-cap limits enforced here (Zod also caps at the tool layer). */
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/**
 * Build the asset URL the in-iframe renderer can consume directly.
 *
 * PINNED FORMAT (FIND-012): `'http://asset.localhost/' + encodeURIComponent(absolutePath)`.
 * This matches Tauri's `asset://` protocol translation on every platform. The
 * renderer-only `convertFileSrc()` is unavailable in the Node sidecar, so this
 * helper is the single source of truth. IMPL-019a / HtmlPreview's
 * resolveLocalMediaSrcs MUST import this helper (or reproduce the exact string)
 * so the same absolute path yields a byte-identical URL on both sides.
 *
 * @param {string} absolutePath - Absolute filesystem path to the media file.
 * @returns {string} asset URL.
 */
export function buildAssetUrl(absolutePath) {
  return 'http://asset.localhost/' + encodeURIComponent(absolutePath);
}

/**
 * Get the lowercase extension (no leading dot) of a filename.
 * @param {string} fileName
 * @returns {string} extension without dot, or '' if none.
 */
function getExtension(fileName) {
  const ext = extname(fileName);
  return ext ? ext.slice(1).toLowerCase() : '';
}

/**
 * Look up a MIME type for a filename by its extension.
 * @param {string} fileName
 * @returns {string} MIME type, or 'application/octet-stream' if unknown.
 */
function getMimeType(fileName) {
  return MIME_TYPES[getExtension(fileName)] || 'application/octet-stream';
}

/**
 * Path-traversal guard. Ensures `candidate` resolves to a path inside `root`.
 * Returns the resolved absolute path when safe, or null when it escapes root.
 *
 * @param {string} root - The allowed media-root directory (absolute).
 * @param {string} candidate - A path to validate (may contain ../ segments).
 * @returns {string|null} resolved path if within root, else null.
 */
export function assertSandboxPath(root, candidate) {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(root, candidate);
  // Allow the root itself or anything strictly beneath it.
  if (resolvedCandidate === resolvedRoot) return resolvedCandidate;
  const rootWithSep = resolvedRoot.endsWith(sep) ? resolvedRoot : resolvedRoot + sep;
  if (resolvedCandidate.startsWith(rootWithSep)) return resolvedCandidate;
  return null;
}

/**
 * Enumerate media files in one category directory under the vault media root.
 *
 * @param {object} args
 * @param {string} args.mediaRoot - <vaultRoot>/Resources/media (absolute).
 * @param {string} args.category - One of 'images' | 'videos' | 'audio'.
 * @param {string} [args.query] - Optional case-insensitive substring filter.
 * @returns {Promise<Array<object>>} raw item descriptors (pre-limit, pre-sort).
 */
async function listCategory({ mediaRoot, category, query }) {
  const subdir = MEDIA_SUBDIRS[category];
  if (!subdir) return [];

  // Guard the category directory itself against traversal (defensive — category
  // is enum-constrained at the tool layer, but listMedia may be called directly).
  const categoryDir = assertSandboxPath(mediaRoot, subdir);
  if (!categoryDir) return [];

  const whitelist = EXTENSION_WHITELIST[category];
  const lowerQuery = query ? query.toLowerCase() : null;

  let entries;
  try {
    entries = await readdir(categoryDir, { withFileTypes: true });
  } catch {
    // Missing directory, permission error, or not-a-directory → empty.
    return [];
  }

  const items = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;

    // Extension whitelist — drop non-media files (.txt, .DS_Store, etc.).
    if (!whitelist.has(getExtension(name))) continue;

    // Query substring filter (case-insensitive) on the filename.
    if (lowerQuery && !name.toLowerCase().includes(lowerQuery)) continue;

    // Re-validate the concrete file path against the media root.
    const absolutePath = assertSandboxPath(mediaRoot, join(subdir, name));
    if (!absolutePath) continue;

    let sizeBytes = 0;
    let mtime = null;
    try {
      const st = await stat(absolutePath);
      sizeBytes = st.size;
      mtime = st.mtime instanceof Date ? st.mtime.toISOString() : null;
    } catch {
      // File vanished between readdir and stat — skip it.
      continue;
    }

    items.push({
      name,
      path: absolutePath,
      assetUrl: buildAssetUrl(absolutePath),
      sizeBytes,
      mtime,
      mimeType: getMimeType(name),
    });
  }

  return items;
}

/**
 * List media files in the active vault's Resources/media directory.
 *
 * @param {object} args
 * @param {('images'|'videos'|'audio'|'all')} args.category - Media category.
 * @param {string} [args.query] - Optional case-insensitive filename substring filter.
 * @param {number} [args.limit=50] - Max items to return (capped at 200).
 * @param {string} args.vaultRoot - The active vault root (absolute).
 * @returns {Promise<{ items: Array<{ name: string, path: string, assetUrl: string, sizeBytes: number, mtime: string|null, mimeType: string }> }>}
 */
export async function listMedia({ category, query, limit, vaultRoot }) {
  // No active vault → nothing to list (graceful, never throws).
  if (!vaultRoot || typeof vaultRoot !== 'string' || vaultRoot.length === 0) {
    return { items: [] };
  }

  // Clamp limit into [1, MAX_LIMIT], defaulting when unset/invalid.
  let effectiveLimit = DEFAULT_LIMIT;
  if (typeof limit === 'number' && Number.isFinite(limit)) {
    effectiveLimit = Math.min(Math.max(Math.trunc(limit), 1), MAX_LIMIT);
  }

  const mediaRoot = join(vaultRoot, 'Resources', 'media');

  const categories = category === 'all'
    ? ['images', 'videos', 'audio']
    : [category];

  let collected = [];
  for (const cat of categories) {
    const catItems = await listCategory({ mediaRoot, category: cat, query });
    collected = collected.concat(catItems);
  }

  // Most-recent first so the model surfaces freshly generated media.
  collected.sort((a, b) => {
    const ta = a.mtime ? Date.parse(a.mtime) : 0;
    const tb = b.mtime ? Date.parse(b.mtime) : 0;
    return tb - ta;
  });

  return { items: collected.slice(0, effectiveLimit) };
}
