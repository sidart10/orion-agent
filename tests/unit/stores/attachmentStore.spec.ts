/**
 * Attachment Store Unit Tests — Phase 4: Basic CRUD + Encoding Queue
 *
 * Epic: File Upload
 * Test ID Convention: AS-{SEQ}
 *
 * Tests basic attachment lifecycle: add, remove, clear, encoding queue,
 * and content block extraction. All methods use a default conversationId
 * since the conversation-scoped API is built from the start.
 */

import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Module mocks — must be before imports
// ---------------------------------------------------------------------------

const { mockValidateFile, mockEncodeFileToBase64, mockCreateContentBlock, mockResizeImageIfNeeded } =
  vi.hoisted(() => ({
    mockValidateFile: vi.fn(),
    mockEncodeFileToBase64: vi.fn(),
    mockCreateContentBlock: vi.fn(),
    mockResizeImageIfNeeded: vi.fn(),
  }));

vi.mock('@/lib/file-validation', async (importOriginal) => {
  // Keep the real toRejectionReason mapping + IMAGE_BYTE_CAP; only stub validateFile.
  const actual = await importOriginal<typeof import('@/lib/file-validation')>();
  return {
    ...actual,
    validateFile: mockValidateFile,
  };
});

vi.mock('@/lib/file-encoding', () => ({
  encodeFileToBase64: mockEncodeFileToBase64,
  createContentBlockFromFile: mockCreateContentBlock,
  resizeImageIfNeeded: mockResizeImageIfNeeded,
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { useAttachmentStore } from '@/stores/attachmentStore';
import type { ContentBlockParam } from '@/lib/sdk/content-blocks';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_CONV = 'conv_test';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockFile(name: string, type: string, sizeBytes: number): File {
  const smallBuffer = new Uint8Array(Math.min(sizeBytes, 1024));
  for (let i = 0; i < smallBuffer.length; i++) {
    smallBuffer[i] = i % 256;
  }
  const file = new File([smallBuffer], name, { type });
  if (sizeBytes > 1024) {
    Object.defineProperty(file, 'size', { value: sizeBytes, writable: false });
  }
  return file;
}

// ---------------------------------------------------------------------------
// Global stubs
// ---------------------------------------------------------------------------

beforeAll(() => {
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:mock-thumbnail-url'),
    revokeObjectURL: vi.fn(),
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// Reset store + mocks before each test
// ---------------------------------------------------------------------------

beforeEach(() => {
  useAttachmentStore.setState({
    attachmentsByConversation: {},
    isProcessing: false,
    error: null,
    encodingQueue: [],
    activeEncodings: 0,
    encodingProgress: 0,
  });

  vi.clearAllMocks();

  // Default: validation passes (image)
  mockValidateFile.mockResolvedValue({
    valid: true,
    fileType: 'image',
  });

  // Default: encoding succeeds
  mockEncodeFileToBase64.mockResolvedValue('base64-encoded-data');

  // Default: content block creation succeeds (image)
  mockCreateContentBlock.mockResolvedValue({
    type: 'image',
    source: { type: 'base64', media_type: 'image/jpeg', data: 'base64-encoded-data' },
  } satisfies ContentBlockParam);

  // Default: resize succeeds and brings the file well under the 5MB image cap.
  // Tests for the "cannot compress" path override this per-test.
  mockResizeImageIfNeeded.mockImplementation(async (file: File) => {
    const fitted = new File([new Uint8Array(8)], file.name, { type: file.type });
    Object.defineProperty(fitted, 'size', { value: 2 * 1024 * 1024, writable: false });
    return { resized: true, file: fitted, dimensions: { width: 100, height: 100 }, quality: 0.7 };
  });
});

// =============================================================================
// 4.1 Initial State
// =============================================================================

describe('AttachmentStore Initial State', () => {
  it('AS-001: initializes with empty attachments', () => {
    const state = useAttachmentStore.getState();
    const attachments = state.getAttachments(DEFAULT_CONV);
    expect(attachments).toEqual([]);
  });

  it('AS-002: initializes with no errors', () => {
    const state = useAttachmentStore.getState();
    expect(state.error).toBeNull();
  });

  it('AS-003: initializes not processing', () => {
    const state = useAttachmentStore.getState();
    expect(state.isProcessing).toBe(false);
  });
});

// =============================================================================
// 4.2 Add Attachment
// =============================================================================

describe('AttachmentStore.addAttachment', () => {
  it('AS-010: adds valid image attachment', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(1);
    expect(attachments[0].type).toBe('image');
    expect(attachments[0].status).toBe('ready');
  });

  it('AS-011: adds valid PDF attachment', async () => {
    mockValidateFile.mockResolvedValueOnce({
      valid: true,
      fileType: 'document',
    });
    mockCreateContentBlock.mockResolvedValueOnce({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: 'pdf-base64' },
    } satisfies ContentBlockParam);

    const file = createMockFile('doc.pdf', 'application/pdf', 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(1);
    expect(attachments[0].type).toBe('document');
    expect(attachments[0].status).toBe('ready');
  });

  it('AS-012: validation failure leaves a rejected chip (not deleted)', async () => {
    mockValidateFile.mockResolvedValueOnce({
      valid: false,
      error: 'UNSUPPORTED_FILE_TYPE',
    });

    const file = createMockFile('video.mp4', 'video/mp4', 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    // F2: the chip is NOT removed — it stays as a 'rejected' attachment.
    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(1);
    expect(attachments[0].status).toBe('rejected');
    expect(attachments[0].rejectionReason).toBe('unsupported');
    expect(attachments[0].error).toBeTruthy();
    expect(attachments[0].contentBlock).toBeUndefined();
    expect(useAttachmentStore.getState().error).not.toBeNull();
  });

  it('AS-012b: oversized IMAGE auto-compresses to ready (Decision #4) — NOT rejected', async () => {
    // validateImageFile stays honest: it still reports IMAGE_TOO_LARGE. The
    // store intercepts that code for images and routes to the resize path.
    mockValidateFile.mockResolvedValueOnce({
      valid: false,
      error: 'IMAGE_TOO_LARGE',
      fileType: 'image',
      details: 'Image exceeds 5MB limit (6.0MB)',
    });
    // Default resize mock returns a 2MB fitted file (under the 5MB cap).

    const file = createMockFile('huge.jpg', 'image/jpeg', 6 * 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(1);
    // Compressed to fit → ready (sendable), with the visible compressed flag set.
    expect(attachments[0].status).toBe('ready');
    expect(attachments[0].compressed).toBe(true);
    expect(attachments[0].rejectionReason).toBeUndefined();
    expect(attachments[0].contentBlock).toBeDefined();
    // Original size preserved + compressed size recorded for the note.
    expect(attachments[0].originalSize).toBe(6 * 1024 * 1024);
    expect(attachments[0].compressedSize).toBe(2 * 1024 * 1024);
  });

  it('AS-012b2: oversized IMAGE encodes the RESIZED bytes exactly once (single-encode)', async () => {
    mockValidateFile.mockResolvedValueOnce({
      valid: false,
      error: 'IMAGE_TOO_LARGE',
      fileType: 'image',
    });

    const fitted = new File([new Uint8Array(8)], 'huge.jpg', { type: 'image/jpeg' });
    Object.defineProperty(fitted, 'size', { value: 2 * 1024 * 1024, writable: false });
    mockResizeImageIfNeeded.mockResolvedValueOnce({
      resized: true,
      file: fitted,
      dimensions: { width: 100, height: 100 },
      quality: 0.6,
    });
    mockEncodeFileToBase64.mockResolvedValue('resized-base64');

    const file = createMockFile('huge.jpg', 'image/jpeg', 6 * 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    // The resized file is the bytes that get sent — its base64 is what flows
    // into createContentBlockFromFile (NOT the wasted original eager encode).
    expect(mockResizeImageIfNeeded).toHaveBeenCalledTimes(1);
    const cbArgs = mockCreateContentBlock.mock.calls[0];
    expect(cbArgs[0]).toBe(fitted); // resized file, not original
    expect(cbArgs[2]).toBe('resized-base64'); // pre-encoded resized bytes (no re-encode)
  });

  it('AS-012b3: oversized IMAGE that cannot compress below the cap is rejected too_large', async () => {
    mockValidateFile.mockResolvedValueOnce({
      valid: false,
      error: 'IMAGE_TOO_LARGE',
      fileType: 'image',
    });
    // Resize cannot bring it under the 5MB cap — still 6MB after max compression.
    const stillBig = new File([new Uint8Array(8)], 'huge.jpg', { type: 'image/jpeg' });
    Object.defineProperty(stillBig, 'size', { value: 6 * 1024 * 1024, writable: false });
    mockResizeImageIfNeeded.mockResolvedValueOnce({
      resized: true,
      file: stillBig,
      dimensions: { width: 100, height: 100 },
      quality: 0.4,
    });

    const file = createMockFile('huge.jpg', 'image/jpeg', 6 * 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(1);
    // Fail-loud: never send an oversized image.
    expect(attachments[0].status).toBe('rejected');
    expect(attachments[0].rejectionReason).toBe('too_large');
    expect(attachments[0].error).toBeTruthy();
    expect(attachments[0].contentBlock).toBeUndefined();
    expect(attachments[0].compressed).toBeUndefined();
  });

  it('AS-012b4: oversized PDF is still rejected too_large (no PDF resize)', async () => {
    mockValidateFile.mockResolvedValueOnce({
      valid: false,
      error: 'PDF_TOO_LARGE',
      fileType: 'document',
      details: 'PDF exceeds 32MB limit (40MB)',
    });

    const file = createMockFile('huge.pdf', 'application/pdf', 40 * 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(1);
    expect(attachments[0].status).toBe('rejected');
    expect(attachments[0].rejectionReason).toBe('too_large');
    // Resize must never run for a PDF.
    expect(mockResizeImageIfNeeded).not.toHaveBeenCalled();
  });

  it('AS-012c: rejected attachment is excluded from content blocks', async () => {
    mockValidateFile.mockResolvedValueOnce({
      valid: false,
      error: 'UNSUPPORTED_FILE_TYPE',
    });

    const file = createMockFile('video.mp4', 'video/mp4', 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const blocks = useAttachmentStore.getState().getContentBlocks(DEFAULT_CONV);
    expect(blocks).toHaveLength(0);
  });

  it('AS-013: generates unique IDs', async () => {
    const file1 = createMockFile('a.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('b.jpg', 'image/jpeg', 1024);

    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file1);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file2);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(2);
    expect(attachments[0].id).not.toBe(attachments[1].id);
  });

  it('AS-014: stores original filename', async () => {
    const file = createMockFile('my-photo.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments[0].filename).toBe('my-photo.jpg');
  });

  it('AS-015: stores file size', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 2 * 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments[0].size).toBe(2 * 1024 * 1024);
  });

  it('AS-016: sets isProcessing during encoding', async () => {
    // Make encoding take some time
    let resolveEncode!: (value: string) => void;
    mockEncodeFileToBase64.mockImplementationOnce(
      () => new Promise<string>((r) => { resolveEncode = r; }),
    );

    const file = createMockFile('large.jpg', 'image/jpeg', 5 * 1024 * 1024);
    const promise = useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    // While encoding, isProcessing should be true
    expect(useAttachmentStore.getState().isProcessing).toBe(true);

    resolveEncode('base64-data');
    await promise;

    // After encoding, isProcessing should be false
    expect(useAttachmentStore.getState().isProcessing).toBe(false);
  });

  it('AS-017: creates thumbnail for images', async () => {
    const file = createMockFile('photo.jpg', 'image/jpeg', 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments[0].thumbnailUrl).toBeTruthy();
    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it('AS-018: no thumbnail for PDFs', async () => {
    mockValidateFile.mockResolvedValueOnce({
      valid: true,
      fileType: 'document',
    });
    mockCreateContentBlock.mockResolvedValueOnce({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: 'pdf-base64' },
    } satisfies ContentBlockParam);

    const file = createMockFile('doc.pdf', 'application/pdf', 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments[0].thumbnailUrl).toBeUndefined();
  });
});

// =============================================================================
// 4.3 Remove Attachment
// =============================================================================

describe('AttachmentStore.removeAttachment', () => {
  it('AS-020: removes by ID', async () => {
    const file = createMockFile('test.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(1);

    useAttachmentStore.getState().removeAttachment(DEFAULT_CONV, attachments[0].id);
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(0);
  });

  it('AS-021: revokes thumbnail URL on remove', async () => {
    const file = createMockFile('photo.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    const { id, thumbnailUrl } = attachments[0];
    expect(thumbnailUrl).toBeTruthy();

    useAttachmentStore.getState().removeAttachment(DEFAULT_CONV, id);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(thumbnailUrl);
  });

  it('AS-022: remove is idempotent', () => {
    // Should not throw when removing non-existent ID
    useAttachmentStore.getState().removeAttachment(DEFAULT_CONV, 'non-existent-id');
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(0);
  });
});

// =============================================================================
// 4.4 Clear Attachments
// =============================================================================

describe('AttachmentStore.clearAttachments', () => {
  it('AS-030: clears all attachments', async () => {
    const file1 = createMockFile('a.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('b.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file1);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file2);

    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(2);

    useAttachmentStore.getState().clearAttachments(DEFAULT_CONV);
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(0);
  });

  it('AS-031: clears errors', () => {
    useAttachmentStore.getState().setError('Test error');
    expect(useAttachmentStore.getState().error).toBe('Test error');

    useAttachmentStore.getState().clearAttachments(DEFAULT_CONV);
    expect(useAttachmentStore.getState().error).toBeNull();
  });
});

// =============================================================================
// 4.5 Concurrent Encoding
// =============================================================================

describe('AttachmentStore Concurrent Encoding', () => {
  it('AS-035: queues concurrent additions', async () => {
    // Make first encoding slow (deferred promise)
    let resolveFirst!: (value: string) => void;
    mockEncodeFileToBase64
      .mockImplementationOnce(() => new Promise<string>((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce('second-base64');

    const file1 = createMockFile('first.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('second.jpg', 'image/jpeg', 1024);

    // Start first encoding
    const promise1 = useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file1);

    // Add second while first is encoding — it should be queued
    const promise2 = useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file2);

    // At least one should be in the encoding queue
    expect(useAttachmentStore.getState().encodingQueue.length).toBeGreaterThanOrEqual(1);

    // Complete first encoding
    resolveFirst('first-base64');
    await promise1;
    await promise2;

    // Both should now be in the attachment list
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(2);
  });

  it('AS-036: shows combined progress', async () => {
    const file1 = createMockFile('a.jpg', 'image/jpeg', 2 * 1024 * 1024);
    const file2 = createMockFile('b.jpg', 'image/jpeg', 2 * 1024 * 1024);

    await Promise.all([
      useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file1),
      useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file2),
    ]);

    // After all encoding completes, progress should be 1 (100%)
    expect(useAttachmentStore.getState().encodingProgress).toBe(1);
  });

  it('AS-037: limits concurrent encodings', async () => {
    const MAX_CONCURRENT = 3;

    // Make encoding slow so we can observe the queue
    mockEncodeFileToBase64.mockImplementation(
      () => new Promise<string>((r) => setTimeout(() => r('base64'), 100)),
    );

    const files = Array.from({ length: 5 }, (_, i) =>
      createMockFile(`file${i}.jpg`, 'image/jpeg', 1024),
    );

    // Add all files at once
    const promises = files.map((f) =>
      useAttachmentStore.getState().addAttachment(DEFAULT_CONV, f),
    );

    // Should not exceed MAX_CONCURRENT active encodings
    expect(useAttachmentStore.getState().activeEncodings).toBeLessThanOrEqual(MAX_CONCURRENT);

    await Promise.all(promises);
  });

  it('AS-038: continues queue on failure', async () => {
    // First encoding fails, second succeeds
    mockEncodeFileToBase64
      .mockRejectedValueOnce(new Error('Encoding failed'))
      .mockResolvedValueOnce('success-base64');

    const file1 = createMockFile('bad.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('good.jpg', 'image/jpeg', 1024);

    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file1);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file2);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments).toHaveLength(2);
    expect(attachments[0].status).toBe('error');
    expect(attachments[1].status).toBe('ready');
  });
});

// =============================================================================
// 4.6 Get Content Blocks
// =============================================================================

describe('AttachmentStore.getContentBlocks', () => {
  it('AS-040: returns content blocks', async () => {
    // First file: image
    mockCreateContentBlock
      .mockResolvedValueOnce({
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: 'img-base64' },
      } satisfies ContentBlockParam)
      .mockResolvedValueOnce({
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: 'pdf-base64' },
      } satisfies ContentBlockParam);

    // Second file: PDF
    mockValidateFile
      .mockResolvedValueOnce({ valid: true, fileType: 'image' })
      .mockResolvedValueOnce({ valid: true, fileType: 'document' });

    const file1 = createMockFile('a.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('b.pdf', 'application/pdf', 1024);

    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file1);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file2);

    const blocks = useAttachmentStore.getState().getContentBlocks(DEFAULT_CONV);
    expect(blocks).toHaveLength(2);
    expect(blocks[0].type).toBe('image');
    expect(blocks[1].type).toBe('document');
  });

  it('AS-041: returns empty when no attachments', () => {
    const blocks = useAttachmentStore.getState().getContentBlocks(DEFAULT_CONV);
    expect(blocks).toEqual([]);
  });
});

// =============================================================================
// BF-2: Limit Violations Should Reject
// =============================================================================

describe('AttachmentStore limit violations (BF-2)', () => {
  it('BF2-001: rejects when max attachment count exceeded', async () => {
    // Pre-fill with 10 attachments (MAX_ATTACHMENT_COUNT)
    const filled: Record<string, unknown[]> = {};
    filled[DEFAULT_CONV] = Array.from({ length: 10 }, (_, i) => ({
      id: `att_${i}`,
      type: 'image',
      filename: `file${i}.jpg`,
      mimeType: 'image/jpeg',
      size: 1024,
      status: 'ready',
      contentBlock: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'x' } },
    }));
    useAttachmentStore.setState({ attachmentsByConversation: filled as any });

    const file = createMockFile('extra.jpg', 'image/jpeg', 1024);
    await expect(
      useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file)
    ).rejects.toThrow('Maximum 10 attachments');
  });

  it('BF2-002: rejects when total size would exceed limit', async () => {
    // Pre-fill with attachment near size limit (49MB)
    const filled: Record<string, unknown[]> = {};
    filled[DEFAULT_CONV] = [{
      id: 'att_big',
      type: 'image',
      filename: 'big.jpg',
      mimeType: 'image/jpeg',
      size: 49 * 1024 * 1024,
      status: 'ready',
      contentBlock: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'x' } },
    }];
    useAttachmentStore.setState({ attachmentsByConversation: filled as any });

    const file = createMockFile('overflow.jpg', 'image/jpeg', 2 * 1024 * 1024);
    await expect(
      useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file)
    ).rejects.toThrow('Total attachment size cannot exceed');
  });

  it('BF2-003: sets error state AND rejects promise', async () => {
    const filled: Record<string, unknown[]> = {};
    filled[DEFAULT_CONV] = Array.from({ length: 10 }, (_, i) => ({
      id: `att_${i}`,
      type: 'image',
      filename: `file${i}.jpg`,
      mimeType: 'image/jpeg',
      size: 1024,
      status: 'ready',
      contentBlock: { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'x' } },
    }));
    useAttachmentStore.setState({ attachmentsByConversation: filled as any });

    const file = createMockFile('extra.jpg', 'image/jpeg', 1024);
    try {
      await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);
    } catch {
      // expected
    }

    // Error should be set in store state too
    expect(useAttachmentStore.getState().error).toContain('Maximum 10 attachments');
  });
});

// =============================================================================
// F6: No double-encode
// =============================================================================

describe('AttachmentStore no double-encode (F6)', () => {
  it('F6-001: encodes each file exactly once and reuses the result', async () => {
    const file = createMockFile('photo.jpg', 'image/jpeg', 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    // encodeFileToBase64 must be called exactly once for the single file.
    expect(mockEncodeFileToBase64).toHaveBeenCalledTimes(1);

    // createContentBlockFromFile must receive the already-encoded base64
    // as its third argument so it does NOT re-encode.
    expect(mockCreateContentBlock).toHaveBeenCalledTimes(1);
    const args = mockCreateContentBlock.mock.calls[0];
    expect(args[2]).toBe('base64-encoded-data');
  });

  it('F6-002: passes the abort signal into encodeFileToBase64', async () => {
    const file = createMockFile('photo.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const args = mockEncodeFileToBase64.mock.calls[0];
    expect(args[1]).toBeDefined();
    expect(args[1].signal).toBeInstanceOf(AbortSignal);
  });
});

// =============================================================================
// F7: Retry after post-encode failure (originalFile retained)
// =============================================================================

describe('AttachmentStore retry after encode (F7)', () => {
  it('F7-001: retains originalFile after a successful encode', async () => {
    const file = createMockFile('photo.jpg', 'image/jpeg', 1024 * 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    const attachments = useAttachmentStore.getState().getAttachments(DEFAULT_CONV);
    expect(attachments[0].status).toBe('ready');
    // F7: originalFile must NOT be wiped on success — needed for later retry.
    expect(attachments[0].originalFile).toBe(file);
  });

  it('F7-002: removeAttachment clears the retained originalFile', async () => {
    const file = createMockFile('photo.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);
    const att = useAttachmentStore.getState().getAttachments(DEFAULT_CONV)[0];

    useAttachmentStore.getState().removeAttachment(DEFAULT_CONV, att.id);
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(0);
  });

  it('F7-003: retryAttachment works after an encode failure', async () => {
    // First encode fails (recoverable error), retry succeeds.
    mockEncodeFileToBase64
      .mockRejectedValueOnce(new Error('Encoding failed'))
      .mockResolvedValueOnce('retry-base64');

    const file = createMockFile('bad.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    let att = useAttachmentStore.getState().getAttachments(DEFAULT_CONV)[0];
    expect(att.status).toBe('error');
    expect(att.originalFile).toBe(file);

    await useAttachmentStore.getState().retryAttachment(DEFAULT_CONV, att.id);

    att = useAttachmentStore.getState().getAttachments(DEFAULT_CONV)[0];
    expect(att.status).toBe('ready');
  });
});

// =============================================================================
// F5: Abort lifecycle on clear / switch / reset
// =============================================================================

describe('AttachmentStore abort lifecycle (F5)', () => {
  it('F5-001: clearAttachments aborts an in-flight encode (no repopulation)', async () => {
    // Hold the encode open so the task is in-flight when we clear.
    let resolveEncode!: (value: string) => void;
    let capturedSignal: AbortSignal | undefined;
    mockEncodeFileToBase64.mockImplementationOnce(
      (_file: File, opts?: { signal?: AbortSignal }) => {
        capturedSignal = opts?.signal;
        return new Promise<string>((r) => { resolveEncode = r; });
      },
    );

    const file = createMockFile('photo.jpg', 'image/jpeg', 1024);
    const promise = useAttachmentStore.getState().addAttachment(DEFAULT_CONV, file);

    // In-flight: one encoding attachment present.
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(1);

    // Clear mid-encode — must abort the controller.
    useAttachmentStore.getState().clearAttachments(DEFAULT_CONV);
    expect(capturedSignal?.aborted).toBe(true);
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(0);

    // Late resolve must NOT repopulate the cleared conversation key.
    resolveEncode('late-base64');
    await promise;
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(0);
  });

  it('F5-002: clearAttachments drains a queued (not-yet-started) encode', async () => {
    // Fill the 3 concurrency slots with held encodes so the 4th stays queued.
    const holds: Array<(v: string) => void> = [];
    mockEncodeFileToBase64.mockImplementation(
      () => new Promise<string>((r) => { holds.push(r); }),
    );

    const files = Array.from({ length: 4 }, (_, i) =>
      createMockFile(`f${i}.jpg`, 'image/jpeg', 1024),
    );
    const promises = files.map((f) =>
      useAttachmentStore.getState().addAttachment(DEFAULT_CONV, f),
    );

    // 4 attachments present, but only 3 active encodes.
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(4);
    expect(useAttachmentStore.getState().activeEncodings).toBeLessThanOrEqual(3);

    useAttachmentStore.getState().clearAttachments(DEFAULT_CONV);
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(0);

    // Release the active encodes; queued one was already drained.
    holds.forEach((r) => r('base64'));
    await Promise.all(promises);
    expect(useAttachmentStore.getState().getAttachments(DEFAULT_CONV)).toHaveLength(0);
  });

  it('F5-003: reset aborts in-flight encodes across all conversations', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveEncode!: (value: string) => void;
    mockEncodeFileToBase64.mockImplementationOnce(
      (_file: File, opts?: { signal?: AbortSignal }) => {
        capturedSignal = opts?.signal;
        return new Promise<string>((r) => { resolveEncode = r; });
      },
    );

    const file = createMockFile('photo.jpg', 'image/jpeg', 1024);
    const promise = useAttachmentStore.getState().addAttachment('conv_a', file);

    useAttachmentStore.getState().reset();
    expect(capturedSignal?.aborted).toBe(true);
    expect(useAttachmentStore.getState().getAttachments('conv_a')).toHaveLength(0);

    resolveEncode('late-base64');
    await promise;
    expect(useAttachmentStore.getState().attachmentsByConversation).toEqual({});
  });

  it('F5-004: onConversationSwitch aborts the from-conversation in-flight encode', async () => {
    let capturedSignal: AbortSignal | undefined;
    let resolveEncode!: (value: string) => void;
    mockEncodeFileToBase64.mockImplementationOnce(
      (_file: File, opts?: { signal?: AbortSignal }) => {
        capturedSignal = opts?.signal;
        return new Promise<string>((r) => { resolveEncode = r; });
      },
    );

    const file = createMockFile('photo.jpg', 'image/jpeg', 1024);
    const promise = useAttachmentStore.getState().addAttachment('conv_from', file);

    useAttachmentStore.getState().onConversationSwitch('conv_from', 'conv_to');
    expect(capturedSignal?.aborted).toBe(true);

    // Late resolve must not create a thumbnail / mark ready after switch.
    resolveEncode('late-base64');
    await promise;
    const after = useAttachmentStore.getState().getAttachments('conv_from');
    // The attachment row remains (switch does not delete) but never became ready.
    expect(after.every((a) => a.status !== 'ready')).toBe(true);
  });
});
