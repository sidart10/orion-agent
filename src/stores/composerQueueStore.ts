/**
 * Composer Send Queue (RC-2 fix)
 *
 * FIFO buffer for messages the user sends while the streaming session for the
 * CURRENT activeSession isn't wired yet (session swap / New Session / boot).
 * ChatColumn enqueues in handleSend and drains in a delivery effect once
 * readySessionId matches. DELIBERATELY separate from pendingPromptStore:
 * that store is a composer-PREFILL bus consumed by ChatInput on every send —
 * queued in-flight messages must never be visible to it.
 *
 * @see src/components/chat/ChatColumn.tsx — enqueue + FIFO delivery + eviction
 */

import { create } from 'zustand';
import type { ContentBlockParam } from '@/lib/sdk/content-blocks';

export interface QueuedSend {
  message: string;
  contentBlocks?: ContentBlockParam[];
}

interface ComposerQueueStore {
  queue: QueuedSend[];
  enqueue: (item: QueuedSend) => void;
  /** Remove and return the head (FIFO). */
  dequeue: () => QueuedSend | null;
  /** Remove and return ALL items (eviction path). */
  drainAll: () => QueuedSend[];
  /** Reset to initial state (sign-out data isolation). */
  reset: () => void;
}

export const useComposerQueueStore = create<ComposerQueueStore>((set, get) => ({
  queue: [],
  enqueue: (item) => set((s) => ({ queue: [...s.queue, item] })),
  dequeue: () => {
    const [head, ...rest] = get().queue;
    if (!head) return null;
    set({ queue: rest });
    return head;
  },
  drainAll: () => {
    const all = get().queue;
    if (all.length) set({ queue: [] });
    return all;
  },
  reset: () => set({ queue: [] }),
}));
