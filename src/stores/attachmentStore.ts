/**
 * Attachment Store
 * Epic: File Upload — Phase 4 + 4.5
 *
 * Zustand store for managing file attachments pending upload to Claude.
 * Attachments are scoped by conversationId for multi-session support.
 *
 * Phase 4: Basic CRUD + encoding queue
 * Phase 4.5: Memory management, blob URL cleanup, size limits
 */

import { create } from 'zustand';
import {
  validateFile,
  toRejectionReason,
  IMAGE_BYTE_CAP,
  type RejectionReason,
} from '@/lib/file-validation';
import {
  encodeFileToBase64,
  createContentBlockFromFile,
  resizeImageIfNeeded,
} from '@/lib/file-encoding';
import type { ContentBlockParam } from '@/lib/sdk/content-blocks';

// =============================================================================
// Constants
// =============================================================================

const MAX_CONCURRENT_ENCODINGS = 3;
const MAX_TOTAL_SIZE_BYTES = 50 * 1024 * 1024; // 50MB
const MAX_ATTACHMENT_COUNT = 10;

// =============================================================================
// Types
// =============================================================================

export interface Attachment {
  id: string;
  type: 'image' | 'document';
  filename: string;
  mimeType: string;
  size: number;
  /**
   * Lifecycle status.
   * - 'encoding': in-flight validation/encode.
   * - 'ready': validated + encoded; contentBlock present; sendable.
   * - 'error': recoverable encode failure (RETRYABLE via retryAttachment).
   * - 'rejected': validation refusal (NOT retryable); carries rejectionReason
   *   plus a friendly human message in `error`.
   */
  status: 'encoding' | 'ready' | 'error' | 'rejected';
  contentBlock?: ContentBlockParam;
  thumbnailUrl?: string;
  /** Human-readable message (encode failure for 'error'; friendly reason for 'rejected'). */
  error?: string;
  /** Structured validation-rejection category (only set when status === 'rejected'). */
  rejectionReason?: RejectionReason;
  /** Original File reference — kept for retry after encoding failure */
  originalFile?: File;
  /**
   * AI-WITH-YOU seam: true when an oversized image was auto-compressed to fit the
   * 5MB Claude per-image cap before sending. The chip surfaces a visible
   * "compressed to fit" note so the edit is never silent. Only ever set on a
   * 'ready' image attachment that actually shrank.
   */
  compressed?: boolean;
  /** Original byte size before compression (only when compressed === true). */
  originalSize?: number;
  /** Resulting byte size after compression (only when compressed === true). */
  compressedSize?: number;
}

interface EncodingTask {
  id: string;
  conversationId: string;
  file: File;
  resolve: () => void;
  /** Per-task abort controller — signalled when the conversation is cleared/switched. */
  controller: AbortController;
}

export interface AttachmentStore {
  // State -- scoped by conversationId
  attachmentsByConversation: Record<string, Attachment[]>;

  // Actions (all scoped by conversationId)
  addAttachment: (conversationId: string, file: File) => Promise<void>;
  removeAttachment: (conversationId: string, id: string) => void;
  getAttachments: (conversationId: string) => Attachment[];
  getContentBlocks: (conversationId: string) => ContentBlockParam[];
  clearAttachments: (conversationId: string) => void;

  // Inject a pre-built content block (e.g. from marquee crop) as a ready attachment
  injectContentBlock: (conversationId: string, block: ContentBlockParam, label?: string) => void;

  // Retry failed encoding
  retryAttachment: (conversationId: string, id: string) => Promise<void>;

  // Memory management
  getTotalSize: (conversationId: string) => number;
  onConversationSwitch: (fromId: string, toId: string) => void;
  clearAll: () => void;
  createCleanup: (conversationId: string) => () => void;

  // Global state
  isProcessing: boolean;
  error: string | null;
  setError: (error: string | null) => void;

  // Encoding queue
  encodingQueue: string[];
  activeEncodings: number;
  encodingProgress: number;

  /** Reset to initial state (Phase 9: sign-out data isolation) */
  reset: () => void;
}

// =============================================================================
// ID generator
// =============================================================================

let _idCounter = 0;
function generateId(): string {
  _idCounter += 1;
  return `att_${_idCounter}_${Date.now()}`;
}

// =============================================================================
// Helper: revoke all thumbnail URLs for a list of attachments
// =============================================================================

function revokeThumbnails(attachments: Attachment[]): void {
  for (const att of attachments) {
    if (att.thumbnailUrl) {
      URL.revokeObjectURL(att.thumbnailUrl);
    }
  }
}

// =============================================================================
// Store
// =============================================================================

export const useAttachmentStore = create<AttachmentStore>((set, get) => {
  // Internal task queue for concurrency limiting
  const pendingTasks: EncodingTask[] = [];

  // F5: Tasks that have been shifted out of pendingTasks and are actively
  // processing (validate/encode in flight), keyed by attachment id. Used to
  // abort the in-flight encode when a conversation is cleared/switched.
  const activeTasks: Map<string, EncodingTask> = new Map();

  // H-5 fix: Track in-flight additions per conversation to prevent race condition
  // where concurrent addAttachment() calls bypass limit checks
  const pendingAdditions: Record<string, number> = {};

  // -------------------------------------------------------------------------
  // F5: Abort + drain helper
  // -------------------------------------------------------------------------

  /**
   * Abort every in-flight/queued encode task whose conversation matches the
   * predicate, and splice queued entries out of pendingTasks[] so a late
   * resolving encode can never repopulate a cleared conversation key.
   */
  function abortTasksFor(matches: (conversationId: string) => boolean): void {
    // Abort actively-processing tasks.
    for (const task of activeTasks.values()) {
      if (matches(task.conversationId)) {
        task.controller.abort();
      }
    }
    // Remove queued (not-yet-started) tasks so drainQueue never starts them.
    for (let i = pendingTasks.length - 1; i >= 0; i--) {
      const task = pendingTasks[i];
      if (matches(task.conversationId)) {
        task.controller.abort();
        pendingTasks.splice(i, 1);
        // Resolve the queued promise so awaiters do not hang forever.
        task.resolve();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Queue management
  // -------------------------------------------------------------------------

  function drainQueue(): void {
    while (get().activeEncodings < MAX_CONCURRENT_ENCODINGS && pendingTasks.length > 0) {
      const task = pendingTasks.shift()!;

      // F5: track as actively processing so it can be aborted on clear/switch.
      activeTasks.set(task.id, task);

      // Increment active count (keep id in encodingQueue until task completes)
      set((s) => ({
        activeEncodings: s.activeEncodings + 1,
      }));

      // Fire and forget -- processTask handles its own resolution
      processTask(task);
    }
  }

  /** True if the attachment with `id` still exists in `conversationId`. */
  function attachmentStillPresent(conversationId: string, id: string): boolean {
    const convAttachments = get().attachmentsByConversation[conversationId] || [];
    return convAttachments.some((a) => a.id === id);
  }

  async function processTask(task: EncodingTask): Promise<void> {
    const { id, conversationId, file, controller } = task;

    try {
      // Start validation and encoding concurrently.
      // encodeFileToBase64 is called immediately (synchronously enters the function)
      // so that deferred promise patterns in tests work correctly.
      const validationPromise = validateFile(file);
      // F5: thread the abort signal so a clear/switch cancels the in-flight encode.
      const encodePromise = encodeFileToBase64(file, { signal: controller.signal }).then(
        (data) => ({ ok: true as const, data }),
        (error) => ({ ok: false as const, error }),
      );

      // Validate first. Encoding is still started synchronously above for the
      // deferred-promise tests, but validation refusals must deterministically
      // surface as rejected attachments instead of racing with encoder errors.
      const validation = await validationPromise;

      // Decision #4 (auto-compress): the attachment store is the single
      // orchestrator. validateImageFile stays honest — it still reports an
      // oversized image as IMAGE_TOO_LARGE. We intercept ONLY that code for
      // images here and route to the resize-then-encode path instead of
      // rejecting, so the policy ("compress to fit rather than refuse") lives
      // in the orchestrator, not the validator.
      const isOversizedImage =
        !validation.valid &&
        validation.error === 'IMAGE_TOO_LARGE' &&
        file.type.startsWith('image/');

      if (!validation.valid && !isOversizedImage) {
        // F2: do NOT delete the chip — mark it rejected (non-retryable) with a
        // structured reason + friendly message so the UI can surface why.
        const { reason, message } = toRejectionReason(validation);
        set((s) => {
          const convAttachments = s.attachmentsByConversation[conversationId] || [];
          return {
            attachmentsByConversation: {
              ...s.attachmentsByConversation,
              [conversationId]: convAttachments.map((att) =>
                att.id === id
                  ? {
                      ...att,
                      status: 'rejected' as const,
                      rejectionReason: reason,
                      error: message,
                      contentBlock: undefined,
                    }
                  : att,
              ),
            },
            error: message,
          };
        });
        return;
      }

      const encodedResult = await encodePromise;
      if (!encodedResult.ok) {
        throw encodedResult.error;
      }
      const encodedData = encodedResult.data;

      // Default (within-cap) path: reuse the eagerly-encoded base64 so the file
      // is encoded exactly once (F6). The oversized-image path overrides these.
      let contentBlock: ContentBlockParam;
      let didCompress = false;
      let compressedSize: number | undefined;

      if (isOversizedImage) {
        // Auto-compress to fit the 5MB Claude per-image cap. resizeImageIfNeeded
        // iteratively lowers quality then shrinks dimensions until the encoded
        // file fits the cap (or runs out of headroom).
        const resizeResult = await resizeImageIfNeeded(file);
        const fitted = resizeResult.file;

        // Fail-loud: if the image still cannot be brought under the cap, reject
        // 'too_large'. We never send an oversized image.
        if (fitted.size > IMAGE_BYTE_CAP) {
          const message = `This image is too large to send (max 5MB) and could not be compressed enough.`;
          set((s) => {
            const convAttachments = s.attachmentsByConversation[conversationId] || [];
            return {
              attachmentsByConversation: {
                ...s.attachmentsByConversation,
                [conversationId]: convAttachments.map((att) =>
                  att.id === id
                    ? {
                        ...att,
                        status: 'rejected' as const,
                        rejectionReason: 'too_large' as const,
                        error: message,
                        contentBlock: undefined,
                      }
                    : att,
                ),
              },
              error: message,
            };
          });
          return;
        }

        // Single-encode invariant: encode the RESIZED bytes exactly once (the
        // eager encode of the ORIGINAL oversized file above is discarded — its
        // base64 is of the wrong, too-large bytes and must never be sent).
        const resizedData = await encodeFileToBase64(fitted, { signal: controller.signal });
        contentBlock = await createContentBlockFromFile(fitted, undefined, resizedData);
        didCompress = true;
        compressedSize = fitted.size;
      } else {
        // F6: pass the already-encoded base64 so each file is encoded exactly once.
        contentBlock = await createContentBlockFromFile(file, undefined, encodedData);
      }

      // Update with validated type, thumbnail, and content block
      const fileType = validation.fileType || 'image';
      let thumbnailUrl: string | undefined;
      if (fileType === 'image') {
        // F5: guard against the attachment being removed/cleared during encode.
        // If it's gone (or the task was aborted), do not create a leaked blob URL.
        if (controller.signal.aborted || !attachmentStillPresent(conversationId, id)) {
          // No-op: nothing to attach a thumbnail to.
          return;
        }
        thumbnailUrl = URL.createObjectURL(file);
        // Re-check after the (synchronous) createObjectURL: if the attachment
        // vanished mid-flight, revoke immediately to avoid a blob leak.
        if (!attachmentStillPresent(conversationId, id)) {
          URL.revokeObjectURL(thumbnailUrl);
          return;
        }
      } else if (!attachmentStillPresent(conversationId, id)) {
        // Non-image gone during encode — nothing to update.
        return;
      }

      set((s) => {
        const convAttachments = s.attachmentsByConversation[conversationId] || [];
        return {
          attachmentsByConversation: {
            ...s.attachmentsByConversation,
            [conversationId]: convAttachments.map((att) =>
              att.id === id
                ? {
                    ...att,
                    type: fileType,
                    thumbnailUrl,
                    status: 'ready' as const,
                    contentBlock,
                    // AI-WITH-YOU seam: surface the compression on the chip. Only
                    // set when an oversized image was actually shrunk to fit.
                    ...(didCompress
                      ? {
                          compressed: true,
                          originalSize: att.size,
                          compressedSize,
                        }
                      : {}),
                  }
                : att,
            ),
          },
        };
      });
    } catch (err) {
      // F5: an aborted encode is an intentional cancellation — the attachment
      // was already removed by the clear/switch path. Do not resurrect it as an
      // error chip.
      if (controller.signal.aborted) {
        return;
      }
      // Mark attachment as error (recoverable — retryable via retryAttachment)
      const errorMsg = err instanceof Error ? err.message : 'Encoding failed';
      set((s) => {
        const convAttachments = s.attachmentsByConversation[conversationId] || [];
        return {
          attachmentsByConversation: {
            ...s.attachmentsByConversation,
            [conversationId]: convAttachments.map((att) =>
              att.id === id ? { ...att, status: 'error' as const, error: errorMsg } : att,
            ),
          },
          error: errorMsg,
        };
      });
    } finally {
      // F5: task is no longer actively processing.
      activeTasks.delete(id);

      // Update counters and remove from visible queue
      set((s) => {
        // Clamp at 0: a reset()/clearAll() may have already zeroed the counter
        // while this (aborted) task was still settling.
        const newActive = Math.max(0, s.activeEncodings - 1);
        const newQueue = s.encodingQueue.filter((qid) => qid !== id);
        const hasMore = pendingTasks.length > 0;
        const stillProcessing = newActive > 0 || hasMore || newQueue.length > 0;

        // Progress = fraction of completed attachments across all conversations
        const allAtts = Object.values(s.attachmentsByConversation).flat();
        const doneCount = allAtts.filter((a) => a.status !== 'encoding').length;
        const progress = allAtts.length > 0 ? doneCount / allAtts.length : 1;

        return {
          activeEncodings: newActive,
          encodingQueue: newQueue,
          isProcessing: stillProcessing,
          encodingProgress: stillProcessing ? progress : 1,
        };
      });

      task.resolve();
      drainQueue();
    }
  }

  // -------------------------------------------------------------------------
  // Store definition
  // -------------------------------------------------------------------------

  return {
    // State
    attachmentsByConversation: {},
    isProcessing: false,
    error: null,
    encodingQueue: [],
    activeEncodings: 0,
    encodingProgress: 0,

    // Actions
    addAttachment: (conversationId: string, file: File): Promise<void> => {
      // H-5 fix: Include pending (in-flight) additions in limit checks
      const pending = pendingAdditions[conversationId] || 0;
      const currentAttachments = get().attachmentsByConversation[conversationId] || [];
      if (currentAttachments.length + pending >= MAX_ATTACHMENT_COUNT) {
        const msg = `Maximum ${MAX_ATTACHMENT_COUNT} attachments per conversation`;
        set({ error: msg });
        return Promise.reject(new Error(msg));
      }

      const currentTotal = get().getTotalSize(conversationId);
      if (currentTotal + file.size > MAX_TOTAL_SIZE_BYTES) {
        const msg = `Total attachment size cannot exceed ${MAX_TOTAL_SIZE_BYTES / (1024 * 1024)}MB`;
        set({ error: msg });
        return Promise.reject(new Error(msg));
      }

      // H-5: Increment pending counter BEFORE any async work
      pendingAdditions[conversationId] = pending + 1;

      const id = generateId();

      // Create placeholder attachment synchronously
      const attachment: Attachment = {
        id,
        type: 'image', // placeholder -- updated after validation in processTask
        filename: file.name,
        mimeType: file.type,
        size: file.size,
        status: 'encoding',
        originalFile: file, // H-1 fix: preserve for retry
      };

      // Set state SYNCHRONOUSLY so isProcessing and encodingQueue
      // are visible immediately (before any microtask tick)
      set((s) => {
        const convAttachments = s.attachmentsByConversation[conversationId] || [];
        return {
          attachmentsByConversation: {
            ...s.attachmentsByConversation,
            [conversationId]: [...convAttachments, attachment],
          },
          isProcessing: true,
          encodingQueue: [...s.encodingQueue, id],
        };
      });

      // H-5: Decrement pending counter now that attachment is in state
      pendingAdditions[conversationId] = (pendingAdditions[conversationId] || 1) - 1;

      // Queue encoding task and return promise
      return new Promise<void>((resolve) => {
        // F5: per-task abort controller, signalled on clear/switch/reset.
        pendingTasks.push({ id, conversationId, file, resolve, controller: new AbortController() });
        drainQueue();
      });
    },

    removeAttachment: (conversationId: string, id: string) => {
      const convAttachments = get().attachmentsByConversation[conversationId] || [];
      const attachment = convAttachments.find((a) => a.id === id);

      if (attachment?.thumbnailUrl) {
        URL.revokeObjectURL(attachment.thumbnailUrl);
      }

      set((s) => {
        const current = s.attachmentsByConversation[conversationId] || [];
        return {
          attachmentsByConversation: {
            ...s.attachmentsByConversation,
            [conversationId]: current.filter((a) => a.id !== id),
          },
        };
      });
    },

    injectContentBlock: (conversationId: string, block: ContentBlockParam, label?: string) => {
      const id = generateId();
      const isImage = 'type' in block && block.type === 'image';
      const source = isImage && 'source' in block ? block.source : null;
      const mimeType = source && 'media_type' in source && source.media_type
        ? source.media_type
        : 'application/octet-stream';

      const attachment: Attachment = {
        id,
        type: isImage ? 'image' : 'document',
        filename: label ?? (isImage ? 'selection.png' : 'content'),
        mimeType,
        size: 0,
        status: 'ready',
        contentBlock: block,
      };

      set((s) => {
        const convAttachments = s.attachmentsByConversation[conversationId] || [];
        return {
          attachmentsByConversation: {
            ...s.attachmentsByConversation,
            [conversationId]: [...convAttachments, attachment],
          },
        };
      });
    },

    retryAttachment: (conversationId: string, id: string): Promise<void> => {
      const convAttachments = get().attachmentsByConversation[conversationId] || [];
      const attachment = convAttachments.find((a) => a.id === id);

      if (!attachment || attachment.status !== 'error') {
        return Promise.resolve();
      }

      // H-1 fix: Use stored original File for retry
      if (!attachment.originalFile) {
        return Promise.reject(new Error('Cannot retry — original file no longer available'));
      }

      const file = attachment.originalFile;

      // Reset to encoding state
      set((s) => {
        const current = s.attachmentsByConversation[conversationId] || [];
        return {
          attachmentsByConversation: {
            ...s.attachmentsByConversation,
            [conversationId]: current.map((a) =>
              a.id === id
                ? { ...a, status: 'encoding' as const, error: undefined, rejectionReason: undefined }
                : a,
            ),
          },
          isProcessing: true,
          error: null,
          encodingQueue: [...s.encodingQueue, id],
        };
      });

      return new Promise<void>((resolve) => {
        // F5: per-task abort controller (matches addAttachment).
        pendingTasks.push({ id, conversationId, file, resolve, controller: new AbortController() });
        drainQueue();
      });
    },

    getAttachments: (conversationId: string): Attachment[] => {
      return get().attachmentsByConversation[conversationId] || [];
    },

    getContentBlocks: (conversationId: string): ContentBlockParam[] => {
      const attachments = get().attachmentsByConversation[conversationId] || [];
      return attachments
        .filter((a) => a.status === 'ready' && a.contentBlock)
        .map((a) => a.contentBlock!);
    },

    clearAttachments: (conversationId: string) => {
      // F5: abort + drain any in-flight/queued encodes for this conversation so
      // a late-resolving encode cannot repopulate the cleared key.
      abortTasksFor((cid) => cid === conversationId);
      const attachments = get().attachmentsByConversation[conversationId] || [];
      revokeThumbnails(attachments);
      set((s) => ({
        attachmentsByConversation: {
          ...s.attachmentsByConversation,
          [conversationId]: [],
        },
        error: null,
      }));
    },

    getTotalSize: (conversationId: string): number => {
      const attachments = get().attachmentsByConversation[conversationId] || [];
      return attachments.reduce((sum, a) => sum + a.size, 0);
    },

    onConversationSwitch: (fromId: string, _toId: string) => {
      // F5: abort + drain any in-flight/queued encodes for the conversation we
      // are leaving, so a late-resolving encode cannot repopulate its key or
      // create a leaked thumbnail blob URL after we have switched away.
      abortTasksFor((cid) => cid === fromId);

      const fromAttachments = get().attachmentsByConversation[fromId] || [];
      // H-2 fix: Revoke + clear thumbnailUrl references to prevent broken images
      // if the user switches back. F5: skip attachments whose encode is still
      // running (status 'encoding' — they own no thumbnail yet, and the
      // processTask guard handles their blob lifecycle directly).
      let didChange = false;
      const next = fromAttachments.map((att) => {
        if (att.status === 'encoding') {
          return att;
        }
        if (att.thumbnailUrl) {
          URL.revokeObjectURL(att.thumbnailUrl);
          didChange = true;
          return { ...att, thumbnailUrl: undefined };
        }
        return att;
      });
      if (didChange) {
        set((s) => ({
          attachmentsByConversation: {
            ...s.attachmentsByConversation,
            [fromId]: next,
          },
        }));
      }
    },

    clearAll: () => {
      // F5: abort + drain ALL in-flight/queued encodes (every conversation).
      abortTasksFor(() => true);
      const allConversations = get().attachmentsByConversation;
      for (const convId of Object.keys(allConversations)) {
        revokeThumbnails(allConversations[convId]);
      }
      set({
        attachmentsByConversation: {},
        isProcessing: false,
        error: null,
        encodingQueue: [],
        activeEncodings: 0,
        encodingProgress: 0,
      });
    },

    createCleanup: (conversationId: string) => {
      return () => {
        // F5: abort + drain in-flight/queued encodes for this conversation.
        abortTasksFor((cid) => cid === conversationId);
        const attachments = get().attachmentsByConversation[conversationId] || [];
        revokeThumbnails(attachments);
        set((s) => ({
          attachmentsByConversation: {
            ...s.attachmentsByConversation,
            [conversationId]: [],
          },
        }));
      };
    },

    setError: (error: string | null) => {
      set({ error });
    },

    // Phase 9: Reset to initial state on sign-out
    reset: () => {
      // F5: abort + drain ALL in-flight/queued encodes before clearing.
      abortTasksFor(() => true);
      // Revoke all thumbnail URLs before clearing
      const allConversations = get().attachmentsByConversation;
      for (const convId of Object.keys(allConversations)) {
        revokeThumbnails(allConversations[convId]);
      }
      set({
        attachmentsByConversation: {},
        isProcessing: false,
        error: null,
        encodingQueue: [],
        activeEncodings: 0,
        encodingProgress: 0,
      });
    },
  };
});
