/**
 * ChatColumn Auto-Send Tests
 *
 * Tests for the pending prompt auto-send behavior used by "Edit with AI"
 * and other chat-driven automation UX flows.
 *
 * ChatInput is mocked to prevent it from consuming the pending prompt
 * before ChatColumn's auto-send useEffect fires. In production, ChatInput
 * populates the textarea AND ChatColumn auto-sends -- both consume from
 * the same store, so isolation is needed for unit testing.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { usePendingPromptStore } from '@/stores/pendingPromptStore';
import { useComposerQueueStore } from '@/stores/composerQueueStore';
import { useSessionStore } from '@/stores/sessionStore';
import { createMockStreamingMachineReturn } from '../../../helpers/mock-streaming-machine';

// Auto-send gates on `readySessionId === activeSession.id` (session-swap guard).
// Tests that expect a send MUST set an active session AND a matching
// readySessionId; otherwise the gate (correctly) suppresses the send.
const SESSION_ID = 'orion-adhoc-test';
const makeSession = (id: string = SESSION_ID) => ({
  id,
  conversationId: `conv-${id}`,
  displayName: 'Test',
  type: 'adhoc' as const,
  lastActive: '2026-06-12T10:00:00Z',
  messageCount: 0,
  isCorrupted: false,
  messages: [],
});

// Mock next/navigation (ChatColumn uses useRouter for credit exhaustion toast)
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

// Mock ChatInput to prevent it from consuming the pending prompt
// (ChatInput has its own useEffect that calls consume() to populate the textarea).
// The dock composer's onSend (= ChatColumn.handleSend) is CAPTURED so the RC-2
// queue tests can invoke manual sends directly.
const captureRef = vi.hoisted(() => ({
  onSend: undefined as
    undefined | ((message: string, contentBlocks?: unknown[]) => Promise<void> | void),
}));
vi.mock('@/components/chat/ChatInput', () => ({
  ChatInput: ({ onSend, disabled }: { onSend?: unknown; disabled?: boolean }) => {
    captureRef.onSend = onSend as typeof captureRef.onSend;
    return (
      <div data-testid="mock-chat-input" data-disabled={disabled}>
        <textarea role="textbox" disabled={disabled} />
      </div>
    );
  },
}));

// Lazy import after mock is registered
const { ChatColumn } = await import('@/components/chat/ChatColumn');

describe('ChatColumn auto-send (Edit with AI)', () => {
  afterEach(() => {
    // Reset the pending prompt store + composer queue + active session between tests
    usePendingPromptStore.setState({ pending: null });
    useComposerQueueStore.getState().reset();
    useSessionStore.setState({ activeSession: null });
    captureRef.onSend = undefined;
  });

  it('auto-sends pending prompt in fresh session (no messages)', () => {
    const sendFn = vi.fn();
    useSessionStore.setState({ activeSession: makeSession() });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: [],
      send: sendFn,
    });

    // Set a pending prompt before rendering
    act(() => {
      usePendingPromptStore.setState({
        pending: { message: 'Create a new automation for daily email summary' },
      });
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    // The pending prompt should have been consumed and sent via handleSend
    // handleSend wraps send() and passes contentBlocks in an options object
    expect(sendFn).toHaveBeenCalledWith('Create a new automation for daily email summary', {
      contentBlocks: undefined,
    });
    // Store should be empty after consume
    expect(usePendingPromptStore.getState().pending).toBeNull();
  });

  it('auto-sends pending prompt in existing conversation with messages', () => {
    const sendFn = vi.fn();
    useSessionStore.setState({ activeSession: makeSession() });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: [
        {
          id: 'msg-1',
          role: 'user' as const,
          content: 'Previous message',
          timestamp: Date.now() - 10000,
        },
        {
          id: 'msg-2',
          role: 'assistant' as const,
          content: 'Previous response',
          timestamp: Date.now() - 5000,
        },
      ],
      send: sendFn,
    });

    // Set a pending prompt (e.g., Edit with AI on an existing automation)
    act(() => {
      usePendingPromptStore.setState({
        pending: { message: 'Edit this automation to run every 2 hours instead' },
      });
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    // Bug 3 fix: should auto-send even when messages.length > 0
    expect(sendFn).toHaveBeenCalledWith('Edit this automation to run every 2 hours instead', {
      contentBlocks: undefined,
    });
    expect(usePendingPromptStore.getState().pending).toBeNull();
  });

  it('does not auto-send when stateValue is not idle (session restoring)', () => {
    const sendFn = vi.fn();
    const machine = createMockStreamingMachineReturn({
      stateValue: 'loading',
      isSessionReady: false,
      messages: [],
      send: sendFn,
    });

    act(() => {
      usePendingPromptStore.setState({
        pending: { message: 'This should not fire during restore' },
      });
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    // The guard `stateValue !== 'idle'` should prevent auto-send
    expect(sendFn).not.toHaveBeenCalled();
    // Prompt should remain in the store (consume was never called)
    expect(usePendingPromptStore.getState().pending).not.toBeNull();
  });

  it('does not auto-send when isSessionReady is false', () => {
    const sendFn = vi.fn();
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: false,
      messages: [],
      send: sendFn,
    });

    act(() => {
      usePendingPromptStore.setState({
        pending: { message: 'Session not ready yet' },
      });
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    expect(sendFn).not.toHaveBeenCalled();
    expect(usePendingPromptStore.getState().pending).not.toBeNull();
  });

  it('does not auto-send when no pending prompt exists', () => {
    const sendFn = vi.fn();
    useSessionStore.setState({ activeSession: makeSession() });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: [],
      send: sendFn,
    });

    // No pending prompt set

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    expect(sendFn).not.toHaveBeenCalled();
  });

  it('does not consume or send staged pending prompts when autoSend is false', () => {
    const sendFn = vi.fn();
    useSessionStore.setState({ activeSession: makeSession() });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: [],
      send: sendFn,
    });

    act(() => {
      usePendingPromptStore.setState({
        pending: {
          message: '[Staged visual annotation]',
          source: 'annotation',
          autoSend: false,
        },
      });
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    expect(sendFn).not.toHaveBeenCalled();
    expect(usePendingPromptStore.getState().pending).toMatchObject({
      message: '[Staged visual annotation]',
      autoSend: false,
    });
  });

  it('re-queues pending prompt when handleSend throws', () => {
    // Make send() throw to simulate a failure in handleSend
    const sendFn = vi.fn().mockImplementation(() => {
      throw new Error('Send failed');
    });
    useSessionStore.setState({ activeSession: makeSession() });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: [],
      send: sendFn,
    });

    act(() => {
      usePendingPromptStore.setState({
        pending: { message: 'Should be re-queued after failure' },
      });
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    // handleSend was attempted
    expect(sendFn).toHaveBeenCalled();
    // Prompt must be re-stored after the throw (catch block re-queues)
    expect(usePendingPromptStore.getState().pending?.message).toBe(
      'Should be re-queued after failure',
    );
  });

  // Regression: the "Session not initialized" crash that broke Studio's
  // New agent / New skill / New hook buttons. During an in-place session swap
  // (setActiveSession + setViewMode, no route remount), isSessionReady can read
  // stale-true for the PREVIOUS session while sessionRef.current is already null
  // for the new one. The readySessionId gate must suppress the send until the
  // streaming session is genuinely wired up for the CURRENT active session.
  it('does not auto-send when readySessionId points at a stale (previous) session', () => {
    const sendFn = vi.fn();
    // Active session is the NEW one...
    useSessionStore.setState({ activeSession: makeSession('orion-adhoc-new') });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true, // stale-true from the previous session
      readySessionId: 'orion-adhoc-old', // hook is still "ready" for the old id
      messages: [],
      send: sendFn,
    });

    act(() => {
      usePendingPromptStore.setState({
        pending: { message: 'Must wait for the new session to be ready' },
      });
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    // The session-swap guard must prevent the premature send...
    expect(sendFn).not.toHaveBeenCalled();
    // ...and the prompt must be preserved (not consumed/lost) so it auto-sends
    // once the new session genuinely becomes ready (readySessionId === id).
    expect(usePendingPromptStore.getState().pending?.message).toBe(
      'Must wait for the new session to be ready',
    );
  });
});

// =============================================================================
// RC-2: composer send-queue — manual sends during a session swap are queued
// (never thrown away), delivered FIFO once the session is wired, and evicted
// back to the composer on init failure.
// =============================================================================

// A message so hasMessages=true and the dock ChatInput (whose onSend we
// capture) renders instead of the launchpad.
const seedMessages = [
  { id: 'msg-1', role: 'user' as const, content: 'hi', timestamp: Date.now() - 1000 },
];

describe('ChatColumn composer send-queue (RC-2)', () => {
  afterEach(() => {
    usePendingPromptStore.setState({ pending: null });
    useComposerQueueStore.getState().reset();
    useSessionStore.setState({ activeSession: null });
    captureRef.onSend = undefined;
  });

  it('enqueues a manual send before readiness — send NOT called, prefill bus untouched', () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ activeSession: makeSession() });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: false, // session swap in progress
      readySessionId: null,
      messages: seedMessages,
      send: sendFn,
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    act(() => {
      void captureRef.onSend?.('typed during swap');
    });

    expect(sendFn).not.toHaveBeenCalled();
    expect(useComposerQueueStore.getState().queue).toEqual([
      { message: 'typed during swap', contentBlocks: undefined },
    ]);
    // Prefill-bus isolation: the queue never touches pendingPromptStore
    expect(usePendingPromptStore.getState().pending).toBeNull();
  });

  it('queues TWO sends before readiness — both kept, in order (no single-slot loss)', () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ activeSession: makeSession() });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: false,
      readySessionId: null,
      messages: seedMessages,
      send: sendFn,
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    act(() => {
      void captureRef.onSend?.('first');
      void captureRef.onSend?.('second');
    });

    expect(sendFn).not.toHaveBeenCalled();
    expect(useComposerQueueStore.getState().queue.map((q) => q.message)).toEqual([
      'first',
      'second',
    ]);
  });

  it('a send while the queue is non-empty goes BEHIND the queue even when ready (FIFO)', () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ activeSession: makeSession() });
    // Machine is READY but busy streaming — delivery effect is gated on idle,
    // so the pre-queued item stays put and the new send must not overtake it.
    const machine = createMockStreamingMachineReturn({
      stateValue: 'streaming',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: seedMessages,
      send: sendFn,
    });
    useComposerQueueStore.getState().enqueue({ message: 'queued earlier' });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    act(() => {
      void captureRef.onSend?.('sent while queue busy');
    });

    expect(sendFn).not.toHaveBeenCalled();
    expect(useComposerQueueStore.getState().queue.map((q) => q.message)).toEqual([
      'queued earlier',
      'sent while queue busy',
    ]);
  });

  it('delivers the queue FIFO, each exactly once, when readiness flips', async () => {
    const sendFn = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ activeSession: makeSession() });
    const notReady = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: false,
      readySessionId: null,
      messages: seedMessages,
      send: sendFn,
    });

    let rerender: ReturnType<typeof render>['rerender'];
    act(() => {
      const r = render(<ChatColumn streamingMachine={notReady} />);
      rerender = r.rerender;
    });

    act(() => {
      void captureRef.onSend?.('first');
      void captureRef.onSend?.('second');
    });
    expect(useComposerQueueStore.getState().queue).toHaveLength(2);

    // Readiness flips for THIS session → delivery effect drains FIFO
    const ready = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: seedMessages,
      send: sendFn,
    });
    await act(async () => {
      rerender!(<ChatColumn streamingMachine={ready} />);
      // let the async drain loop (one await per queued item) settle
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(sendFn).toHaveBeenCalledTimes(2);
    expect(sendFn.mock.calls[0][0]).toBe('first');
    expect(sendFn.mock.calls[1][0]).toBe('second');
    expect(useComposerQueueStore.getState().queue).toEqual([]);
  });

  it('a rejected direct send restores the text to the composer (autoSend:false) instead of losing it', async () => {
    const sendFn = vi.fn().mockRejectedValue(new Error('sidecar died'));
    useSessionStore.setState({ activeSession: makeSession() });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: seedMessages,
      send: sendFn,
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    await act(async () => {
      await captureRef.onSend?.('precious text');
    });

    expect(sendFn).toHaveBeenCalled();
    expect(usePendingPromptStore.getState().pending).toMatchObject({
      message: 'precious text',
      autoSend: false,
    });
  });

  it('evicts the whole queue to the composer (merged) AND renders the error banner when session init fails', () => {
    const sendFn = vi.fn();
    useSessionStore.setState({ activeSession: makeSession() });
    useComposerQueueStore.getState().enqueue({ message: 'first stranded' });
    useComposerQueueStore.getState().enqueue({ message: 'second stranded' });

    // initError flows to the wrapper's `error` (useStreamingMachineWrapper.ts:
    // `error = sessionHook.initError || context.error`) — this is that surface.
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: false,
      readySessionId: null,
      messages: seedMessages,
      error: new Error('Hot session limit reached'),
      send: sendFn,
    });

    let container: HTMLElement;
    act(() => {
      const r = render(<ChatColumn streamingMachine={machine} />);
      container = r.container;
    });

    expect(sendFn).not.toHaveBeenCalled();
    // (a) the failure is VISIBLE — error card renders
    expect(container!.querySelector('[data-testid="error-card"]')).not.toBeNull();
    // (b) nothing is stranded — the queue is evicted to the composer, merged
    expect(useComposerQueueStore.getState().queue).toEqual([]);
    expect(usePendingPromptStore.getState().pending).toMatchObject({
      message: 'first stranded\n\nsecond stranded',
      autoSend: false,
    });
  });

  it('a restore MERGES with a prior autoSend:false restore instead of overwriting it', async () => {
    const sendFn = vi.fn().mockRejectedValue(new Error('still down'));
    useSessionStore.setState({ activeSession: makeSession() });
    usePendingPromptStore.setState({
      pending: { message: 'earlier restored text', autoSend: false },
    });
    const machine = createMockStreamingMachineReturn({
      stateValue: 'idle',
      isSessionReady: true,
      readySessionId: SESSION_ID,
      messages: seedMessages,
      send: sendFn,
    });

    act(() => {
      render(<ChatColumn streamingMachine={machine} />);
    });

    await act(async () => {
      await captureRef.onSend?.('newly failed text');
    });

    expect(usePendingPromptStore.getState().pending).toMatchObject({
      message: 'earlier restored text\n\nnewly failed text',
      autoSend: false,
    });
  });
});
