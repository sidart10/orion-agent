/**
 * Attachment Store Memory Management Tests — Phase 4.5
 *
 * Epic: File Upload
 * Test ID Convention: ASM-{SEQ}
 *
 * Tests conversation isolation, blob URL cleanup, size/count limits,
 * and unmount cleanup functions. These ensure the attachment store
 * does not leak memory across conversations or component lifecycles.
 */

import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Module mocks — must be before imports
// ---------------------------------------------------------------------------

const { mockValidateFile, mockEncodeFileToBase64, mockCreateContentBlock } = vi.hoisted(() => ({
  mockValidateFile: vi.fn(),
  mockEncodeFileToBase64: vi.fn(),
  mockCreateContentBlock: vi.fn(),
}));

vi.mock('@/lib/file-validation', () => ({
  validateFile: mockValidateFile,
}));

vi.mock('@/lib/file-encoding', () => ({
  encodeFileToBase64: mockEncodeFileToBase64,
  createContentBlockFromFile: mockCreateContentBlock,
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { useAttachmentStore } from '@/stores/attachmentStore';
import type { ContentBlockParam } from '@/lib/sdk/content-blocks';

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

function createSmallImageFile(index: number): File {
  return createMockFile(`img-${index}.jpg`, 'image/jpeg', 1024);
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

  // Default: content block creation succeeds (image with thumbnail)
  mockCreateContentBlock.mockResolvedValue({
    type: 'image',
    source: { type: 'base64', media_type: 'image/jpeg', data: 'base64-encoded-data' },
  } satisfies ContentBlockParam);
});

// =============================================================================
// 4.5.1 Conversation Isolation
// =============================================================================

describe('AttachmentStore Conversation Isolation', () => {
  it('ASM-001: scopes attachments to conversation', async () => {
    const file1 = createMockFile('conv1-img.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('conv2-img.jpg', 'image/jpeg', 1024);

    await useAttachmentStore.getState().addAttachment('conv_1', file1);
    await useAttachmentStore.getState().addAttachment('conv_2', file2);

    expect(useAttachmentStore.getState().getAttachments('conv_1')).toHaveLength(1);
    expect(useAttachmentStore.getState().getAttachments('conv_2')).toHaveLength(1);

    // Verify they are indeed separate (different filenames)
    expect(useAttachmentStore.getState().getAttachments('conv_1')[0].filename).toBe('conv1-img.jpg');
    expect(useAttachmentStore.getState().getAttachments('conv_2')[0].filename).toBe('conv2-img.jpg');
  });

  it('ASM-002: clears only active conversation', async () => {
    const file1 = createMockFile('a.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('b.jpg', 'image/jpeg', 1024);

    await useAttachmentStore.getState().addAttachment('conv_1', file1);
    await useAttachmentStore.getState().addAttachment('conv_2', file2);

    useAttachmentStore.getState().clearAttachments('conv_1');

    expect(useAttachmentStore.getState().getAttachments('conv_1')).toHaveLength(0);
    expect(useAttachmentStore.getState().getAttachments('conv_2')).toHaveLength(1);
  });

  it('ASM-003: handles unknown conversation', () => {
    const attachments = useAttachmentStore.getState().getAttachments('unknown_conv');
    expect(attachments).toEqual([]);
  });
});

// =============================================================================
// 4.5.2 Blob URL Cleanup
// =============================================================================

describe('AttachmentStore Blob URL Cleanup', () => {
  it('ASM-010: revokes URLs on conversation switch', async () => {
    const file = createMockFile('photo.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment('conv_1', file);

    const attachments = useAttachmentStore.getState().getAttachments('conv_1');
    const thumbnailUrl = attachments[0].thumbnailUrl;
    expect(thumbnailUrl).toBeTruthy();

    vi.mocked(URL.revokeObjectURL).mockClear();
    useAttachmentStore.getState().onConversationSwitch('conv_1', 'conv_2');

    expect(URL.revokeObjectURL).toHaveBeenCalledWith(thumbnailUrl);
  });

  it('ASM-011: revokes all URLs on clearAll', async () => {
    const file1 = createMockFile('a.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('b.jpg', 'image/jpeg', 1024);

    await useAttachmentStore.getState().addAttachment('conv_1', file1);
    await useAttachmentStore.getState().addAttachment('conv_1', file2);

    vi.mocked(URL.revokeObjectURL).mockClear();
    useAttachmentStore.getState().clearAll();

    // Both thumbnails should have been revoked
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('ASM-012: revokes URL on individual remove', async () => {
    const file = createMockFile('photo.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment('conv_1', file);

    const attachments = useAttachmentStore.getState().getAttachments('conv_1');
    const { id, thumbnailUrl } = attachments[0];
    expect(thumbnailUrl).toBeTruthy();

    vi.mocked(URL.revokeObjectURL).mockClear();
    useAttachmentStore.getState().removeAttachment('conv_1', id);

    expect(URL.revokeObjectURL).toHaveBeenCalledWith(thumbnailUrl);
  });

  it('ASM-013: handles undefined thumbnailUrl (PDFs)', async () => {
    mockValidateFile.mockResolvedValueOnce({
      valid: true,
      fileType: 'document',
    });
    mockCreateContentBlock.mockResolvedValueOnce({
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: 'pdf-data' },
    } satisfies ContentBlockParam);

    const file = createMockFile('doc.pdf', 'application/pdf', 1024);
    await useAttachmentStore.getState().addAttachment('conv_1', file);

    const attachments = useAttachmentStore.getState().getAttachments('conv_1');
    const { id } = attachments[0];

    vi.mocked(URL.revokeObjectURL).mockClear();
    useAttachmentStore.getState().removeAttachment('conv_1', id);

    // revokeObjectURL should NOT be called for PDFs (no thumbnail)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  });
});

// =============================================================================
// 4.5.3 Total Size Limits
// =============================================================================

describe('AttachmentStore Size Limits', () => {
  const MAX_TOTAL_SIZE = 50 * 1024 * 1024; // 50MB

  it('ASM-020: enforces max total size (50MB)', async () => {
    const largeFile1 = createMockFile('a.jpg', 'image/jpeg', 30 * 1024 * 1024);
    const largeFile2 = createMockFile('b.jpg', 'image/jpeg', 30 * 1024 * 1024);

    await useAttachmentStore.getState().addAttachment('conv_1', largeFile1);
    // Second file should be rejected — exceeds 50MB total
    await expect(useAttachmentStore.getState().addAttachment('conv_1', largeFile2)).rejects.toThrow('50MB');

    expect(useAttachmentStore.getState().getAttachments('conv_1')).toHaveLength(1);
    expect(useAttachmentStore.getState().error).toContain('50MB');
  });

  it('ASM-021: tracks cumulative size', async () => {
    const file1 = createMockFile('a.jpg', 'image/jpeg', 1024 * 1024);
    const file2 = createMockFile('b.jpg', 'image/jpeg', 1024 * 1024);

    await useAttachmentStore.getState().addAttachment('conv_1', file1);
    await useAttachmentStore.getState().addAttachment('conv_1', file2);

    expect(useAttachmentStore.getState().getTotalSize('conv_1')).toBe(2 * 1024 * 1024);
  });

  it('ASM-022: recalculates on remove', async () => {
    const file1 = createMockFile('a.jpg', 'image/jpeg', 1024 * 1024);
    const file2 = createMockFile('b.jpg', 'image/jpeg', 1024 * 1024);

    await useAttachmentStore.getState().addAttachment('conv_1', file1);
    await useAttachmentStore.getState().addAttachment('conv_1', file2);

    const attachments = useAttachmentStore.getState().getAttachments('conv_1');
    useAttachmentStore.getState().removeAttachment('conv_1', attachments[0].id);

    expect(useAttachmentStore.getState().getTotalSize('conv_1')).toBe(1024 * 1024);
  });

  it('ASM-023: enforces max attachment count (10)', async () => {
    const MAX_COUNT = 10;

    for (let i = 0; i < MAX_COUNT; i++) {
      await useAttachmentStore.getState().addAttachment('conv_1', createSmallImageFile(i));
    }
    // 11th and 12th should be rejected — exceeds max count
    await expect(useAttachmentStore.getState().addAttachment('conv_1', createSmallImageFile(10))).rejects.toThrow('10');
    await expect(useAttachmentStore.getState().addAttachment('conv_1', createSmallImageFile(11))).rejects.toThrow('10');

    // Only first 10 should be accepted
    expect(useAttachmentStore.getState().getAttachments('conv_1')).toHaveLength(MAX_COUNT);
    expect(useAttachmentStore.getState().error).toContain('10');
  });
});

// =============================================================================
// 4.5.4 Unmount Cleanup
// =============================================================================

describe('AttachmentStore Cleanup on Unmount', () => {
  it('ASM-030: provides cleanup function', () => {
    const cleanup = useAttachmentStore.getState().createCleanup('conv_1');
    expect(typeof cleanup).toBe('function');
  });

  it('ASM-031: cleanup revokes URLs', async () => {
    const file1 = createMockFile('a.jpg', 'image/jpeg', 1024);
    const file2 = createMockFile('b.jpg', 'image/jpeg', 1024);

    await useAttachmentStore.getState().addAttachment('conv_1', file1);
    await useAttachmentStore.getState().addAttachment('conv_1', file2);

    vi.mocked(URL.revokeObjectURL).mockClear();
    const cleanup = useAttachmentStore.getState().createCleanup('conv_1');
    cleanup();

    // Both image thumbnails should be revoked
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it('ASM-032: cleanup is idempotent', async () => {
    const file = createMockFile('a.jpg', 'image/jpeg', 1024);
    await useAttachmentStore.getState().addAttachment('conv_1', file);

    const cleanup = useAttachmentStore.getState().createCleanup('conv_1');

    // Call cleanup twice — should not throw
    cleanup();
    cleanup();

    // Attachments should be cleared after first cleanup
    expect(useAttachmentStore.getState().getAttachments('conv_1')).toHaveLength(0);
  });
});
