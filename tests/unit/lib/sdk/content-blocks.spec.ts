/**
 * Content Block Parameter Type Tests
 * Epic: File Upload — Phase 1: Content Block Type Definitions
 *
 * TDD RED Phase — Tests written BEFORE implementation.
 * All 19 tests MUST FAIL until content-blocks.ts functions are implemented.
 *
 * Groups:
 *   1. ImageBlockParam (5 tests: CB-001 through CB-004)
 *   2. DocumentBlockParam (2 tests: CB-010, CB-011)
 *   3. TextBlockParam (1 test: CB-020)
 *   4. ContentBlockParam Union (1 test: CB-030)
 *   5. Edge Cases / Robustness (10 tests: CB-040 through CB-051)
 */

import { describe, it, expect } from 'vitest';
import type {
  ImageBlockParam,
  DocumentBlockParam,
  TextBlockParam,
  ContentBlockParam,
  Base64ImageSource,
  UrlImageSource,
  Base64DocumentSource,
} from '@/lib/sdk/content-blocks';
import {
  isImageBlockParam,
  isDocumentBlockParam,
  isTextBlockParam,
  isSupportedImageType,
  isSupportedDocumentType,
  isSupportedForUpload,
  getUnsupportedReason,
} from '@/lib/sdk/content-blocks';

// =============================================================================
// Test Fixtures
// =============================================================================

const base64ImageSource: Base64ImageSource = {
  type: 'base64',
  media_type: 'image/jpeg',
  data: '/9j/4AAQSkZJRgABAQ==',
};

const urlImageSource: UrlImageSource = {
  type: 'url',
  url: 'https://example.com/photo.jpg',
};

const validImageBlock: ImageBlockParam = {
  type: 'image',
  source: base64ImageSource,
};

const urlImageBlock: ImageBlockParam = {
  type: 'image',
  source: urlImageSource,
};

const base64DocumentSource: Base64DocumentSource = {
  type: 'base64',
  media_type: 'application/pdf',
  data: 'JVBERi0xLjQK',
};

const validDocumentBlock: DocumentBlockParam = {
  type: 'document',
  source: base64DocumentSource,
};

const validTextBlock: TextBlockParam = {
  type: 'text',
  text: 'User message text',
};

// =============================================================================
// Group 1: ImageBlockParam Type (5 tests)
// =============================================================================

describe('ImageBlockParam', () => {
  it('CB-001: accepts base64 image source', () => {
    expect(isImageBlockParam(validImageBlock)).toBe(true);
  });

  it('CB-002: accepts URL image source type', () => {
    expect(isImageBlockParam(urlImageBlock)).toBe(true);
  });

  it('CB-002b: rejects URL source in upload flow', () => {
    // URL images are typed for forward compat but NOT uploadable today
    expect(isSupportedForUpload(urlImageBlock)).toBe(false);
    const reason = getUnsupportedReason(urlImageBlock);
    expect(reason).not.toBeNull();
    expect(reason).toContain('URL');
  });

  it('CB-003: validates supported image media types', () => {
    const supportedTypes = [
      'image/jpeg',
      'image/png',
      'image/gif',
      'image/webp',
    ];
    for (const mediaType of supportedTypes) {
      expect(
        isSupportedImageType(mediaType),
        `expected ${mediaType} to be supported`
      ).toBe(true);
    }
  });

  it('CB-004: rejects unsupported image media types', () => {
    const unsupportedTypes = [
      'image/bmp',
      'image/tiff',
      'image/svg+xml',
      '',
    ];
    for (const mediaType of unsupportedTypes) {
      expect(
        isSupportedImageType(mediaType),
        `expected "${mediaType}" to be unsupported`
      ).toBe(false);
    }
  });
});

// =============================================================================
// Group 2: DocumentBlockParam Type (2 tests)
// =============================================================================

describe('DocumentBlockParam', () => {
  it('CB-010: accepts base64 PDF source', () => {
    expect(isDocumentBlockParam(validDocumentBlock)).toBe(true);
  });

  it('CB-011: requires application/pdf media type', () => {
    expect(isSupportedDocumentType('application/pdf')).toBe(true);

    const unsupportedDocTypes = [
      'application/msword',
      'text/plain',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ];
    for (const docType of unsupportedDocTypes) {
      expect(
        isSupportedDocumentType(docType),
        `expected "${docType}" to be unsupported`
      ).toBe(false);
    }
  });
});

// =============================================================================
// Group 3: TextBlockParam Type (1 test)
// =============================================================================

describe('TextBlockParam', () => {
  it('CB-020: accepts text content', () => {
    expect(isTextBlockParam(validTextBlock)).toBe(true);
  });
});

// =============================================================================
// Group 4: ContentBlockParam Union (1 test)
// =============================================================================

describe('ContentBlockParam union', () => {
  it('CB-030: discriminates block types', () => {
    const blocks: ContentBlockParam[] = [
      validImageBlock,
      validDocumentBlock,
      validTextBlock,
    ];

    // Each guard should match exactly one block
    const imageMatches = blocks.filter(isImageBlockParam);
    const documentMatches = blocks.filter(isDocumentBlockParam);
    const textMatches = blocks.filter(isTextBlockParam);

    expect(imageMatches).toHaveLength(1);
    expect(imageMatches[0]).toBe(validImageBlock);

    expect(documentMatches).toHaveLength(1);
    expect(documentMatches[0]).toBe(validDocumentBlock);

    expect(textMatches).toHaveLength(1);
    expect(textMatches[0]).toBe(validTextBlock);
  });
});

// =============================================================================
// Group 5: Edge Cases / Robustness (10 tests)
// =============================================================================

describe('Edge cases', () => {
  it('CB-040: rejects null input', () => {
    expect(isImageBlockParam(null)).toBe(false);
    expect(isDocumentBlockParam(null)).toBe(false);
    expect(isTextBlockParam(null)).toBe(false);
  });

  it('CB-041: rejects undefined input', () => {
    expect(isImageBlockParam(undefined)).toBe(false);
    expect(isDocumentBlockParam(undefined)).toBe(false);
    expect(isTextBlockParam(undefined)).toBe(false);
  });

  it('CB-042: rejects non-object input', () => {
    const nonObjects = ['hello', 42, true, ['array']];
    for (const value of nonObjects) {
      expect(
        isImageBlockParam(value),
        `isImageBlockParam should reject ${typeof value}`
      ).toBe(false);
      expect(
        isDocumentBlockParam(value),
        `isDocumentBlockParam should reject ${typeof value}`
      ).toBe(false);
      expect(
        isTextBlockParam(value),
        `isTextBlockParam should reject ${typeof value}`
      ).toBe(false);
    }
  });

  it('CB-043: rejects object with wrong type field', () => {
    const wrongType = { type: 'video', source: { type: 'base64', data: 'abc' } };
    expect(isImageBlockParam(wrongType)).toBe(false);
    expect(isDocumentBlockParam(wrongType)).toBe(false);
    expect(isTextBlockParam(wrongType)).toBe(false);
  });

  it('CB-044: rejects image block missing source', () => {
    const noSource = { type: 'image' };
    expect(isImageBlockParam(noSource)).toBe(false);
  });

  it('CB-045: rejects image block with invalid source', () => {
    const badSource = { type: 'image', source: 'not-an-object' };
    expect(isImageBlockParam(badSource)).toBe(false);
  });

  it('CB-046: rejects document block missing source', () => {
    const noSource = { type: 'document' };
    expect(isDocumentBlockParam(noSource)).toBe(false);
  });

  it('CB-047: rejects text block missing text field', () => {
    const noText = { type: 'text' };
    expect(isTextBlockParam(noText)).toBe(false);
  });

  it('CB-050: getUnsupportedReason returns null for supported blocks', () => {
    // A valid base64 image block should be fully supported
    const reason = getUnsupportedReason(validImageBlock);
    expect(reason).toBeNull();
  });

  it('CB-051: getUnsupportedReason explains unsupported document types', () => {
    const wordDocBlock: DocumentBlockParam = {
      type: 'document',
      source: {
        type: 'base64',
        media_type: 'application/msword',
        data: 'fakedata',
      },
    };
    const reason = getUnsupportedReason(wordDocBlock);
    expect(reason).not.toBeNull();
    expect(reason!.toLowerCase()).toContain('pdf');
  });
});
