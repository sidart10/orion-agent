/**
 * composerQueueStore Tests (RC-2)
 *
 * FIFO send-queue semantics: enqueue order preserved, dequeue returns the
 * head, drainAll empties in order, reset clears (sign-out isolation).
 * The queue is DELIBERATELY separate from pendingPromptStore — see the
 * store's header comment.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { useComposerQueueStore, type QueuedSend } from '@/stores/composerQueueStore';

const A: QueuedSend = { message: 'first' };
const B: QueuedSend = {
  message: 'second',
  contentBlocks: [{ type: 'text', text: 'blk' } as never],
};
const C: QueuedSend = { message: 'third' };

describe('composerQueueStore', () => {
  beforeEach(() => {
    useComposerQueueStore.getState().reset();
  });

  it('starts empty', () => {
    expect(useComposerQueueStore.getState().queue).toEqual([]);
    expect(useComposerQueueStore.getState().dequeue()).toBeNull();
    expect(useComposerQueueStore.getState().drainAll()).toEqual([]);
  });

  it('enqueue appends in FIFO order', () => {
    const s = useComposerQueueStore.getState();
    s.enqueue(A);
    s.enqueue(B);
    expect(useComposerQueueStore.getState().queue).toEqual([A, B]);
  });

  it('dequeue returns the head and removes it', () => {
    const s = useComposerQueueStore.getState();
    s.enqueue(A);
    s.enqueue(B);
    expect(useComposerQueueStore.getState().dequeue()).toEqual(A);
    expect(useComposerQueueStore.getState().dequeue()).toEqual(B);
    expect(useComposerQueueStore.getState().dequeue()).toBeNull();
    expect(useComposerQueueStore.getState().queue).toEqual([]);
  });

  it('drainAll returns everything in order and empties the queue', () => {
    const s = useComposerQueueStore.getState();
    s.enqueue(A);
    s.enqueue(B);
    s.enqueue(C);
    expect(useComposerQueueStore.getState().drainAll()).toEqual([A, B, C]);
    expect(useComposerQueueStore.getState().queue).toEqual([]);
  });

  it('dequeue then drainAll returns the remainder only (eviction after partial delivery)', () => {
    const s = useComposerQueueStore.getState();
    s.enqueue(A);
    s.enqueue(B);
    s.enqueue(C);
    expect(useComposerQueueStore.getState().dequeue()).toEqual(A);
    expect(useComposerQueueStore.getState().drainAll()).toEqual([B, C]);
  });

  it('preserves contentBlocks on the queued item', () => {
    useComposerQueueStore.getState().enqueue(B);
    const item = useComposerQueueStore.getState().dequeue();
    expect(item?.contentBlocks).toEqual(B.contentBlocks);
  });

  it('reset clears the queue (sign-out data isolation)', () => {
    const s = useComposerQueueStore.getState();
    s.enqueue(A);
    s.enqueue(B);
    useComposerQueueStore.getState().reset();
    expect(useComposerQueueStore.getState().queue).toEqual([]);
  });
});
