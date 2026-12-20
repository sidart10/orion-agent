/**
 * Spec 6 (B7 — Task 10) — trusted remote (bot/mobile) ingress.
 *
 * The bot child sidecar's handler enters the PiSessionHost like every
 * other query — what Task 10 hardens is the INGRESS: the parent
 * bot-service composes an EXACT, brandable raw authority (the same
 * RunPolicyAuthority field shape Rust serializes for interactive queries)
 * from trusted sidecar state ONLY, proves it brands locally
 * (createRunPolicyContext) BEFORE spawning the child, and rejects
 * otherwise. Contract 3 holds: the RAW fields cross the process boundary
 * (the sanctioned Rust-ingress pattern); the BRANDED object never does —
 * the child re-brands via bindRunPolicyContextOptions.
 *
 * Also: the sdkSessionId → runtimeSessionId sidecar-adapter rename, with
 * the serialized `sessionId` wire/compat field retained until Spec 7
 * migrates persistence (mega-plan L1092).
 */

import { describe, it, expect, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  composeBotRunPolicyAuthority,
  buildBotQueryCommand,
} from '../../../src-tauri/sidecar/bot/bot-service.mjs';
import { SessionManager } from '../../../src-tauri/sidecar/bot/session-manager.mjs';
import {
  createRunPolicyContext,
  isTrustedRunPolicyContext,
} from '../../../src-tauri/sidecar/permissions/run-policy-context.mjs';
import { dispatchQueryCommand } from '../../../src-tauri/sidecar/query/query-profile-authority-ingress.mjs';
import { adoptQueryProfileAuthority } from '../../../src-tauri/sidecar/sessions/legacy-history-resolver.mjs';

const roots: string[] = [];
afterAll(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function makeRoot() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-remote-ingress-')));
  roots.push(root);
  return root;
}

describe('bot ingress authority (Task 10)', () => {
  it('composes an EXACT brandable raw authority from trusted sidecar state', () => {
    const root = makeRoot();
    const raw = composeBotRunPolicyAuthority({ vaultRoot: root, toolAccessRules: [] });

    // The raw shape is the Rust RunPolicyAuthority serialization —
    // the REAL brand registry must accept it verbatim (child-side
    // bindRunPolicyContextOptions runs exactly this).
    const branded = createRunPolicyContext(raw);
    expect(isTrustedRunPolicyContext(branded)).toBe(true);
    expect(branded.userAvailable).toBe(false);
    expect(branded.accessMode).toBe('sandboxed');
    expect(branded.executionCwd).toBe(root);
    expect(branded.workspaceRoot).toBe(root);
  });

  it('REJECTS un-brandable ingress before any child could spawn (fail closed)', () => {
    expect(() =>
      composeBotRunPolicyAuthority({ vaultRoot: 'relative/never', toolAccessRules: [] }),
    ).toThrow();
  });

  it('the resumed query command carries raw authority plus one aligned pure-Pi runtime identity', () => {
    const root = makeRoot();
    const command = buildBotQueryCommand({
      prompt: 'hello',
      conversationId: 'bot_telegram_1_2',
      sessionId: 'runtime-session-9',
      platform: 'telegram',
      vaultRoot: root,
    });
    expect(command.type).toBe('query');
    expect(command.options.runPolicyContext).toBeTruthy();
    // RAW fields, never a branded object (Contract 3).
    expect(isTrustedRunPolicyContext(command.options.runPolicyContext)).toBe(false);
    expect(() => createRunPolicyContext(command.options.runPolicyContext)).not.toThrow();
    // Serialized compat field retained until Spec 7 (persistence migration).
    expect(command.options.sessionId).toBe('runtime-session-9');
    expect(command.options.runtimeSessionId).toBe('runtime-session-9');
    expect(command.options.runtimeKind).toBe('pi');
    expect(command.options.userAvailable).toBe(false);
    expect(command.options.accessMode).toBe('sandboxed');
  });

  it('serializes an exact historical Claude bot identity for durable migration without prefix trust', () => {
    const root = makeRoot();
    const databasePath = join(root, 'profiles', 'active', 'orion.db');
    const command = buildBotQueryCommand({
      prompt: 'resume historical bot',
      conversationId: 'bot_telegram_chat_user',
      sessionId: 'sdk-historical-bot',
      runtimeKind: 'legacy',
      legacySdkSessionId: 'sdk-historical-bot',
      databasePath,
      platform: 'telegram',
      vaultRoot: root,
    });

    expect(command.options).toMatchObject({
      sessionId: 'sdk-historical-bot',
      runtimeKind: 'legacy',
      runtimeSessionId: null,
      legacySdkSessionId: 'sdk-historical-bot',
      legacyHistoryFallback: {
        identityStatus: 'authoritative',
        conversationId: 'bot_telegram_chat_user',
        runtimeKind: 'legacy',
        sdkSessionId: 'sdk-historical-bot',
        sessionId: 'sdk-historical-bot',
        runtimeSessionId: null,
        legacySdkSessionId: 'sdk-historical-bot',
        databasePath,
        databaseStatus: 'unavailable',
        turns: [],
      },
    });
  });

  it('Telegram and Discord never substitute conversationId for missing runtime identity', () => {
    for (const file of ['telegram-bot.mjs', 'discord-bot.mjs']) {
      const source = readFileSync(
        join(process.cwd(), 'src-tauri', 'sidecar', 'bot', file),
        'utf8',
      );
      expect(source).not.toMatch(/session\.runtimeSessionId\s*\|\|\s*session\.conversationId/);
      expect(source).toMatch(/legacySdkSessionId/);
    }
  });

  it('normalizes the first-turn conversation-id fallback and passes the real query ingress', () => {
    const root = makeRoot();
    const conversationId = 'bot_telegram_chat_user';
    const command = buildBotQueryCommand({
      prompt: 'first turn',
      conversationId,
      // Telegram/Discord historically supplied this fallback before a real
      // Pi runtime id existed. It must never become legacy evidence.
      sessionId: conversationId,
      platform: 'telegram',
      vaultRoot: root,
    });
    expect(command.options.sessionId).toBeNull();
    expect(command.options.runtimeSessionId).toBeNull();
    expect(command.options.runtimeKind).toBe('pi');

    const emitted: Array<Record<string, unknown>> = [];
    const handleQuery = vi.fn(() => Promise.resolve());
    const env = { ORION_DB_PATH: '/tmp/existing-profile.db' };
    const accepted = dispatchQueryCommand(command, {
      emitFn: (event: Record<string, unknown>) => emitted.push(event),
      handleQueryFn: handleQuery,
      logFn: vi.fn(),
      langfuseState: { sampleRate: -1 },
      getLangfuseSampleRateFn: () => 1,
      isLangfuseEnabledFn: () => false,
      getLangfuseProcessorFn: () => null,
      getLangfuseClientFn: () => null,
      startActiveObservation: vi.fn(),
      startObservation: vi.fn(),
      propagateAttributes: vi.fn(),
      getActiveTraceId: vi.fn(),
      getActiveToolSpansFn: () => new Map(),
      oauthSingleton: null,
      getContinuityRoot: vi.fn(),
      backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
      adoptQueryProfileAuthorityFn: (options: Record<string, unknown>) =>
        adoptQueryProfileAuthority(options, env),
    });

    expect(accepted).toBe(true);
    expect(handleQuery).toHaveBeenCalledWith(command, expect.any(Object));
    expect(emitted).toEqual([]);
    expect(env.ORION_DB_PATH).toBe('/tmp/existing-profile.db');
  });

  it('passes a resumed real-Pi bot command through query ingress without a legacy fallback', () => {
    const command = buildBotQueryCommand({
      prompt: 'second turn',
      conversationId: 'bot_discord_channel_user',
      sessionId: 'real-pi-runtime-id',
      platform: 'discord',
      vaultRoot: makeRoot(),
    });
    const emitted: Array<Record<string, unknown>> = [];
    const handleQuery = vi.fn(() => Promise.resolve());
    const accepted = dispatchQueryCommand(command, {
      emitFn: (event: Record<string, unknown>) => emitted.push(event),
      handleQueryFn: handleQuery,
      logFn: vi.fn(),
      langfuseState: { sampleRate: -1 },
      getLangfuseSampleRateFn: () => 1,
      isLangfuseEnabledFn: () => false,
      getLangfuseProcessorFn: () => null,
      getLangfuseClientFn: () => null,
      startActiveObservation: vi.fn(),
      startObservation: vi.fn(),
      propagateAttributes: vi.fn(),
      getActiveTraceId: vi.fn(),
      getActiveToolSpansFn: () => new Map(),
      oauthSingleton: null,
      getContinuityRoot: vi.fn(),
      backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
      adoptQueryProfileAuthorityFn: adoptQueryProfileAuthority,
    });

    expect(command.options.sessionId).toBe('real-pi-runtime-id');
    expect(command.options.runtimeSessionId).toBe('real-pi-runtime-id');
    expect(command.options.runtimeKind).toBe('pi');
    expect(accepted).toBe(true);
    expect(handleQuery).toHaveBeenCalledTimes(1);
    expect(emitted).toEqual([]);
  });

  it('does not let a bot-prefixed raw query bypass contradictory runtime identity', () => {
    const command = buildBotQueryCommand({
      prompt: 'contradictory identity',
      conversationId: 'bot_telegram_chat_user',
      sessionId: 'real-pi-runtime-id',
      platform: 'telegram',
      vaultRoot: makeRoot(),
    });
    command.options.runtimeSessionId = null;
    const emitted: Array<Record<string, unknown>> = [];
    const handleQuery = vi.fn(() => Promise.resolve());

    const accepted = dispatchQueryCommand(command, {
      emitFn: (event: Record<string, unknown>) => emitted.push(event),
      handleQueryFn: handleQuery,
      logFn: vi.fn(),
      langfuseState: { sampleRate: -1 },
      getLangfuseSampleRateFn: () => 1,
      isLangfuseEnabledFn: () => false,
      getLangfuseProcessorFn: () => null,
      getLangfuseClientFn: () => null,
      startActiveObservation: vi.fn(),
      startObservation: vi.fn(),
      propagateAttributes: vi.fn(),
      getActiveTraceId: vi.fn(),
      getActiveToolSpansFn: () => new Map(),
      oauthSingleton: null,
      getContinuityRoot: vi.fn(),
      backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
      adoptQueryProfileAuthorityFn: adoptQueryProfileAuthority,
    });

    expect(accepted).toBe(false);
    expect(handleQuery).not.toHaveBeenCalled();
    expect(emitted).toEqual([
      expect.objectContaining({
        type: 'error',
        code: 'LEGACY_HISTORY_UNSAFE_PATH',
        recoverable: false,
      }),
    ]);
  });

  it('routes an authority-bound contradictory bot_ query onward as interactive chat work', () => {
    const conversationId = 'bot_telegram_authority_bound';
    const legacySdkSessionId = 'legacy-runtime-id';
    const databasePath = join(makeRoot(), 'orion.db');
    const command = buildBotQueryCommand({
      prompt: 'authority-bound contradiction',
      conversationId,
      sessionId: legacySdkSessionId,
      platform: 'telegram',
      vaultRoot: makeRoot(),
    });
    command.options.runtimeSessionId = null;
    Object.assign(command.options, {
      legacyHistoryFallback: {
        identityStatus: 'authoritative',
        conversationId,
        runtimeKind: 'pi',
        sdkSessionId: legacySdkSessionId,
        sessionId: legacySdkSessionId,
        runtimeSessionId: null,
        legacySdkSessionId: null,
        databasePath,
        databaseStatus: 'unavailable',
        turns: [],
      },
    });
    const emitted: Array<Record<string, unknown>> = [];
    const handleQuery = vi.fn(() => Promise.resolve());
    const env = { ORION_DB_PATH: '/tmp/previous-profile.db' };

    const accepted = dispatchQueryCommand(command, {
      emitFn: (event: Record<string, unknown>) => emitted.push(event),
      handleQueryFn: handleQuery,
      logFn: vi.fn(),
      langfuseState: { sampleRate: -1 },
      getLangfuseSampleRateFn: () => 1,
      isLangfuseEnabledFn: () => false,
      getLangfuseProcessorFn: () => null,
      getLangfuseClientFn: () => null,
      startActiveObservation: vi.fn(),
      startObservation: vi.fn(),
      propagateAttributes: vi.fn(),
      getActiveTraceId: vi.fn(),
      getActiveToolSpansFn: () => new Map(),
      oauthSingleton: null,
      getContinuityRoot: vi.fn(),
      backgroundRunPolicyUnavailableCode: 'BACKGROUND_UNAVAILABLE',
      adoptQueryProfileAuthorityFn: (options: Record<string, unknown>) =>
        adoptQueryProfileAuthority(options, env),
    });

    expect(accepted).toBe(true);
    expect(handleQuery).toHaveBeenCalledWith(command, expect.any(Object));
    expect(emitted).toEqual([]);
    expect(env.ORION_DB_PATH).toBe(databasePath);
  });

  it('harvests the real Pi runtime id from complete events, not the conversation-id compat field', () => {
    const source = readFileSync(
      join(process.cwd(), 'src-tauri/sidecar/bot/bot-service.mjs'),
      'utf8',
    );
    expect(source).toMatch(/sessionId:\s*event\.runtimeSessionId\s*\|\|\s*null/);
    expect(source).not.toMatch(/sessionId:\s*event\.sessionId\s*\|\|\s*null/);
  });
});

describe('runtimeSessionId rename (B7 — serialized compat retained)', () => {
  it('sessions carry runtimeSessionId; updateRuntimeSessionId sets it', () => {
    const manager = new SessionManager({
      getPairingFn: () => ({ runtimeEpoch: 'pi' }),
    });
    const session = manager.getOrCreate('telegram', 'chat1', 'user1');
    expect(session.runtimeSessionId).toBeNull();
    manager.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt-123');
    expect(manager.getOrCreate('telegram', 'chat1', 'user1').runtimeSessionId).toBe('rt-123');
  });

  it('Spec 7 (B4/M7): the in-memory compat alias is GONE; runtimeSessionId is the single name; the wire field persists', () => {
    const manager = new SessionManager({
      getPairingFn: () => ({ runtimeEpoch: 'pi' }),
    });
    const session = manager.getOrCreate('discord', 'chan1', 'user1');
    // The deprecated delegate + read-through alias were removed with the
    // persistence migration.
    expect((manager as { updateSdkSessionId?: unknown }).updateSdkSessionId).toBeUndefined();
    expect('sdkSessionId' in session).toBe(false);
    manager.updateRuntimeSessionId('discord', 'chan1', 'user1', 'runtime-1');
    expect(manager.getOrCreate('discord', 'chan1', 'user1').runtimeSessionId).toBe('runtime-1');
    // The SERIALIZED wire field keeps its name (M7 — blast-radius bound).
    const command = buildBotQueryCommand({
      prompt: 'hi',
      conversationId: 'bot_discord_chan1_user1',
      sessionId: 'runtime-1',
      platform: 'discord',
      // A real temp vault root (sibling rows' pattern) — omitting it falls
      // back to getOrionHome() (~/Orion), which does not exist on CI runners.
      vaultRoot: makeRoot(),
    });
    expect(command.options.sessionId).toBe('runtime-1');
  });
});
