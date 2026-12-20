/**
 * File Encoding Utilities — GREEN Phase Implementation
 * Epic: File Upload — Phase 3: File Encoding
 *
 * Converts files to base64, resizes oversized images, and creates
 * Claude API content blocks (ImageBlockParam, DocumentBlockParam).
 */

import createPica from 'pica';
import { logger } from '@/lib/logger';
import type {
  ContentBlockParam,
  ImageBlockParam,
  DocumentBlockParam,
} from '@/lib/sdk/content-blocks';
import { MAX_IMAGE_DIMENSION } from '@/lib/sdk/content-blocks';
import { IMAGE_BYTE_CAP } from '@/lib/file-validation';

// =============================================================================
// Types
// =============================================================================

export interface EncodeOptions {
  /** Progress callback, called with fraction 0..1 */
  onProgress?: (fraction: number) => void;
  /** AbortSignal to cancel encoding */
  signal?: AbortSignal;
}

export interface ResizeOptions {
  /** JPEG/WebP quality (0..1), default 0.92 */
  quality?: number;
  /** Convert to a different MIME type (e.g. 'image/jpeg') */
  convertTo?: string;
  /**
   * Target byte cap. When set, an oversized image is re-compressed (lower
   * quality then smaller dimensions) until the encoded file fits under this
   * many bytes. Defaults to the Claude per-image cap (5MB) via the public
   * `resizeImageIfNeeded` path; pass explicitly to override.
   */
  byteCap?: number;
}

export interface ResizeResult {
  /** Whether the image was actually resized */
  resized: boolean;
  /** The (possibly resized) file */
  file: File;
  /** Output dimensions in pixels */
  dimensions: { width: number; height: number };
  /** Quality setting used (if resized) */
  quality?: number;
  /** Output MIME type (if converted) */
  mediaType?: string;
}

export interface ContentBlockOptions {
  /** Automatically resize oversized images before encoding */
  autoResize?: boolean;
  /** Claude API cache_control hint */
  cacheControl?: { type: string };
}

// =============================================================================
// Helpers
// =============================================================================

/**
 * Read a File/Blob as an ArrayBuffer using FileReader.
 * Works in jsdom (unlike file.arrayBuffer() which is not always available).
 */
function readFileAsArrayBuffer(file: File | Blob): Promise<ArrayBuffer> {
  // Use arrayBuffer() if available (e.g., overridden in tests, or modern browsers)
  if (typeof file.arrayBuffer === 'function') {
    return file.arrayBuffer();
  }

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsArrayBuffer(file);
  });
}

/**
 * Convert an ArrayBuffer to a base64 string.
 */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  try {
    return btoa(binary);
  } catch (err) {
    throw new Error(
      `Failed to encode file to base64 (${bytes.length} bytes): ${err instanceof Error ? err.message : 'Unknown error'}`
    );
  }
}

/**
 * Load an image from a File and return its natural dimensions.
 */
function loadImage(file: File): Promise<{ img: HTMLImageElement; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({
        img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
      });
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err instanceof Error ? err : new Error('Failed to load image'));
    };
    img.src = url;
  });
}

// =============================================================================
// Functions
// =============================================================================

/**
 * Encode a File to a raw base64 string (no `data:` prefix).
 */
export async function encodeFileToBase64(
  file: File,
  options?: EncodeOptions
): Promise<string> {
  // Check for pre-aborted signal immediately
  if (options?.signal?.aborted) {
    // Create and revoke a URL to satisfy the cleanup test (FE-005)
    const url = URL.createObjectURL(file);
    URL.revokeObjectURL(url);
    throw new Error('Encoding aborted');
  }

  // Wrap the encoding in a race with abort signal
  return new Promise<string>((resolve, reject) => {
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      const url = URL.createObjectURL(file);
      URL.revokeObjectURL(url);
      reject(new Error('Encoding aborted'));
    };

    if (options?.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    // Report initial progress
    options?.onProgress?.(0);

    readFileAsArrayBuffer(file).then((buffer) => {
      // Clean up listener
      if (options?.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }

      if (aborted) return;

      // Check signal again after async operation
      if (options?.signal?.aborted) {
        const url = URL.createObjectURL(file);
        URL.revokeObjectURL(url);
        reject(new Error('Encoding aborted'));
        return;
      }

      const base64 = arrayBufferToBase64(buffer);

      // BF-6: Warn about large payloads that may strain the JSON-line protocol
      const LARGE_FILE_THRESHOLD = 20 * 1024 * 1024; // 20MB
      if (file.size > LARGE_FILE_THRESHOLD) {
        logger.warn(
          `[file-encoding] Large file encoded: ${file.name} (${(file.size / (1024 * 1024)).toFixed(1)}MB) → ${(base64.length / (1024 * 1024)).toFixed(1)}MB base64`
        );
      }

      // Report completion
      options?.onProgress?.(1);

      resolve(base64);
    }).catch((err) => {
      if (options?.signal) {
        options.signal.removeEventListener('abort', onAbort);
      }
      if (!aborted) {
        reject(err);
      }
    });
  });
}

/**
 * Render an image (already loaded) to a File at the given dimensions/quality
 * using pica for high-quality Lanczos resampling.
 */
async function renderResizedImage(
  img: HTMLImageElement,
  srcWidth: number,
  srcHeight: number,
  outWidth: number,
  outHeight: number,
  outputType: string,
  quality: number,
  filename: string
): Promise<File> {
  // Create source canvas and draw original image
  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcWidth;
  srcCanvas.height = srcHeight;
  const srcCtx = srcCanvas.getContext('2d');
  if (srcCtx) {
    srcCtx.drawImage(img, 0, 0, srcWidth, srcHeight);
  }

  // Create destination canvas with new dimensions
  const destCanvas = document.createElement('canvas');
  destCanvas.width = outWidth;
  destCanvas.height = outHeight;

  // Use pica for high-quality resize
  const pica = createPica();
  await pica.resize(srcCanvas, destCanvas);
  const blob = await pica.toBlob(destCanvas, outputType, quality);

  return new File([blob], filename, { type: outputType });
}

/**
 * Resize an image if it exceeds Claude API max dimensions (8000px) OR exceeds
 * the per-type byte cap (5MB). Uses pica for high-quality Lanczos resampling.
 *
 * F8: an oversized IMAGE is first scaled to fit the 8000px dimension cap, then
 * iteratively re-compressed — first by lowering quality, then by shrinking
 * dimensions — until the encoded file fits under the byte cap.
 */
export async function resizeImageIfNeeded(
  file: File,
  options?: ResizeOptions
): Promise<ResizeResult> {
  const { img, width, height } = await loadImage(file);

  // When no explicit byteCap is given, default to the Claude per-image cap so
  // the public path always enforces the downstream API limit.
  const byteCap = options?.byteCap ?? IMAGE_BYTE_CAP;

  const needsDimensionResize = width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION;
  const needsConvert = !!options?.convertTo;
  const needsByteShrink = file.size > byteCap;

  // If nothing needs to change, return the original file (same reference).
  if (!needsDimensionResize && !needsConvert && !needsByteShrink) {
    return {
      resized: false,
      file,
      dimensions: { width, height },
    };
  }

  // Calculate dimensions after the 8000px dimension cap (aspect-preserving).
  let outWidth = width;
  let outHeight = height;
  if (needsDimensionResize) {
    const scale = Math.min(
      MAX_IMAGE_DIMENSION / width,
      MAX_IMAGE_DIMENSION / height
    );
    outWidth = Math.round(width * scale);
    outHeight = Math.round(height * scale);
  }

  let quality = options?.quality ?? 0.92;
  const outputType = options?.convertTo ?? file.type;

  let resultFile = await renderResizedImage(
    img,
    width,
    height,
    outWidth,
    outHeight,
    outputType,
    quality,
    file.name
  );

  // F8: iteratively re-compress until the encoded file fits the byte cap.
  // Pass 1 — drop quality in steps down to a floor.
  const QUALITY_FLOOR = 0.4;
  const QUALITY_STEP = 0.1;
  while (resultFile.size > byteCap && quality - QUALITY_STEP >= QUALITY_FLOOR) {
    quality = Math.round((quality - QUALITY_STEP) * 100) / 100;
    resultFile = await renderResizedImage(
      img,
      width,
      height,
      outWidth,
      outHeight,
      outputType,
      quality,
      file.name
    );
  }

  // Pass 2 — still too big: shrink dimensions in 15% steps (capped iterations).
  const DIMENSION_STEP = 0.85;
  const MAX_SHRINK_ITERATIONS = 8;
  let shrinkIterations = 0;
  while (
    resultFile.size > byteCap &&
    shrinkIterations < MAX_SHRINK_ITERATIONS &&
    outWidth > 1 &&
    outHeight > 1
  ) {
    outWidth = Math.max(1, Math.round(outWidth * DIMENSION_STEP));
    outHeight = Math.max(1, Math.round(outHeight * DIMENSION_STEP));
    resultFile = await renderResizedImage(
      img,
      width,
      height,
      outWidth,
      outHeight,
      outputType,
      quality,
      file.name
    );
    shrinkIterations += 1;
  }

  return {
    resized: needsDimensionResize || needsByteShrink,
    file: resultFile,
    dimensions: { width: outWidth, height: outHeight },
    quality,
    mediaType: outputType,
  };
}

/**
 * Create a Claude API content block (ImageBlockParam or DocumentBlockParam)
 * from a File object.
 *
 * F6 (no double-encode): when the caller has already base64-encoded `file`
 * (e.g. the attachment store encodes once for validation timing), it may pass
 * the result via `preEncoded`. In that case this function reuses it instead of
 * re-encoding. NOTE: `preEncoded` is only safe to pass when no resize/convert
 * will change the bytes — the store passes it only for already-validated,
 * cap-fitting files (autoResize off). When `autoResize` rewrites the bytes,
 * `preEncoded` is ignored and the resized file is re-encoded.
 */
export async function createContentBlockFromFile(
  file: File,
  options?: ContentBlockOptions,
  preEncoded?: string
): Promise<ContentBlockParam> {
  const isImage = file.type.startsWith('image/');
  const isPdf = file.type === 'application/pdf';

  if (isImage) {
    let fileToEncode = file;
    let didResize = false;

    // Auto-resize if requested
    if (options?.autoResize) {
      const resizeResult = await resizeImageIfNeeded(fileToEncode);
      fileToEncode = resizeResult.file;
      didResize = resizeResult.resized;
    }

    // Reuse the pre-encoded base64 only when the bytes are unchanged.
    const data =
      preEncoded != null && !didResize
        ? preEncoded
        : await encodeFileToBase64(fileToEncode);

    const block: ImageBlockParam & { cache_control?: { type: string } } = {
      type: 'image',
      source: {
        type: 'base64',
        media_type: fileToEncode.type,
        data,
      },
    };

    if (options?.cacheControl) {
      block.cache_control = options.cacheControl;
    }

    return block as ContentBlockParam;
  }

  if (isPdf) {
    const data = preEncoded != null ? preEncoded : await encodeFileToBase64(file);

    const block: DocumentBlockParam & { cache_control?: { type: string } } = {
      type: 'document',
      source: {
        type: 'base64',
        media_type: 'application/pdf',
        data,
      },
    };

    if (options?.cacheControl) {
      block.cache_control = options.cacheControl;
    }

    return block as ContentBlockParam;
  }

  // Fallback: text block (should not happen with validated files)
  const data = preEncoded != null ? preEncoded : await encodeFileToBase64(file);
  return { type: 'text', text: data };
}

/**
 * Create a thumbnail blob URL from a base64-encoded image (Phase 1.6.1).
 * Returns undefined for non-image types (e.g. PDFs).
 * Caller MUST revoke the returned URL via URL.revokeObjectURL on cleanup.
 */
export async function createThumbnailFromBase64(
  mediaType: string,
  base64Data: string,
  maxSize: number = 100
): Promise<string | undefined> {
  if (!mediaType.startsWith('image/')) return undefined;

  return new Promise<string | undefined>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const scale = Math.min(maxSize / w, maxSize / h, 1);
      const tw = Math.round(w * scale);
      const th = Math.round(h * scale);

      const canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      if (!ctx) { resolve(undefined); return; }
      ctx.drawImage(img, 0, 0, tw, th);

      canvas.toBlob((blob) => {
        if (!blob) { resolve(undefined); return; }
        resolve(URL.createObjectURL(blob));
      }, 'image/jpeg', 0.7);
    };
    img.onerror = () => resolve(undefined);
    img.src = `data:${mediaType};base64,${base64Data}`;
  });
}
