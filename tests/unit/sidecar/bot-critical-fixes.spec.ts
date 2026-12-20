/**
 * Bot Critical Fixes Tests (C4, C5, C6)
 *
 * C4: sessionId not threaded back for multi-turn
 * C5: acquireSlot() counter inconsistency
 * C6: Discord stale message filter missing early guard
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createBotHostController,
  messageQueue as importedMessageQueue,
  pairingManager as importedPairingManager,
  sessionManager as importedSessionManager,
  tokenStore as importedTokenStore,
} from '../../../src-tauri/sidecar/bot/bot-service.mjs';

const HOST_PUBLICATION =
  '{"schemaVersion":1,"profileGeneration":"17","authority":{"schemaVersion":1,"databasePath":"/vault/orion.db","fileIdentity":{"kind":"node-stat-v1","dev":"1","ino":"2"},"databaseInstanceId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}';

const hostEnv = (env: Record<string, string>) => env as unknown as NodeJS.ProcessEnv;

async function runPreparedBotHostWithInheritedTestFlags(
  commandAfterReady = JSON.stringify({ type: 'shutdown' }),
) {
  const vaultRoot = mkdtempSync(join(tmpdir(), 'orion-bot-prepared-'));
  const child = spawn(
    process.execPath,
    [resolve(process.cwd(), 'src-tauri/sidecar/bot/bot-service.mjs')],
    {
      env: {
        ...process.env,
        VITEST: '1',
        NODE_TEST: '1',
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'bot',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
        ORION_VAULT_ROOT: vaultRoot,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );

  const events: Array<Record<string, unknown>> = [];
  let stdout = '';
  let stderr = '';
  let shutdownSent = false;
  let lockExistsAtReady: boolean | null = null;

  try {
    return await new Promise<{
      events: Array<Record<string, unknown>>;
      lockExistsAtReady: boolean;
      stderr: string;
    }>((resolvePromise, reject) => {
      const timeout = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`prepared bot host timed out: ${stderr}`));
      }, 10_000);

      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
        for (;;) {
          const newline = stdout.indexOf('\n');
          if (newline < 0) break;
          const line = stdout.slice(0, newline).trim();
          stdout = stdout.slice(newline + 1);
          if (!line) continue;
          events.push(JSON.parse(line));
          const eventType = events.at(-1)?.type;
          if (eventType === 'ready') {
            lockExistsAtReady = existsSync(join(vaultRoot, '.orion', 'bot-service.lock'));
          }
          if (!shutdownSent && (eventType === 'ready' || eventType === 'botServiceStatus')) {
            shutdownSent = true;
            child.stdin.write(`${commandAfterReady}\n`);
          }
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.once('error', (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timeout);
        if (events.some((event) => event.type === 'ready')) {
          resolvePromise({
            events,
            lockExistsAtReady: lockExistsAtReady === true,
            stderr,
          });
          return;
        }
        reject(
          new Error(
            `bot host exited before ready (code=${code}, signal=${signal}): ${stderr}`,
          ),
        );
      });
    });
  } finally {
    rmSync(vaultRoot, { recursive: true, force: true });
  }
}

describe('protocol-3 prepared bot entrypoint', () => {
  it('runs directly with inherited test flags and stays inert until activation', async () => {
    const { events, lockExistsAtReady } = await runPreparedBotHostWithInheritedTestFlags();

    expect(lockExistsAtReady).toBe(false);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      type: 'hello',
      protocolVersion: 3,
      processGeneration: 42,
      profileGeneration: '17',
      hostRole: 'bot',
    });
    expect(events[1]).toEqual({
      type: 'ready',
      protocolVersion: 3,
      processGeneration: 42,
      profileGeneration: '17',
      hostRole: 'bot',
      activeDatabasePublicationDigest:
        '1b88b704079ea930103cda2c3c49eadb814746e1d9a54fa5361da78bd285e9b1',
    });
  });

  it('fails closed on malformed wire JSON without echoing the input', async () => {
    const secret = 'bot-malformed-wire-secret';
    const { events, stderr } = await runPreparedBotHostWithInheritedTestFlags(
      `{"type":"activate","credential":"${secret}"`,
    );

    expect(events.map((event) => event.type)).toEqual(['hello', 'ready']);
    expect(stderr).not.toContain(secret);
    expect(stderr).toContain('Malformed command input; shutting down');
  });

  it('keeps all stateful service construction inert until activation', () => {
    expect(importedTokenStore).toBeNull();
    expect(importedPairingManager).toBeNull();
    expect(importedSessionManager).toBeNull();
    expect(importedMessageQueue).toBeNull();

    const createRuntime = vi.fn();
    createBotHostController({
      env: hostEnv({
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'bot',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
      }),
      emitEvent: vi.fn(),
      logEvent: vi.fn(),
      createRuntime,
    });

    expect(createRuntime).not.toHaveBeenCalled();
  });

  it('constructs and starts once on activation, then writes ACK before status', async () => {
    const events: Array<Record<string, unknown>> = [];
    const start = vi.fn();
    const shutdown = vi.fn();
    const route = vi.fn().mockResolvedValue(undefined);
    const createRuntime = vi.fn(({ emit }) => ({
      start: async () => {
        start();
        emit({ type: 'botServiceStatus', running: true });
      },
      processCommand: route,
      shutdown,
    }));
    const controller = createBotHostController({
      env: hostEnv({
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'bot',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
      }),
      emitEvent: (event) => events.push(event),
      logEvent: vi.fn(),
      createRuntime,
    });
    const activate = {
      type: 'activate',
      requestId: 'activate-bot-1',
      processGeneration: 42,
    };

    await controller.handleCommand(activate);

    expect(createRuntime).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(events).toEqual([
      {
        type: 'ack',
        command: 'activate',
        requestId: 'activate-bot-1',
        ok: true,
        processGeneration: 42,
      },
      { type: 'botServiceStatus', running: true },
    ]);

    await controller.handleCommand(activate);
    expect(createRuntime).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(events.at(-1)).toEqual(events[0]);

    await controller.handleCommand({ type: 'status' });
    expect(route).toHaveBeenCalledWith({ type: 'status' });
  });

  it('returns a negative activation ACK and drops buffered status on startup failure', async () => {
    const events: Array<Record<string, unknown>> = [];
    const shutdown = vi.fn();
    const controller = createBotHostController({
      env: hostEnv({
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'bot',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
      }),
      emitEvent: (event) => events.push(event),
      logEvent: vi.fn(),
      createRuntime: ({ emit }) => ({
        start: async () => {
          emit({ type: 'botServiceStatus', running: true });
          throw new Error('connection failed');
        },
        processCommand: vi.fn(),
        shutdown,
      }),
    });

    await controller.handleCommand({
      type: 'activate',
      requestId: 'activate-bot-failed',
      processGeneration: 42,
    });

    expect(events).toEqual([
      {
        type: 'ack',
        command: 'activate',
        requestId: 'activate-bot-failed',
        ok: false,
        processGeneration: 42,
      },
    ]);
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(controller.isActivated()).toBe(false);
  });

  it('rejects ordinary prepared commands and shuts down without creating a runtime', async () => {
    const createRuntime = vi.fn();
    const controller = createBotHostController({
      env: hostEnv({
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'bot',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
      }),
      emitEvent: vi.fn(),
      logEvent: vi.fn(),
      createRuntime,
    });

    await expect(controller.handleCommand({ type: 'status' })).rejects.toMatchObject({
      code: 'COMMAND_BEFORE_ACTIVATION',
    });
    await controller.handleCommand({ type: 'shutdown' });

    expect(createRuntime).not.toHaveBeenCalled();
  });

  it('tears down an activated runtime when a conflicting activation poisons the gate', async () => {
    const shutdown = vi.fn();
    const controller = createBotHostController({
      env: hostEnv({
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'bot',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
      }),
      emitEvent: vi.fn(),
      logEvent: vi.fn(),
      createRuntime: () => ({
        start: vi.fn(),
        processCommand: vi.fn(),
        shutdown,
      }),
    });
    await controller.handleCommand({
      type: 'activate',
      requestId: 'activate-first',
      processGeneration: 42,
    });

    await expect(controller.handleCommand({
      type: 'activate',
      requestId: 'activate-conflict',
      processGeneration: 42,
    })).rejects.toMatchObject({ code: 'ACTIVATION_IDENTITY_CONFLICT' });

    expect(controller.isActivated()).toBe(false);
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  it('retains a poisoned runtime handle so failed cleanup can be retried by shutdown', async () => {
    const shutdown = vi
      .fn()
      .mockRejectedValueOnce(new Error('first cleanup failed'))
      .mockResolvedValueOnce(undefined);
    const controller = createBotHostController({
      env: hostEnv({
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'bot',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
      }),
      emitEvent: vi.fn(),
      logEvent: vi.fn(),
      createRuntime: () => ({
        start: vi.fn(),
        processCommand: vi.fn(),
        shutdown,
      }),
    });
    await controller.handleCommand({
      type: 'activate',
      requestId: 'activate-first',
      processGeneration: 42,
    });

    await expect(controller.handleCommand({
      type: 'activate',
      requestId: 'activate-conflict',
      processGeneration: 42,
    })).rejects.toMatchObject({
      code: 'ACTIVATION_IDENTITY_CONFLICT',
      terminalHostFailure: true,
    });
    expect(shutdown).toHaveBeenCalledTimes(1);

    await controller.handleCommand({ type: 'shutdown' });
    expect(shutdown).toHaveBeenCalledTimes(2);
  });

  it('bounds a nonsettling poisoned-runtime cleanup so the process can force-exit', async () => {
    const shutdown = vi.fn(() => new Promise<void>(() => {}));
    const controller = createBotHostController({
      env: hostEnv({
        ORION_ACTIVE_DATABASE_PUBLICATION_V1: HOST_PUBLICATION,
        ORION_HOST_ROLE: 'bot',
        ORION_PROCESS_GENERATION: '42',
        ORION_DB_PATH: '/vault/orion.db',
      }),
      emitEvent: vi.fn(),
      logEvent: vi.fn(),
      cleanupTimeoutMs: 5,
      createRuntime: () => ({
        start: vi.fn(),
        processCommand: vi.fn(),
        shutdown,
      }),
    });
    await controller.handleCommand({
      type: 'activate',
      requestId: 'activate-first',
      processGeneration: 42,
    });

    await expect(controller.handleCommand({
      type: 'activate',
      requestId: 'activate-conflict',
      processGeneration: 42,
    })).rejects.toMatchObject({
      code: 'ACTIVATION_IDENTITY_CONFLICT',
      terminalHostFailure: true,
      cleanupFailure: expect.objectContaining({
        code: 'HOST_RUNTIME_CLEANUP_TIMEOUT',
      }),
    });
    expect(shutdown).toHaveBeenCalledTimes(1);
  });
});

// ─── C4: SessionManager runtimeSessionId (Spec 7 B4/M7: the sdkSessionId
//     compat alias + updateSdkSessionId delegate were REMOVED with the
//     persistence migration — same threading behaviors, single-name API) ───

import { SessionManager } from '../../../src-tauri/sidecar/bot/session-manager.mjs';

describe('C4: SessionManager runtimeSessionId threading', () => {
  let sm: InstanceType<typeof SessionManager>;

  beforeEach(() => {
    sm = new SessionManager({ getPairingFn: () => ({ runtimeEpoch: 'pi' }) });
  });

  it('new sessions have runtimeSessionId as null (and no legacy alias)', () => {
    const session = sm.getOrCreate('telegram', 'chat1', 'user1');
    expect(session).toHaveProperty('runtimeSessionId');
    expect(session.runtimeSessionId).toBeNull();
    expect('sdkSessionId' in session).toBe(false);
  });

  it('updateRuntimeSessionId stores the runtime session ID on the session', () => {
    sm.getOrCreate('telegram', 'chat1', 'user1');
    sm.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt_session_abc');
    const session = sm.getOrCreate('telegram', 'chat1', 'user1');
    expect(session.runtimeSessionId).toBe('rt_session_abc');
  });

  it('updateRuntimeSessionId is a no-op for non-existent sessions', () => {
    // Should not throw
    expect(() => {
      sm.updateRuntimeSessionId('telegram', 'nonexistent', 'nope', 'rt_session_abc');
    }).not.toThrow();
  });

  it('reset clears the runtimeSessionId', () => {
    sm.getOrCreate('telegram', 'chat1', 'user1');
    sm.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt_session_abc');
    sm.reset('telegram', 'chat1', 'user1');
    const session = sm.getOrCreate('telegram', 'chat1', 'user1');
    expect(session.runtimeSessionId).toBeNull();
  });

  it('runtimeSessionId survives across getOrCreate calls (same session)', () => {
    sm.getOrCreate('telegram', 'chat1', 'user1');
    sm.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt_123');
    // getOrCreate should return the same session object with the id intact
    const session = sm.getOrCreate('telegram', 'chat1', 'user1');
    expect(session.runtimeSessionId).toBe('rt_123');
    expect(session.messageCount).toBe(2); // first getOrCreate + second getOrCreate
  });
});

// ─── C5: MessageQueue acquireSlot() counter ──────────────────────

import { MessageQueue } from '../../../src-tauri/sidecar/bot/message-queue.mjs';

describe('C5: MessageQueue acquireSlot/releaseSlot counter symmetry', () => {
  let mq: InstanceType<typeof MessageQueue>;

  beforeEach(() => {
    mq = new MessageQueue();
  });

  it('acquireSlot increments activeQueries immediately when slots available', async () => {
    expect(mq.getStats().activeQueries).toBe(0);
    await mq.acquireSlot();
    expect(mq.getStats().activeQueries).toBe(1);
    await mq.acquireSlot();
    expect(mq.getStats().activeQueries).toBe(2);
  });

  it('releaseSlot decrements activeQueries when no waiters', () => {
    // Manually set counter via acquireSlot
    mq.acquireSlot();
    mq.acquireSlot();
    expect(mq.getStats().activeQueries).toBe(2);
    mq.releaseSlot();
    expect(mq.getStats().activeQueries).toBe(1);
    mq.releaseSlot();
    expect(mq.getStats().activeQueries).toBe(0);
  });

  it('counter stays correct after waiter handoff', async () => {
    // Fill slots (MAX_CONCURRENT_QUERIES = 2)
    await mq.acquireSlot();
    await mq.acquireSlot();
    expect(mq.getStats().activeQueries).toBe(2);

    // Third request must wait
    let waiterResolved = false;
    const waiterPromise = mq.acquireSlot().then(() => { waiterResolved = true; });
    expect(mq.getStats().queuedWaiters).toBe(1);

    // Release one slot — should hand off to waiter
    mq.releaseSlot();

    // Let the microtask queue run
    await waiterPromise;
    expect(waiterResolved).toBe(true);

    // After handoff, activeQueries should STILL be 2 (one released, one acquired by waiter)
    expect(mq.getStats().activeQueries).toBe(2);

    // Release both remaining
    mq.releaseSlot();
    expect(mq.getStats().activeQueries).toBe(1);
    mq.releaseSlot();
    expect(mq.getStats().activeQueries).toBe(0);
  });

  it('counter never goes below zero', () => {
    mq.releaseSlot();
    mq.releaseSlot();
    expect(mq.getStats().activeQueries).toBe(0);
  });

  it('multiple waiters are handled in FIFO order with correct counts', async () => {
    // Fill slots
    await mq.acquireSlot();
    await mq.acquireSlot();
    expect(mq.getStats().activeQueries).toBe(2);

    // Two waiters
    const order: number[] = [];
    const w1 = mq.acquireSlot().then(() => { order.push(1); });
    const w2 = mq.acquireSlot().then(() => { order.push(2); });
    expect(mq.getStats().queuedWaiters).toBe(2);

    // Release first slot
    mq.releaseSlot();
    await w1;
    expect(mq.getStats().activeQueries).toBe(2);
    expect(mq.getStats().queuedWaiters).toBe(1);

    // Release second slot
    mq.releaseSlot();
    await w2;
    expect(mq.getStats().activeQueries).toBe(2);
    expect(mq.getStats().queuedWaiters).toBe(0);

    // FIFO order
    expect(order).toEqual([1, 2]);
  });
});

// ─── C6: Discord stale message filter order ──────────────────────

describe('C6: Discord stale message filter before allowlist', () => {
  // We test indirectly by checking the method's behavior order.
  // A stale message from an unpaired user should NOT trigger the pairing prompt.

  let bot: any;
  let deps: any;

  beforeEach(() => {
    deps = {
      token: 'test-token',
      pairingManager: {
        isAllowed: vi.fn().mockReturnValue(false),
        generateCode: vi.fn().mockReturnValue('ABC123'),
      },
      sessionManager: {
        getOrCreate: vi.fn().mockReturnValue({ conversationId: 'conv1', sdkSessionId: null, messageCount: 1 }),
      },
      messageQueue: {
        isStale: vi.fn().mockReturnValue(true), // Message IS stale
        canAccept: vi.fn().mockReturnValue({ allowed: true }),
        recordMessage: vi.fn(),
        messageProcessed: vi.fn(),
        acquireSlot: vi.fn().mockResolvedValue(undefined),
        releaseSlot: vi.fn(),
      },
      executeQuery: vi.fn().mockResolvedValue({ text: 'ok', sessionId: null, costUsd: 0 }),
      emit: vi.fn(),
      log: vi.fn(),
    };
  });

  it('stale message from unpaired user does NOT trigger pairing reply', async () => {
    // Dynamically import to get the class
    const { DiscordBot } = await import('../../../src-tauri/sidecar/bot/discord-bot.mjs');
    bot = new DiscordBot(deps);

    const message = {
      author: { bot: false, id: 'user1' },
      guild: null,
      content: 'hello',
      attachments: new Map(),
      channelId: 'dm-channel',
      createdTimestamp: Date.now() - 120_000, // 2 minutes ago — stale
      reply: vi.fn().mockResolvedValue(undefined),
      channel: { send: vi.fn(), sendTyping: vi.fn() },
    };

    await (bot as any)._handleMessage(message);

    // Stale filter should fire FIRST — message.reply should NOT be called with pairing prompt
    expect(message.reply).not.toHaveBeenCalled();
    // isAllowed should NOT have been called because stale check came first
    expect(deps.pairingManager.isAllowed).not.toHaveBeenCalled();
    // Log should mention stale
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('stale'));
  });

  it('non-stale message from unpaired user triggers pairing reply', async () => {
    const { DiscordBot } = await import('../../../src-tauri/sidecar/bot/discord-bot.mjs');
    bot = new DiscordBot(deps);

    // NOT stale for this test
    deps.messageQueue.isStale.mockReturnValue(false);

    const message = {
      author: { bot: false, id: 'user1' },
      guild: null,
      content: 'hello',
      attachments: new Map(),
      channelId: 'dm-channel',
      createdTimestamp: Date.now(),
      reply: vi.fn().mockResolvedValue(undefined),
      channel: { send: vi.fn(), sendTyping: vi.fn() },
    };

    await (bot as any)._handleMessage(message);

    // Should have checked allowlist and replied with pairing prompt
    expect(deps.pairingManager.isAllowed).toHaveBeenCalledWith('discord', 'user1');
    expect(message.reply).toHaveBeenCalledWith(expect.stringContaining('pair'));
  });

  it('bot messages are still ignored before stale check', async () => {
    const { DiscordBot } = await import('../../../src-tauri/sidecar/bot/discord-bot.mjs');
    bot = new DiscordBot(deps);

    const message = {
      author: { bot: true, id: 'bot1' },
      guild: null,
      content: 'hello',
      attachments: new Map(),
      channelId: 'dm-channel',
      createdTimestamp: Date.now() - 120_000,
      reply: vi.fn(),
      channel: { send: vi.fn(), sendTyping: vi.fn() },
    };

    await (bot as any)._handleMessage(message);

    expect(message.reply).not.toHaveBeenCalled();
    expect(deps.messageQueue.isStale).not.toHaveBeenCalled();
  });

  it('guild messages are still ignored before stale check', async () => {
    const { DiscordBot } = await import('../../../src-tauri/sidecar/bot/discord-bot.mjs');
    bot = new DiscordBot(deps);

    const message = {
      author: { bot: false, id: 'user1' },
      guild: { id: 'guild1' }, // NOT null — guild message
      content: 'hello',
      attachments: new Map(),
      channelId: 'channel1',
      createdTimestamp: Date.now() - 120_000,
      reply: vi.fn(),
      channel: { send: vi.fn(), sendTyping: vi.fn() },
    };

    await (bot as any)._handleMessage(message);

    expect(message.reply).not.toHaveBeenCalled();
    expect(deps.messageQueue.isStale).not.toHaveBeenCalled();
  });
});
