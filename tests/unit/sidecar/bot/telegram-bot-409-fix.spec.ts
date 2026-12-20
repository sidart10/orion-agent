/**
 * TelegramBot 409 Crash-Loop Fix Tests
 *
 * Regression coverage for ISS-20260417-002 / SOL-ISS-20260417-002-8h5i.
 *
 * The fix has two components inside TelegramBot.start():
 *   1. Pre-flight `deleteWebhook({drop_pending_updates: true})` — releases stale
 *      polling sessions held by a crashed predecessor process.
 *   2. Pre-flight `getUpdates({offset:-1, limit:1, timeout:0})` short-poll —
 *      forces Telegram to terminate any existing long-poll for the bot token
 *      (this is the actual 409 fix; deleteWebhook alone does not do it).
 *
 * Plus `bot.start()` itself must pass `drop_pending_updates: true` as a safety net.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ─── Mock grammY's Bot class ─────────────────────────────────────
// vi.hoisted ensures these are available inside the hoisted vi.mock factory.
const { mockDeleteWebhook, mockGetUpdates, mockStart, mockStop, BotCtor } = vi.hoisted(() => {
  const callOrder: string[] = [];
  const mockDeleteWebhook = vi.fn(async () => { callOrder.push('deleteWebhook'); });
  const mockGetUpdates = vi.fn(async () => { callOrder.push('getUpdates'); return []; });
  const mockStart = vi.fn(async (_opts: unknown) => {
    callOrder.push('start');
    // Simulate long-poll: never resolve unless test fakes it. Resolve immediately
    // here because the production code .catch()es start() and does not await it.
  });
  const mockStop = vi.fn(async () => { callOrder.push('stop'); });

  class FakeBot {
    public api = { deleteWebhook: mockDeleteWebhook, getUpdates: mockGetUpdates };
    use = vi.fn();
    command = vi.fn();
    on = vi.fn();
    catch = vi.fn();
    start = mockStart;
    stop = mockStop;
    constructor(public token: string) {}
  }

  return {
    mockDeleteWebhook,
    mockGetUpdates,
    mockStart,
    mockStop,
    BotCtor: FakeBot,
    callOrder,
  };
});

vi.mock('grammy', () => ({
  Bot: BotCtor,
  InputFile: class { constructor(public path: string) {} },
}));

import { TelegramBot } from '../../../../src-tauri/sidecar/bot/telegram-bot.mjs';

function makeBot() {
  return new TelegramBot({
    token: 'test-token-123',
    pairingManager: { isAllowed: () => true, generateCode: () => 'ABC123' } as never,
    sessionManager: { getOrCreate: () => ({ conversationId: 'c', sdkSessionId: null }), reset: () => {}, listRecent: () => [], updateSdkSessionId: () => {} } as never,
    messageQueue: { canAccept: () => ({ allowed: true }), recordMessage: () => {}, isStale: () => false, acquireSlot: async () => {}, releaseSlot: () => {}, messageProcessed: () => {}, getStats: () => ({}) } as never,
    executeQuery: async () => ({ text: '', sessionId: null, costUsd: 0 }),
    emit: () => {},
    log: () => {},
  });
}

describe('TelegramBot 409 crash-loop fix (ISS-20260417-002)', () => {
  beforeEach(() => {
    mockDeleteWebhook.mockClear();
    mockGetUpdates.mockClear();
    mockStart.mockClear();
    mockStop.mockClear();
    mockDeleteWebhook.mockResolvedValue(undefined);
    mockGetUpdates.mockResolvedValue([] as never);
    mockStart.mockResolvedValue(undefined);
  });

  it('calls deleteWebhook({drop_pending_updates: true}) before bot.start()', async () => {
    const bot = makeBot();
    await bot.start();

    expect(mockDeleteWebhook).toHaveBeenCalledTimes(1);
    expect(mockDeleteWebhook).toHaveBeenCalledWith({ drop_pending_updates: true });

    // Ordering: deleteWebhook must complete before start is invoked
    const dwOrder = mockDeleteWebhook.mock.invocationCallOrder[0];
    const startOrder = mockStart.mock.invocationCallOrder[0];
    expect(dwOrder).toBeLessThan(startOrder);
  });

  it('short-polls getUpdates with timeout:0 before bot.start() to terminate stale long-poll', async () => {
    const bot = makeBot();
    await bot.start();

    expect(mockGetUpdates).toHaveBeenCalledTimes(1);
    expect(mockGetUpdates).toHaveBeenCalledWith({ offset: -1, limit: 1, timeout: 0 });

    const guOrder = mockGetUpdates.mock.invocationCallOrder[0];
    const startOrder = mockStart.mock.invocationCallOrder[0];
    expect(guOrder).toBeLessThan(startOrder);
  });

  it('passes drop_pending_updates: true to bot.start() options as a safety net', async () => {
    const bot = makeBot();
    await bot.start();

    expect(mockStart).toHaveBeenCalledTimes(1);
    const startOpts = mockStart.mock.calls[0][0] as { drop_pending_updates?: boolean };
    expect(startOpts.drop_pending_updates).toBe(true);
  });

  it('proceeds with start when deleteWebhook fails (network error)', async () => {
    mockDeleteWebhook.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    const bot = makeBot();
    await bot.start();

    // Even though deleteWebhook threw, start() must still be invoked
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  it('proceeds with start when pre-flight getUpdates returns 409 (expected case — stale poll terminated)', async () => {
    const err = Object.assign(new Error('Conflict: terminated by other getUpdates request'), { error_code: 409 });
    mockGetUpdates.mockRejectedValueOnce(err);
    const bot = makeBot();
    await bot.start();

    // 409 here is expected and the fix's whole point — the short-poll forced
    // Telegram to release the stale session. start() must still proceed.
    expect(mockStart).toHaveBeenCalledTimes(1);
  });

  it('full sequence runs in order: deleteWebhook → getUpdates → start', async () => {
    const bot = makeBot();
    await bot.start();

    const dw = mockDeleteWebhook.mock.invocationCallOrder[0];
    const gu = mockGetUpdates.mock.invocationCallOrder[0];
    const st = mockStart.mock.invocationCallOrder[0];

    expect(dw).toBeLessThan(gu);
    expect(gu).toBeLessThan(st);
  });
});
