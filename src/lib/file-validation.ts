/**
 * File Validation Utilities
 * Epic: File Upload — Phase 2: File Validation
 *
 * Validates files against Claude API constraints before upload.
 * Uses constants from content-blocks.ts for limit values.
 */

import {
  SUPPORTED_IMAGE_TYPES,
  MAX_IMAGE_SIZE_BYTES,
  MAX_DOCUMENT_SIZE_BYTES,
  MAX_IMAGE_DIMENSION,
  MAX_PDF_PAGES,
} from '@/lib/sdk/content-blocks';

// =============================================================================
// Constants
// =============================================================================

/** Reduced max dimension when >20 images in a single request */
export const REDUCED_IMAGE_DIMENSION = 2000;

/** Threshold: requests with more than this many images use reduced dimension limit */
export const MANY_IMAGES_THRESHOLD = 20;

/**
 * Per-type byte caps matching the downstream Claude API limits.
 *
 * Claude API constraints (https://docs.anthropic.com/en/docs/build-with-claude/vision
 * and the PDF support docs): images are limited to 5MB per image and PDFs/documents
 * to 32MB per document. These mirror MAX_IMAGE_SIZE_BYTES / MAX_DOCUMENT_SIZE_BYTES
 * from content-blocks.ts and are re-exported here as the named per-type byte caps so
 * encoding-side resize logic can target the exact same numbers (F8).
 */
export const IMAGE_BYTE_CAP = MAX_IMAGE_SIZE_BYTES; // 5MB — Claude API per-image limit
export const DOCUMENT_BYTE_CAP = MAX_DOCUMENT_SIZE_BYTES; // 32MB — Claude API per-document limit

// =============================================================================
// Types
// =============================================================================

export interface ValidationResult {
  valid: boolean;
  error?: string;
  details?: string;
  fileType?: 'image' | 'document';
  pageCount?: number;
}

export interface ImageValidationOptions {
  totalImageCount?: number;
}

/**
 * Structured, 2-category rejection reason consumed by the attachment store to
 * render a non-retryable "rejected" chip. The raw 8-enum ValidationResult.error
 * codes collapse into these two buckets.
 */
export type RejectionReason = 'too_large' | 'unsupported';

/** Result of mapping a failed ValidationResult to a structured rejection. */
export interface RejectionInfo {
  reason: RejectionReason;
  /** Friendly, human-readable message suitable for direct UI display. */
  message: string;
}

// =============================================================================
// Magic bytes signatures
// =============================================================================

const MAGIC_BYTES: Array<{ bytes: number[]; mimeType: string; offset?: number }> = [
  { bytes: [0xff, 0xd8, 0xff], mimeType: 'image/jpeg' },
  { bytes: [0x89, 0x50, 0x4e, 0x47], mimeType: 'image/png' },
  { bytes: [0x25, 0x50, 0x44, 0x46], mimeType: 'application/pdf' },
  { bytes: [0x47, 0x49, 0x46, 0x38], mimeType: 'image/gif' },
  // WebP: RIFF container with "WEBP" at offset 8
  { bytes: [0x57, 0x45, 0x42, 0x50], mimeType: 'image/webp', offset: 8 },
];

// =============================================================================
// Internal helpers
// =============================================================================

function isImageType(mimeType: string): boolean {
  return (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(mimeType);
}

function isPdfType(mimeType: string): boolean {
  return mimeType === 'application/pdf';
}

/**
 * Read a File (or Blob) as an ArrayBuffer, using FileReader for jsdom compatibility.
 */
function readAsArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  // Prefer the native .arrayBuffer() method when available
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  // Fallback to FileReader for environments without Blob.arrayBuffer
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Read the first N bytes of a File as a Uint8Array.
 */
async function readMagicBytes(file: File, count: number): Promise<Uint8Array> {
  const slice = file.slice(0, count);
  const buffer = await readAsArrayBuffer(slice);
  return new Uint8Array(buffer);
}

/**
 * Detect MIME type from magic bytes.
 * Reads 12 bytes to support RIFF-container formats like WebP (BF-5).
 */
async function detectMimeFromMagicBytes(file: File): Promise<string | null> {
  const header = await readMagicBytes(file, 12);
  for (const sig of MAGIC_BYTES) {
    const offset = sig.offset ?? 0;
    if (header.length < offset + sig.bytes.length) continue;
    let match = true;
    for (let i = 0; i < sig.bytes.length; i++) {
      if (header[offset + i] !== sig.bytes[i]) {
        match = false;
        break;
      }
    }
    if (match) return sig.mimeType;
  }
  return null;
}

/**
 * Load an image and return its natural dimensions.
 */
function loadImageDimensions(file: File): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

// =============================================================================
// Validation Functions
// =============================================================================

/**
 * Validate an image file against Claude API constraints.
 *
 * Checks: MIME type, file size (5MB), dimensions (8000px or 2000px if many images).
 */
export async function validateImageFile(
  file: File,
  options?: ImageValidationOptions,
): Promise<ValidationResult> {
  // Check MIME type
  if (!isImageType(file.type)) {
    return { valid: false, error: 'UNSUPPORTED_FORMAT' };
  }

  // Check file size against the explicit per-type byte cap (Claude API: 5MB/image)
  if (file.size > IMAGE_BYTE_CAP) {
    return {
      valid: false,
      error: 'IMAGE_TOO_LARGE',
      details: `Image exceeds 5MB limit (${(file.size / (1024 * 1024)).toFixed(1)}MB)`,
    };
  }

  // Load image to check dimensions
  let dimensions: { width: number; height: number };
  try {
    dimensions = await loadImageDimensions(file);
  } catch {
    return { valid: false, error: 'INVALID_FILE' };
  }

  // Determine dimension limit
  const maxDim =
    options?.totalImageCount != null && options.totalImageCount > MANY_IMAGES_THRESHOLD
      ? REDUCED_IMAGE_DIMENSION
      : MAX_IMAGE_DIMENSION;

  if (dimensions.width > maxDim || dimensions.height > maxDim) {
    return {
      valid: false,
      error: 'DIMENSIONS_TOO_LARGE',
      details: `Image dimensions exceed ${maxDim}px limit (${dimensions.width}x${dimensions.height})`,
    };
  }

  return { valid: true };
}

/**
 * Validate a PDF file against Claude API constraints.
 *
 * Checks: file size (32MB), page count (100), PDF integrity.
 */
export async function validatePdfFile(file: File): Promise<ValidationResult> {
  // Check file size against the explicit per-type byte cap (Claude API: 32MB/document)
  if (file.size > DOCUMENT_BYTE_CAP) {
    return {
      valid: false,
      error: 'PDF_TOO_LARGE',
      details: `PDF exceeds 32MB limit (${(file.size / (1024 * 1024)).toFixed(0)}MB)`,
    };
  }

  // Parse PDF to get page count
  let pageCount: number;
  try {
    // pdf-lib is heavy and only needed for page-count validation — dynamic
    // import keeps it out of the startup chunk (attachmentStore → AppShell).
    const { PDFDocument } = await import('pdf-lib');
    const buffer = await readAsArrayBuffer(file);
    // ignoreEncryption: pdf-lib THROWS on any encrypted/permission-protected PDF
    // otherwise — and a large share of real-world PDFs carry encryption even
    // when no password is required. We only need the page count for validation
    // (never editing), so reading past the encryption flag is correct and safe.
    const pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
    pageCount = pdfDoc.getPageCount();
  } catch {
    return { valid: false, error: 'INVALID_PDF' };
  }

  // Check page count
  if (pageCount > MAX_PDF_PAGES) {
    return {
      valid: false,
      error: 'TOO_MANY_PAGES',
      details: `PDF has ${pageCount} pages, max is 100`,
    };
  }

  return { valid: true, pageCount };
}

/**
 * Validate any file by routing to the appropriate validator.
 *
 * Routes images to validateImageFile, PDFs to validatePdfFile.
 * Falls back to magic byte detection if MIME type is missing.
 */
export async function validateFile(file: File): Promise<ValidationResult> {
  let mimeType = file.type;

  // If MIME type is missing, try magic bytes
  if (!mimeType) {
    const detected = await detectMimeFromMagicBytes(file);
    if (detected) {
      mimeType = detected;
    }
  }

  // Route to appropriate validator
  if (isImageType(mimeType)) {
    const result = await validateImageFile(
      // If the original file had no MIME, create a new File with the detected type
      file.type ? file : new File([file], file.name, { type: mimeType }),
    );
    return { ...result, fileType: 'image' };
  }

  if (isPdfType(mimeType)) {
    const result = await validatePdfFile(file);
    return { ...result, fileType: 'document' };
  }

  return { valid: false, error: 'UNSUPPORTED_FILE_TYPE' };
}

// =============================================================================
// Rejection Mapping
// =============================================================================

/**
 * Map a failed ValidationResult to a structured 2-category rejection plus a
 * friendly human message. Consumed by the attachment store to surface a
 * non-retryable "rejected" chip (instead of silently deleting the attachment).
 *
 * Mapping of the 8 raw ValidationResult.error codes:
 *   - IMAGE_TOO_LARGE / PDF_TOO_LARGE / DIMENSIONS_TOO_LARGE / TOO_MANY_PAGES → 'too_large'
 *   - UNSUPPORTED_FORMAT / UNSUPPORTED_FILE_TYPE / INVALID_FILE / INVALID_PDF → 'unsupported'
 *
 * Unknown / free-form error strings fall back to 'unsupported' (the safe,
 * non-retryable default). When the result carries `details`, that richer text
 * is preferred for the friendly message.
 */
export function toRejectionReason(result: ValidationResult): RejectionInfo {
  const code = result.error;

  const tooLargeCodes = new Set<string>([
    'IMAGE_TOO_LARGE',
    'PDF_TOO_LARGE',
    'DIMENSIONS_TOO_LARGE',
    'TOO_MANY_PAGES',
  ]);

  const reason: RejectionReason =
    code != null && tooLargeCodes.has(code) ? 'too_large' : 'unsupported';

  // Prefer the validator's own details text when present, else a per-code message.
  let message: string;
  if (result.details) {
    message = result.details;
  } else {
    switch (code) {
      case 'IMAGE_TOO_LARGE':
        message = 'This image is too large (max 5MB).';
        break;
      case 'PDF_TOO_LARGE':
        message = 'This PDF is too large (max 32MB).';
        break;
      case 'DIMENSIONS_TOO_LARGE':
        message = 'This image is too large.';
        break;
      case 'TOO_MANY_PAGES':
        message = 'This PDF has too many pages (max 100).';
        break;
      case 'UNSUPPORTED_FORMAT':
      case 'UNSUPPORTED_FILE_TYPE':
        message = 'This file type is not supported.';
        break;
      case 'INVALID_FILE':
        message =
          "This image couldn't be read — it may be corrupted or saved in an unsupported format.";
        break;
      case 'INVALID_PDF':
        message = "This PDF couldn't be read — it may be corrupted or password-protected.";
        break;
      default:
        message = code || 'This file could not be added.';
    }
  }

  return { reason, message };
}
