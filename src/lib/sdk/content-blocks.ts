/**
 * Content Block Parameter Types (Request/Input)
 * Epic: File Upload — Phase 1: Content Block Type Definitions
 *
 * These types represent content blocks sent TO Claude (request-side).
 * Distinct from ContentBlock in type-guards.ts which represents response-side blocks.
 *
 * Aligns with Claude API content block spec:
 * - ImageBlockParam (base64 or URL image sources)
 * - DocumentBlockParam (base64 PDF source)
 * - TextBlockParam (plain text)
 */

// =============================================================================
// Constants
// =============================================================================

/** Claude API supported image MIME types */
export const SUPPORTED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
] as const;

/** Claude API supported document MIME types */
export const SUPPORTED_DOCUMENT_TYPES = ['application/pdf'] as const;

/** Claude API max image size: 5 MB */
export const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

/** Claude API max document size: 32 MB */
export const MAX_DOCUMENT_SIZE_BYTES = 32 * 1024 * 1024;

/** Claude API max image dimension (width or height) in pixels */
export const MAX_IMAGE_DIMENSION = 8000;

/** Claude API max PDF page count */
export const MAX_PDF_PAGES = 100;

// =============================================================================
// Types
// =============================================================================

export interface Base64ImageSource {
  type: 'base64';
  media_type: string;
  data: string;
}

export interface UrlImageSource {
  type: 'url';
  url: string;
}

export type ImageSource = Base64ImageSource | UrlImageSource;

export interface ImageBlockParam {
  type: 'image';
  source: ImageSource;
}

export interface Base64DocumentSource {
  type: 'base64';
  media_type: string;
  data: string;
}

export interface DocumentBlockParam {
  type: 'document';
  source: Base64DocumentSource;
}

export interface TextBlockParam {
  type: 'text';
  text: string;
}

export type ContentBlockParam =
  | ImageBlockParam
  | DocumentBlockParam
  | TextBlockParam;

// =============================================================================
// Type Guards
// =============================================================================

/**
 * Runtime type guard for ImageBlockParam.
 * Accepts unknown input, returns true if it's a valid image block.
 */
export function isImageBlockParam(block: unknown): block is ImageBlockParam {
  if (block === null || block === undefined || typeof block !== 'object') {
    return false;
  }
  const obj = block as Record<string, unknown>;
  if (obj.type !== 'image') {
    return false;
  }
  if (
    obj.source === null ||
    obj.source === undefined ||
    typeof obj.source !== 'object'
  ) {
    return false;
  }
  const source = obj.source as Record<string, unknown>;
  // H-3 fix: Validate nested fields to prevent malformed blocks
  if (source.type === 'base64') {
    return typeof source.media_type === 'string' && typeof source.data === 'string';
  }
  if (source.type === 'url') {
    return typeof source.url === 'string';
  }
  return false;
}

/**
 * Runtime type guard for DocumentBlockParam.
 * Accepts unknown input, returns true if it's a valid document block.
 */
export function isDocumentBlockParam(
  block: unknown
): block is DocumentBlockParam {
  if (block === null || block === undefined || typeof block !== 'object') {
    return false;
  }
  const obj = block as Record<string, unknown>;
  if (obj.type !== 'document') {
    return false;
  }
  if (
    obj.source === null ||
    obj.source === undefined ||
    typeof obj.source !== 'object'
  ) {
    return false;
  }
  const source = obj.source as Record<string, unknown>;
  // H-3 fix: Validate nested fields
  return source.type === 'base64' && typeof source.media_type === 'string' && typeof source.data === 'string';
}

/**
 * Runtime type guard for TextBlockParam.
 * Accepts unknown input, returns true if it's a valid text block.
 */
export function isTextBlockParam(block: unknown): block is TextBlockParam {
  if (block === null || block === undefined || typeof block !== 'object') {
    return false;
  }
  const obj = block as Record<string, unknown>;
  return obj.type === 'text' && typeof obj.text === 'string';
}

// =============================================================================
// Validation Helpers
// =============================================================================

/**
 * Check if a media type string is a supported image type.
 */
export function isSupportedImageType(mediaType: string): boolean {
  return (SUPPORTED_IMAGE_TYPES as readonly string[]).includes(mediaType);
}

/**
 * Check if a media type string is a supported document type.
 */
export function isSupportedDocumentType(mediaType: string): boolean {
  return (SUPPORTED_DOCUMENT_TYPES as readonly string[]).includes(mediaType);
}

/**
 * Check if a content block can actually be uploaded to Claude.
 * Rejects URL image sources (not supported for upload).
 */
export function isSupportedForUpload(block: ContentBlockParam): boolean {
  if (block.type === 'image') {
    if (block.source.type === 'url') {
      return false;
    }
    return isSupportedImageType(block.source.media_type);
  }
  if (block.type === 'document') {
    return isSupportedDocumentType(block.source.media_type);
  }
  // text blocks are always supported
  return true;
}

/**
 * Returns a human-readable reason why a block is unsupported for upload,
 * or null if the block is supported.
 */
export function getUnsupportedReason(
  block: ContentBlockParam
): string | null {
  if (block.type === 'image') {
    if (block.source.type === 'url') {
      return 'URL image sources are not supported for upload. Use base64 encoding instead.';
    }
    if (!isSupportedImageType(block.source.media_type)) {
      return `Unsupported image type "${block.source.media_type}". Supported: ${SUPPORTED_IMAGE_TYPES.join(', ')}`;
    }
    return null;
  }
  if (block.type === 'document') {
    if (!isSupportedDocumentType(block.source.media_type)) {
      return `Unsupported document type "${block.source.media_type}". Only PDF is supported.`;
    }
    return null;
  }
  // text blocks are always supported
  return null;
}
