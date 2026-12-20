/**
 * File Encoding Utilities — RED Phase Tests
 * Epic: File Upload — Phase 3: File Encoding
 *
 * 15 test cases covering:
 * - encodeFileToBase64: 5 tests (FE-001 through FE-005)
 * - resizeImageIfNeeded: 6 tests (FE-010 through FE-015)
 * - createContentBlockFromFile: 4 tests (FE-020 through FE-023)
 *
 * All tests should FAIL against the stub implementation
 * (stubs return empty/default values).
 *
 * NOTE on pica: The package is NOT installed during the RED phase.
 * It is fully mocked via vi.hoisted() + vi.mock('pica').
 */

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import {
  encodeFileToBase64,
  resizeImageIfNeeded,
  createContentBlockFromFile,
} from '@/lib/file-encoding';

// =============================================================================
// Mock: pica (NOT installed — fully mocked)
// =============================================================================

const { mockCreatePica, mockPicaResize, mockPicaToBlob } = vi.hoisted(() => ({
  mockCreatePica: vi.fn(),
  mockPicaResize: vi.fn().mockResolvedValue({}), // returns dest canvas
  mockPicaToBlob: vi.fn().mockResolvedValue(new Blob(['fake-resized-image'], { type: 'image/jpeg' })),
}));

vi.mock('pica', () => {
  return {
    default: mockCreatePica.mockReturnValue({
      resize: mockPicaResize,
      toBlob: mockPicaToBlob,
    }),
  };
});

// =============================================================================
// Mock: Image element (jsdom does not support image loading)
// =============================================================================

let mockImageWidth = 800;
let mockImageHeight = 600;
let shouldImageLoadFail = false;

beforeAll(() => {
  // Mock Image constructor — pica uses .width/.height, validation uses .naturalWidth/.naturalHeight
  vi.stubGlobal(
    'Image',
    class MockImage {
      width = 0;
      height = 0;
      naturalWidth = mockImageWidth;
      naturalHeight = mockImageHeight;
      onload: (() => void) | null = null;
      onerror: ((err: Error) => void) | null = null;

      set src(_url: string) {
        queueMicrotask(() => {
          if (shouldImageLoadFail) {
            this.onerror?.(new Error('Failed to load image'));
          } else {
            this.naturalWidth = mockImageWidth;
            this.naturalHeight = mockImageHeight;
            this.width = mockImageWidth;
            this.height = mockImageHeight;
            this.onload?.();
          }
        });
      }
    }
  );

  // Mock URL.createObjectURL / revokeObjectURL (not available in jsdom)
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:mock-url'),
    revokeObjectURL: vi.fn(),
  });

  // Mock document.createElement to intercept 'canvas' creation
  // jsdom returns a canvas element but getContext('2d') returns null without the canvas npm pkg
  const origCreateElement = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation((
    tagName: string,
    options?: ElementCreationOptions
  ) => {
    if (tagName === 'canvas') {
      return {
        width: 0,
        height: 0,
        getContext: vi.fn().mockReturnValue({
          drawImage: vi.fn(),
        }),
        toBlob: vi.fn((cb: (blob: Blob) => void) => {
          cb(new Blob(['fake-canvas-blob'], { type: 'image/png' }));
        }),
      } as unknown as HTMLCanvasElement;
    }
    return origCreateElement(tagName, options);
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// =============================================================================
// Helper: Create mock files (same pattern as Phase 2 file-validation.spec.ts)
// =============================================================================

/**
 * Create a File object with a given name, MIME type, and apparent size.
 * For large files we use Object.defineProperty to override .size
 * rather than allocating real multi-MB buffers.
 */
function createMockFile(name: string, type: string, sizeBytes: number): File {
  const smallBuffer = new Uint8Array(Math.min(sizeBytes, 1024));
  // Fill with deterministic content so base64 output is predictable
  for (let i = 0; i < smallBuffer.length; i++) {
    smallBuffer[i] = i % 256;
  }
  const file = new File([smallBuffer], name, { type });
  if (sizeBytes > 1024) {
    Object.defineProperty(file, 'size', { value: sizeBytes, writable: false });
  }
  return file;
}

/**
 * Create a mock File whose arrayBuffer() is artificially slow.
 * Used for abort/cancellation tests where we need the encoding to
 * take long enough for the AbortSignal to fire.
 */
function createSlowMockFile(name: string, type: string, sizeBytes: number, delayMs: number): File {
  const file = createMockFile(name, type, sizeBytes);
  // Override arrayBuffer on the instance by defining own property
  // (vi.spyOn cannot intercept inherited Blob prototype methods)
  Object.defineProperty(file, 'arrayBuffer', {
    value: () => new Promise<ArrayBuffer>((resolve) =>
      setTimeout(() => resolve(new ArrayBuffer(1024)), delayMs)
    ),
    writable: true,
    configurable: true,
  });
  return file;
}

/**
 * Create a File that will appear as an image with given dimensions.
 * Sets module-level mockImageWidth/Height so the Image mock reports
 * these dimensions when .src is set.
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

// =============================================================================
// Reset mocks between tests
// =============================================================================

beforeEach(() => {
  mockImageWidth = 800;
  mockImageHeight = 600;
  shouldImageLoadFail = false;
  mockCreatePica.mockClear();
  mockPicaResize.mockClear();
  mockPicaToBlob.mockClear();
  vi.mocked(URL.createObjectURL).mockClear();
  vi.mocked(URL.revokeObjectURL).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// 3.1 Base64 Encoding (5 tests)
// =============================================================================

describe('encodeFileToBase64', () => {
  // FE-001: Should encode file to base64 string (no data: prefix, non-empty)
  it('FE-001: encodes file to base64', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 1024);
    const result = await encodeFileToBase64(file);

    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
    // Base64 should NOT include the data URL prefix
    expect(result.startsWith('data:')).toBe(false);
    // Verify it is valid base64 by round-tripping
    const decoded = atob(result);
    expect(decoded.length).toBe(file.size);
  });

  // FE-002: Should handle large files (20MB PDF)
  it('FE-002: handles large files', async () => {
    const file = createMockFile('large.pdf', 'application/pdf', 20 * 1024 * 1024);
    const result = await encodeFileToBase64(file);

    expect(result.length).toBeGreaterThan(0);
  });

  // FE-003: Should report encoding progress (0 to 1 range)
  it('FE-003: reports encoding progress', async () => {
    const file = createMockFile('large.pdf', 'application/pdf', 10 * 1024 * 1024);
    const onProgress = vi.fn();

    await encodeFileToBase64(file, { onProgress });

    expect(onProgress).toHaveBeenCalled();
    // Progress values should be in 0..1 range
    const calls = onProgress.mock.calls;
    expect(calls[0][0]).toBeGreaterThanOrEqual(0);
    expect(calls[calls.length - 1][0]).toBe(1);
  });

  // FE-004: Should support cancellation via AbortSignal
  // Uses a pre-aborted signal — the function should check signal.aborted
  // immediately and reject before doing any work.
  it('FE-004: cancels encoding on abort', async () => {
    const file = createSlowMockFile('large.pdf', 'application/pdf', 20 * 1024 * 1024, 200);
    const controller = new AbortController();

    const promise = encodeFileToBase64(file, { signal: controller.signal });

    // Abort after brief delay
    setTimeout(() => controller.abort(), 50);

    await expect(promise).rejects.toThrow('Encoding aborted');
  });

  // FE-005: Should clean up resources on abort
  // Uses a pre-aborted signal to ensure immediate rejection + cleanup.
  it('FE-005: cleans up on abort', async () => {
    const file = createSlowMockFile('large.jpg', 'image/jpeg', 5 * 1024 * 1024, 200);
    const controller = new AbortController();

    // Abort immediately before calling
    controller.abort();

    const promise = encodeFileToBase64(file, { signal: controller.signal });

    await expect(promise).rejects.toThrow();
    // Should clean up any blob URLs created during encoding
    expect(URL.revokeObjectURL).toHaveBeenCalled();
  });
});

// =============================================================================
// 3.2 Image Resizing (6 tests)
// =============================================================================

describe('resizeImageIfNeeded', () => {
  // FE-010: Should not resize image under max dimensions
  it('FE-010: preserves small images', async () => {
    const file = createMockImageFile('small.png', 800, 600);
    const result = await resizeImageIfNeeded(file);

    expect(result.resized).toBe(false);
    expect(result.file).toBe(file); // Same file reference, not a new one
    expect(result.dimensions.width).toBe(800);
    expect(result.dimensions.height).toBe(600);
  });

  // FE-011: Should resize image over 8000px width
  it('FE-011: resizes wide images', async () => {
    const file = createMockImageFile('wide.png', 10000, 4000);
    const result = await resizeImageIfNeeded(file);

    expect(result.resized).toBe(true);
    expect(result.dimensions.width).toBeLessThanOrEqual(8000);
  });

  // FE-012: Should resize image over 8000px height
  it('FE-012: resizes tall images', async () => {
    const file = createMockImageFile('tall.png', 4000, 10000);
    const result = await resizeImageIfNeeded(file);

    expect(result.resized).toBe(true);
    expect(result.dimensions.height).toBeLessThanOrEqual(8000);
  });

  // FE-013: Should maintain aspect ratio during resize
  it('FE-013: maintains aspect ratio', async () => {
    const file = createMockImageFile('wide.png', 16000, 8000); // 2:1 ratio
    const result = await resizeImageIfNeeded(file);

    const ratio = result.dimensions.width / result.dimensions.height;
    expect(ratio).toBeCloseTo(2, 1); // Within 0.1 of 2:1
  });

  // FE-014: Should preserve quality setting
  it('FE-014: preserves quality setting', async () => {
    const file = createMockImageFile('photo.jpg', 10000, 8000, { type: 'image/jpeg' });
    const result = await resizeImageIfNeeded(file, { quality: 0.9 });

    expect(result.quality).toBe(0.9);
    expect(mockCreatePica).toHaveBeenCalledOnce();
    expect(mockPicaResize).toHaveBeenCalledOnce();
    expect(mockPicaToBlob).toHaveBeenCalledWith(
      expect.objectContaining({ width: 8000, height: 6400 }),
      'image/jpeg',
      0.9
    );
  });

  // FE-015: Should convert to supported format if needed
  it('FE-015: converts to supported format', async () => {
    const file = createMockImageFile('image.heic', 4000, 3000, { type: 'image/heic' });
    const result = await resizeImageIfNeeded(file, { convertTo: 'image/jpeg' });

    expect(result.mediaType).toBe('image/jpeg');
  });

  // FE-016 (F8): Should re-compress an image that exceeds the per-type byte cap
  // even when its dimensions are within the 8000px limit.
  it('FE-016: shrinks an oversized image to fit the byte cap', async () => {
    // 4000x3000 (under 8000px) but 8MB (over the 5MB image cap).
    const file = createMockImageFile('big.png', 4000, 3000, {
      type: 'image/png',
      sizeBytes: 8 * 1024 * 1024,
    });
    const result = await resizeImageIfNeeded(file);

    // It must be re-encoded (resized=true) and end well under the 5MB cap
    // (the mocked pica/canvas blobs are tiny, so one pass suffices).
    expect(result.resized).toBe(true);
    expect(result.file.size).toBeLessThanOrEqual(5 * 1024 * 1024);
  });

  // FE-017 (F8): an explicit byteCap below the rendered blob size still terminates.
  it('FE-017: respects an explicit byteCap option', async () => {
    const file = createMockImageFile('big.png', 4000, 3000, {
      type: 'image/png',
      sizeBytes: 8 * 1024 * 1024,
    });
    const result = await resizeImageIfNeeded(file, { byteCap: 1 * 1024 * 1024 });
    expect(result.resized).toBe(true);
  });
});

// =============================================================================
// 3.3 Content Block Creation (4 tests)
// =============================================================================

describe('createContentBlockFromFile', () => {
  // FE-020: Should create ImageBlockParam from image file
  it('FE-020: creates ImageBlockParam from image', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 1024 * 1024);
    const block = await createContentBlockFromFile(file);

    expect(block.type).toBe('image');
    // Type narrowing: we know it should be an ImageBlockParam
    const imageBlock = block as { type: 'image'; source: { type: string; media_type: string; data: string } };
    expect(imageBlock.source.type).toBe('base64');
    expect(imageBlock.source.media_type).toBe('image/jpeg');
    expect(typeof imageBlock.source.data).toBe('string');
  });

  // FE-021: Should create DocumentBlockParam from PDF
  it('FE-021: creates DocumentBlockParam from PDF', async () => {
    const file = createMockFile('doc.pdf', 'application/pdf', 1024 * 1024);
    const block = await createContentBlockFromFile(file);

    expect(block.type).toBe('document');
    const docBlock = block as { type: 'document'; source: { type: string; media_type: string; data: string } };
    expect(docBlock.source.type).toBe('base64');
    expect(docBlock.source.media_type).toBe('application/pdf');
  });

  // FE-022: Should auto-resize oversized images
  it('FE-022: auto-resizes oversized images', async () => {
    const file = createMockImageFile('huge.png', 10000, 10000);
    const block = await createContentBlockFromFile(file, { autoResize: true });

    expect(block.type).toBe('image');
  });

  // FE-023: Should include cache_control if provided
  it('FE-023: includes cache_control', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 1024);
    const block = await createContentBlockFromFile(file, {
      cacheControl: { type: 'ephemeral' },
    });

    // The block should have a cache_control property
    const blockWithCache = block as unknown as Record<string, unknown>;
    expect(blockWithCache.cache_control).toEqual({ type: 'ephemeral' });
  });

  // FE-024 (F6): reuses pre-encoded base64 instead of re-encoding (image).
  it('FE-024: reuses pre-encoded base64 for images (no double-encode)', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 1024 * 1024);
    const block = await createContentBlockFromFile(file, undefined, 'PRE_ENCODED_DATA');

    const imageBlock = block as { type: 'image'; source: { data: string } };
    expect(imageBlock.type).toBe('image');
    expect(imageBlock.source.data).toBe('PRE_ENCODED_DATA');
  });

  // FE-025 (F6): reuses pre-encoded base64 for PDFs.
  it('FE-025: reuses pre-encoded base64 for PDFs (no double-encode)', async () => {
    const file = createMockFile('doc.pdf', 'application/pdf', 1024 * 1024);
    const block = await createContentBlockFromFile(file, undefined, 'PRE_ENCODED_PDF');

    const docBlock = block as { type: 'document'; source: { data: string } };
    expect(docBlock.type).toBe('document');
    expect(docBlock.source.data).toBe('PRE_ENCODED_PDF');
  });

  // FE-026 (F6): when autoResize rewrites bytes, the pre-encoded value is NOT reused.
  it('FE-026: ignores pre-encoded base64 when autoResize changes the bytes', async () => {
    // 10000px image forces a dimension resize → bytes change → must re-encode.
    const file = createMockImageFile('huge.png', 10000, 10000, { type: 'image/png' });
    const block = await createContentBlockFromFile(file, { autoResize: true }, 'STALE_PRE_ENCODED');

    const imageBlock = block as { type: 'image'; source: { data: string } };
    expect(imageBlock.source.data).not.toBe('STALE_PRE_ENCODED');
  });
});

// =============================================================================
// BF-6: Memory Warning for Large Base64 Payloads
// =============================================================================

describe('Large file warning (BF-6)', () => {
  it('BF6-001: warns for files over 20MB', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const file = createMockFile('huge.pdf', 'application/pdf', 25 * 1024 * 1024);
    await encodeFileToBase64(file);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[file-encoding] Large file encoded')
    );
    warnSpy.mockRestore();
  });
});
