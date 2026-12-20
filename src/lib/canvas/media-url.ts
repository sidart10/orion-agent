/**
 * Shared media URL utilities for Tauri asset protocol resolution.
 *
 * Centralizes the isRemoteOrData / resolveMediaSrc logic that was previously
 * duplicated (with divergence) across OrionImage, OrionImageGrid, OrionVideo,
 * and ImagePreviewContext. The canonical version includes `asset:` protocol
 * detection, preventing double-encoding by convertFileSrc.
 */

import { convertFileSrc } from '@tauri-apps/api/core'
import { stripAssetUrl } from '@/lib/canvas/file-io'

/** Check if a src is already a remote/data/asset URL that shouldn't be re-encoded */
export function isRemoteOrData(src: string): boolean {
  return /^(https?|data|blob|asset):/.test(src)
}

/** Resolve a media src — pass through remote/data/asset URLs, convert local paths */
export function resolveMediaSrc(src: string): string {
  return isRemoteOrData(src) ? src : convertFileSrc(src)
}

/** Strip asset:// protocol to get raw filesystem path (for fallback IPC calls) */
export function stripToFilePath(src: string): string {
  return stripAssetUrl(src)
}
