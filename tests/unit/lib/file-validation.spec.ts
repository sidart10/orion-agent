/**
 * File Validation Utilities — RED Phase Tests
 * Epic: File Upload — Phase 2: File Validation
 *
 * 21 test cases covering:
 * - validateImageFile: 11 tests (FV-001 through FV-009)
 * - validatePdfFile: 6 tests (FV-020 through FV-025)
 * - validateFile: 4 tests (FV-030 through FV-033)
 *
 * All tests should FAIL against the stub implementation
 * (stubs return { valid: false, error: 'NOT_IMPLEMENTED' }).
 *
 * NOTE on pdf-lib: The package is NOT installed during the RED phase.
 * The stub does not import it, so no vi.mock('pdf-lib') is needed yet.
 * During the GREEN phase, install pdf-lib and add the vi.mock here.
 * The mockPdfLoad vi.fn() below pre-configures the expected mock behavior
 * so that test helper signatures remain stable across RED -> GREEN.
 */

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import {
  validateImageFile,
  validatePdfFile,
  validateFile,
  toRejectionReason,
  REDUCED_IMAGE_DIMENSION,
  MANY_IMAGES_THRESHOLD,
  IMAGE_BYTE_CAP,
  DOCUMENT_BYTE_CAP,
  type ValidationResult,
} from '@/lib/file-validation';

// =============================================================================
// Mock: pdf-lib
// =============================================================================

const { mockPdfLoad } = vi.hoisted(() => ({
  mockPdfLoad: vi.fn(),
}));

vi.mock('pdf-lib', () => ({ PDFDocument: { load: mockPdfLoad } }));

// =============================================================================
// Mock: Image element (jsdom does not support image loading)
// =============================================================================

let mockImageWidth = 800;
let mockImageHeight = 600;
let shouldImageLoadFail = false;

beforeAll(() => {
  // Mock Image constructor so setting .src triggers onload/onerror
  vi.stubGlobal(
    'Image',
    class MockImage {
      naturalWidth = mockImageWidth;
      naturalHeight = mockImageHeight;
      onload: (() => void) | null = null;
      onerror: ((err: Error) => void) | null = null;

      set src(_url: string) {
        // Use queueMicrotask for faster async resolution than setTimeout
        queueMicrotask(() => {
          if (shouldImageLoadFail) {
            this.onerror?.(new Error('Failed to load image'));
          } else {
            // Re-read dimensions at load time (they may have changed since construction)
            this.naturalWidth = mockImageWidth;
            this.naturalHeight = mockImageHeight;
            this.onload?.();
          }
        });
      }
    }
  );

  // Mock URL.createObjectURL / revokeObjectURL
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:mock-url'),
    revokeObjectURL: vi.fn(),
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// =============================================================================
// Helper: Create mock files
// =============================================================================

/**
 * Create a File object with a given name, MIME type, and apparent size.
 *
 * For large files we use Object.defineProperty to override .size
 * rather than allocating real multi-MB buffers.
 */
function createMockFile(name: string, type: string, sizeBytes: number): File {
  const smallBuffer = new Uint8Array(Math.min(sizeBytes, 1024));
  const file = new File([smallBuffer], name, { type });
  if (sizeBytes > 1024) {
    Object.defineProperty(file, 'size', { value: sizeBytes, writable: false });
  }
  return file;
}

/**
 * Create a File that will appear as an image with given dimensions.
 * Sets the module-level mockImageWidth/Height so that the Image mock
 * reports these dimensions when .src is set.
 */
function createMockImageFile(
  name: string,
  width: number,
  height: number,
  options?: { type?: string; sizeBytes?: number }
): File {
  mockImageWidth = width;
  mockImageHeight = height;
  shouldImageLoadFail = false;
  const mimeType = options?.type ?? 'image/png';
  const size = options?.sizeBytes ?? 1024 * 1024; // default 1MB
  return createMockFile(name, mimeType, size);
}

/**
 * Create a File that simulates a corrupt/unloadable image.
 * The Image mock will fire onerror instead of onload.
 */
function createCorruptImageFile(name: string): File {
  shouldImageLoadFail = true;
  return createMockFile(name, 'image/jpeg', 1024);
}

/**
 * Create a File that simulates a valid PDF with N pages.
 * Configures the pdf-lib mock to return a document with getPageCount() => pageCount.
 *
 * NOTE: mockPdfLoad is a local vi.fn() in RED phase. In GREEN phase,
 * this will be wired to vi.mock('pdf-lib') so PDFDocument.load calls
 * route through here.
 */
function createMockPdfFile(name: string, pageCount: number, sizeBytes?: number): File {
  const file = createMockFile(name, 'application/pdf', sizeBytes ?? 1024 * 1024);
  mockPdfLoad.mockResolvedValue({
    getPageCount: () => pageCount,
  });
  return file;
}

/**
 * Create a File that masquerades as PDF but is not parseable.
 * Configures the pdf-lib mock to throw on load.
 */
function createFakePdfFile(name: string): File {
  const file = createMockFile(name, 'application/pdf', 1024);
  mockPdfLoad.mockRejectedValue(new Error('Failed to parse PDF'));
  return file;
}

/**
 * Create a File with specific magic bytes at the start and no MIME type.
 * Used to test magic-byte-based type detection (FV-033).
 */
function createFileWithMagicBytes(name: string, magicBytes: number[]): File {
  const buffer = new Uint8Array(1024);
  buffer.set(new Uint8Array(magicBytes), 0);
  return new File([buffer], name, { type: '' }); // Empty MIME type
}

// =============================================================================
// Reset mocks between tests
// =============================================================================

beforeEach(() => {
  mockImageWidth = 800;
  mockImageHeight = 600;
  shouldImageLoadFail = false;
  mockPdfLoad.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// 2.1 Image Validation (11 tests)
// =============================================================================

describe('validateImageFile', () => {
  it('FV-001: accepts valid JPEG under 5MB', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 1024 * 1024); // 1MB
    mockImageWidth = 800;
    mockImageHeight = 600;
    const result = await validateImageFile(file);
    expect(result.valid).toBe(true);
  });

  it('FV-002: accepts valid PNG under 5MB', async () => {
    const file = createMockFile('test.png', 'image/png', 2 * 1024 * 1024); // 2MB
    mockImageWidth = 1920;
    mockImageHeight = 1080;
    const result = await validateImageFile(file);
    expect(result.valid).toBe(true);
  });

  it('FV-003: accepts valid GIF under 5MB', async () => {
    const file = createMockFile('test.gif', 'image/gif', 500 * 1024); // 500KB
    mockImageWidth = 400;
    mockImageHeight = 300;
    const result = await validateImageFile(file);
    expect(result.valid).toBe(true);
  });

  it('FV-004: accepts valid WebP under 5MB', async () => {
    const file = createMockFile('test.webp', 'image/webp', 1024 * 1024); // 1MB
    mockImageWidth = 1200;
    mockImageHeight = 900;
    const result = await validateImageFile(file);
    expect(result.valid).toBe(true);
  });

  it('FV-005: rejects image over 5MB', async () => {
    const file = createMockFile('large.jpg', 'image/jpeg', 6 * 1024 * 1024); // 6MB
    const result = await validateImageFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('IMAGE_TOO_LARGE');
    expect(result.details).toContain('5MB');
  });

  it('FV-006: rejects unsupported image format', async () => {
    const file = createMockFile('test.bmp', 'image/bmp', 1024 * 1024);
    const result = await validateImageFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('UNSUPPORTED_FORMAT');
  });

  it('FV-007: rejects oversized dimensions (>8000px)', async () => {
    const file = createMockImageFile('huge.png', 10000, 5000);
    const result = await validateImageFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('DIMENSIONS_TOO_LARGE');
  });

  it('FV-008: accepts image at exactly 8000x8000', async () => {
    const file = createMockImageFile('max.png', 8000, 8000);
    const result = await validateImageFile(file);
    expect(result.valid).toBe(true);
  });

  it('FV-008b: enforces reduced dimension limit (2000px) when >20 images', async () => {
    // 4000x3000 should fail when there are 25 images in the request
    const file = createMockImageFile('photo.png', 4000, 3000);
    const result = await validateImageFile(file, { totalImageCount: 25 });
    expect(result.valid).toBe(false);
    expect(result.error).toBe('DIMENSIONS_TOO_LARGE');
    expect(result.details).toContain('2000');
  });

  it('FV-008c: accepts 2000x2000 when >20 images', async () => {
    const file = createMockImageFile('photo.png', 2000, 2000);
    const result = await validateImageFile(file, { totalImageCount: 25 });
    expect(result.valid).toBe(true);
  });

  it('FV-009: handles corrupt image gracefully', async () => {
    const file = createCorruptImageFile('corrupt.jpg');
    const result = await validateImageFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('INVALID_FILE');
  });
});

// =============================================================================
// 2.2 PDF Validation (6 tests)
// =============================================================================

describe('validatePdfFile', () => {
  it('FV-020: accepts valid PDF under 32MB', async () => {
    const file = createMockPdfFile('doc.pdf', 10, 10 * 1024 * 1024); // 10MB, 10 pages
    const result = await validatePdfFile(file);
    expect(result.valid).toBe(true);
  });

  it('FV-021: rejects PDF over 32MB', async () => {
    const file = createMockFile('huge.pdf', 'application/pdf', 35 * 1024 * 1024); // 35MB
    const result = await validatePdfFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('PDF_TOO_LARGE');
    expect(result.details).toContain('32MB');
  });

  it('FV-022: rejects PDF over 100 pages', async () => {
    const file = createMockPdfFile('long.pdf', 150); // 150 pages
    const result = await validatePdfFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('TOO_MANY_PAGES');
    expect(result.details).toContain('100');
  });

  it('FV-023: accepts PDF at exactly 100 pages', async () => {
    const file = createMockPdfFile('max.pdf', 100); // exactly 100
    const result = await validatePdfFile(file);
    expect(result.valid).toBe(true);
  });

  it('FV-024: rejects fake PDF (non-PDF with .pdf extension)', async () => {
    const file = createFakePdfFile('fake.pdf');
    const result = await validatePdfFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('INVALID_PDF');
  });

  it('FV-025: extracts page count from valid PDF', async () => {
    const file = createMockPdfFile('doc.pdf', 42);
    const result = await validatePdfFile(file);
    expect(result.pageCount).toBe(42);
  });
});

// =============================================================================
// 2.3 Generic File Validation (4 tests)
// =============================================================================

describe('validateFile', () => {
  it('FV-030: routes image types to image validation', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 1024 * 1024);
    mockImageWidth = 800;
    mockImageHeight = 600;
    const result = await validateFile(file);
    expect(result.fileType).toBe('image');
  });

  it('FV-031: routes PDF to PDF validation', async () => {
    const file = createMockPdfFile('doc.pdf', 5, 1024 * 1024);
    const result = await validateFile(file);
    expect(result.fileType).toBe('document');
  });

  it('FV-032: rejects unsupported file types', async () => {
    const file = createMockFile('video.mp4', 'video/mp4', 1024 * 1024);
    const result = await validateFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('UNSUPPORTED_FILE_TYPE');
  });

  it('FV-033: detects type from magic bytes when MIME is missing', async () => {
    // JPEG magic bytes: FF D8 FF
    const file = createFileWithMagicBytes('unknown', [0xff, 0xd8, 0xff]);
    mockImageWidth = 800;
    mockImageHeight = 600;
    const result = await validateFile(file);
    expect(result.fileType).toBe('image');
  });
});

// =============================================================================
// BF-5: GIF/WebP Magic Bytes Detection
// =============================================================================

describe('GIF/WebP magic bytes (BF-5)', () => {
  it('BF5-001: detects GIF from magic bytes', async () => {
    // GIF89a: 47 49 46 38 39 61
    const file = createFileWithMagicBytes('animation', [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    mockImageWidth = 200;
    mockImageHeight = 200;
    const result = await validateFile(file);
    expect(result.fileType).toBe('image');
  });

  it('BF5-002: detects GIF87a variant', async () => {
    // GIF87a: 47 49 46 38 37 61
    const file = createFileWithMagicBytes('old-gif', [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]);
    mockImageWidth = 200;
    mockImageHeight = 200;
    const result = await validateFile(file);
    expect(result.fileType).toBe('image');
  });

  it('BF5-003: detects WebP from RIFF container magic bytes', async () => {
    // RIFF....WEBP: 52 49 46 46 xx xx xx xx 57 45 42 50
    const riffHeader = [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];
    const file = createFileWithMagicBytes('photo', riffHeader);
    mockImageWidth = 400;
    mockImageHeight = 300;
    const result = await validateFile(file);
    expect(result.fileType).toBe('image');
  });

  it('BF5-004: rejects RIFF container that is not WebP (e.g. AVI)', async () => {
    // RIFF....AVI : 52 49 46 46 xx xx xx xx 41 56 49 20
    const aviHeader = [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x41, 0x56, 0x49, 0x20];
    const file = createFileWithMagicBytes('video', aviHeader);
    const result = await validateFile(file);
    expect(result.valid).toBe(false);
  });
});

// =============================================================================
// F8: Per-type byte caps (named constants matching Claude API)
// =============================================================================

describe('per-type byte caps (F8)', () => {
  it('FBC-001: IMAGE_BYTE_CAP is 5MB', () => {
    expect(IMAGE_BYTE_CAP).toBe(5 * 1024 * 1024);
  });

  it('FBC-002: DOCUMENT_BYTE_CAP is 32MB', () => {
    expect(DOCUMENT_BYTE_CAP).toBe(32 * 1024 * 1024);
  });

  it('FBC-003: validateImageFile rejects an image over the image byte cap', async () => {
    const file = createMockFile('big.png', 'image/png', IMAGE_BYTE_CAP + 1);
    const result = await validateImageFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('IMAGE_TOO_LARGE');
  });

  it('FBC-004: validatePdfFile rejects a PDF over the document byte cap', async () => {
    const file = createMockFile('big.pdf', 'application/pdf', DOCUMENT_BYTE_CAP + 1);
    const result = await validatePdfFile(file);
    expect(result.valid).toBe(false);
    expect(result.error).toBe('PDF_TOO_LARGE');
  });
});

// =============================================================================
// F2: toRejectionReason mapping (8 enums -> 2 categories + friendly message)
// =============================================================================

describe('toRejectionReason (F2)', () => {
  const tooLarge = ['IMAGE_TOO_LARGE', 'PDF_TOO_LARGE', 'DIMENSIONS_TOO_LARGE', 'TOO_MANY_PAGES'];
  const unsupported = ['UNSUPPORTED_FORMAT', 'UNSUPPORTED_FILE_TYPE', 'INVALID_FILE', 'INVALID_PDF'];

  it.each(tooLarge)('TRR-too_large: %s maps to too_large', (code) => {
    const info = toRejectionReason({ valid: false, error: code } as ValidationResult);
    expect(info.reason).toBe('too_large');
    expect(info.message).toBeTruthy();
  });

  it.each(unsupported)('TRR-unsupported: %s maps to unsupported', (code) => {
    const info = toRejectionReason({ valid: false, error: code } as ValidationResult);
    expect(info.reason).toBe('unsupported');
    expect(info.message).toBeTruthy();
  });

  it('TRR-details: prefers validator details text for the message', () => {
    const info = toRejectionReason({
      valid: false,
      error: 'IMAGE_TOO_LARGE',
      details: 'Image exceeds 5MB limit (6.0MB)',
    });
    expect(info.reason).toBe('too_large');
    expect(info.message).toBe('Image exceeds 5MB limit (6.0MB)');
  });

  it('TRR-unknown: free-form / unknown codes default to unsupported', () => {
    const info = toRejectionReason({ valid: false, error: 'Some weird thing' });
    expect(info.reason).toBe('unsupported');
    expect(info.message).toBeTruthy();
  });
});
