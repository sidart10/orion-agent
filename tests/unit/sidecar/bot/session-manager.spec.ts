/**
 * SessionManager Unit Tests
 *
 * Maps bot conversations to SDK conversationId values.
 * In-memory only — sessions are ephemeral.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  mkdirSync,
  mkdtempSync,
  opendirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionManager } from '../../../../src-tauri/sidecar/bot/session-manager.mjs';

function writeLegacyBotTranscript(
  appDataDir: string,
  conversationId: string,
  legacySdkSessionId: string,
  projectDir = '-Users-sid-Orion',
) {
  const dir = join(appDataDir, 'sdk-sessions', conversationId, 'projects', projectDir);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${legacySdkSessionId}.jsonl`),
    `${JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: 'historic bot turn' }] },
    })}\n`,
  );
}

function pairing(runtimeEpoch?: 'pi') {
  return {
    id: 'bpair_test',
    platform: 'telegram',
    platformUserId: 'user7',
    platformUsername: 'test',
    platformChatId: 'chat42',
    confirmedAt: 1,
    ...(runtimeEpoch ? { runtimeEpoch } : {}),
  };
}

function dirCallCount(spy: ReturnType<typeof vi.spyOn>, path: string) {
  return spy.mock.contexts.filter(
    (context: unknown) => String((context as { path?: string })?.path) === path,
  ).length;
}

describe('SessionManager', () => {
  let sm: InstanceType<typeof SessionManager>;

  beforeEach(() => {
    vi.useFakeTimers();
    sm = new SessionManager({ getPairingFn: () => pairing('pi') });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  // ─── getOrCreate() ────────────────────────────────────────────

  describe('getOrCreate()', () => {
    it('recovers an exact historical Claude bot identity after process restart', () => {
      const appDataDir = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bot-legacy-')));
      const conversationId = 'bot_telegram_chat42_user7';
      writeLegacyBotTranscript(appDataDir, conversationId, 'sdk-historic-bot');
      try {
        const restarted = new SessionManager({
          appDataDir,
          getPairingFn: () => pairing(),
          probePiSessionFn: () => ({
            valid: false,
            runtimeSessionId: null,
            matchesCandidate: null,
          }),
        });

        const session = restarted.getOrCreate('telegram', 'chat42', 'user7');

        expect(session).toMatchObject({
          conversationId,
          runtimeKind: 'legacy',
          runtimeSessionId: null,
          legacySdkSessionId: 'sdk-historic-bot',
        });
      } finally {
        rmSync(appDataDir, { recursive: true, force: true });
      }
    });

    it('recovers the exact persisted Pi runtime identity before considering legacy files', () => {
      const probePiSessionFn = vi.fn(() => ({
        valid: true,
        runtimeSessionId: 'pi-persisted-bot',
        matchesCandidate: null,
      }));
      const getPairingFn = vi.fn(() => {
        throw new Error('pairing provenance must not run after a valid Pi probe');
      });
      const restarted = new SessionManager({
        getPairingFn,
        probePiSessionFn,
      });

      const session = restarted.getOrCreate('discord', 'channel9', 'user2');

      expect(probePiSessionFn).toHaveBeenCalledWith({
        conversationId: 'bot_discord_channel9_user2',
      });
      expect(getPairingFn).not.toHaveBeenCalled();
      expect(session).toMatchObject({
        runtimeKind: 'pi',
        runtimeSessionId: 'pi-persisted-bot',
        legacySdkSessionId: null,
      });
    });

    it('fails closed when the exact historical bot directory contains multiple SDK identities', () => {
      const appDataDir = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bot-ambiguous-')));
      const conversationId = 'bot_telegram_chat42_user7';
      writeLegacyBotTranscript(appDataDir, conversationId, 'sdk-historic-a', '-project-a');
      writeLegacyBotTranscript(appDataDir, conversationId, 'sdk-historic-b', '-project-b');
      try {
        const restarted = new SessionManager({
          appDataDir,
          getPairingFn: () => pairing(),
          probePiSessionFn: () => ({
            valid: false,
            runtimeSessionId: null,
            matchesCandidate: null,
          }),
        });

        expect(() => restarted.getOrCreate('telegram', 'chat42', 'user7')).toThrow(
          /ambiguous historical bot session/i,
        );
      } finally {
        rmSync(appDataDir, { recursive: true, force: true });
      }
    });

    it('fails closed for a legacy-possible pairing when its exact historical directory is missing', () => {
      const appDataDir = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bot-missing-')));
      try {
        const restarted = new SessionManager({
          appDataDir,
          getPairingFn: () => pairing(),
          probePiSessionFn: () => ({
            valid: false,
            runtimeSessionId: null,
            matchesCandidate: null,
          }),
        });

        expect(() => restarted.getOrCreate('telegram', 'chat42', 'user7')).toThrow(
          /historical bot session is unavailable/i,
        );
      } finally {
        rmSync(appDataDir, { recursive: true, force: true });
      }
    });

    it('allows an explicitly Pi-era pairing to start fresh when no historical directory exists', () => {
      const appDataDir = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bot-pi-era-')));
      try {
        const restarted = new SessionManager({
          appDataDir,
          getPairingFn: () => pairing('pi'),
          probePiSessionFn: () => ({
            valid: false,
            runtimeSessionId: null,
            matchesCandidate: null,
          }),
        });

        expect(restarted.getOrCreate('telegram', 'chat42', 'user7')).toMatchObject({
          runtimeKind: 'pi',
          runtimeSessionId: null,
          legacySdkSessionId: null,
        });
      } finally {
        rmSync(appDataDir, { recursive: true, force: true });
      }
    });

    it('fails closed for a legacy-possible pairing when app data is missing', () => {
      const restarted = new SessionManager({
        appDataDir: null,
        getPairingFn: () => pairing(),
        probePiSessionFn: () => ({
          valid: false,
          runtimeSessionId: null,
          matchesCandidate: null,
        }),
      });

      expect(() => restarted.getOrCreate('telegram', 'chat42', 'user7')).toThrow(
        /historical bot session is unavailable/i,
      );
    });

    it('fails closed for a legacy-possible pairing when the app-data path is corrupted', () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bot-corrupt-')));
      const corruptAppData = join(root, 'not-a-directory');
      writeFileSync(corruptAppData, 'corrupt');
      try {
        const restarted = new SessionManager({
          appDataDir: corruptAppData,
          getPairingFn: () => pairing(),
          probePiSessionFn: () => ({
            valid: false,
            runtimeSessionId: null,
            matchesCandidate: null,
          }),
        });

        expect(() => restarted.getOrCreate('telegram', 'chat42', 'user7')).toThrow(
          /historical bot session is unavailable/i,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it('stops project discovery at N+1 and closes the root directory descriptor', () => {
      const appDataDir = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bot-project-cap-')));
      const projectsRoot = join(
        appDataDir,
        'sdk-sessions',
        'bot_telegram_chat42_user7',
        'projects',
      );
      for (let index = 0; index < 65; index++) {
        mkdirSync(join(projectsRoot, `project-${String(index).padStart(2, '0')}`), {
          recursive: true,
        });
      }
      const prototypeProbe = opendirSync(projectsRoot);
      const dirPrototype = Object.getPrototypeOf(prototypeProbe);
      prototypeProbe.closeSync();
      const readSpy = vi.spyOn(dirPrototype, 'readSync');
      const closeSpy = vi.spyOn(dirPrototype, 'closeSync');
      try {
        const restarted = new SessionManager({
          appDataDir,
          getPairingFn: () => pairing(),
          probePiSessionFn: () => ({ valid: false, runtimeSessionId: null }),
        });

        expect(() => restarted.getOrCreate('telegram', 'chat42', 'user7')).toThrow(
          /project limit/i,
        );
        expect(dirCallCount(readSpy, projectsRoot)).toBe(65);
        expect(dirCallCount(closeSpy, projectsRoot)).toBe(1);
      } finally {
        readSpy.mockRestore();
        closeSpy.mockRestore();
        rmSync(appDataDir, { recursive: true, force: true });
      }
    });

    it('stops transcript entry discovery at N+1 and closes nested and root descriptors', () => {
      const appDataDir = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bot-entry-cap-')));
      const projectsRoot = join(
        appDataDir,
        'sdk-sessions',
        'bot_telegram_chat42_user7',
        'projects',
      );
      const projectRoot = join(projectsRoot, 'project-a');
      mkdirSync(projectRoot, { recursive: true });
      for (let index = 0; index < 513; index++) {
        writeFileSync(join(projectRoot, `entry-${String(index).padStart(3, '0')}.txt`), 'x');
      }
      const prototypeProbe = opendirSync(projectsRoot);
      const dirPrototype = Object.getPrototypeOf(prototypeProbe);
      prototypeProbe.closeSync();
      const readSpy = vi.spyOn(dirPrototype, 'readSync');
      const closeSpy = vi.spyOn(dirPrototype, 'closeSync');
      try {
        const restarted = new SessionManager({
          appDataDir,
          getPairingFn: () => pairing(),
          probePiSessionFn: () => ({ valid: false, runtimeSessionId: null }),
        });

        expect(() => restarted.getOrCreate('telegram', 'chat42', 'user7')).toThrow(
          /entry limit/i,
        );
        expect(dirCallCount(readSpy, projectRoot)).toBe(513);
        expect(dirCallCount(closeSpy, projectRoot)).toBe(1);
        expect(dirCallCount(closeSpy, projectsRoot)).toBe(1);
      } finally {
        readSpy.mockRestore();
        closeSpy.mockRestore();
        rmSync(appDataDir, { recursive: true, force: true });
      }
    });

    it('creates session with correct conversationId format: bot_{platform}_{chatId}_{userId}', () => {
      const session = sm.getOrCreate('telegram', 'chat42', 'user7');
      expect(session.conversationId).toBe('bot_telegram_chat42_user7');
    });

    it('returns session with messageCount of 1 on first call', () => {
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.messageCount).toBe(1);
    });

    it('second getOrCreate() increments messageCount', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.messageCount).toBe(2);
    });

    it('returns same session object for same key', () => {
      const s1 = sm.getOrCreate('telegram', 'chat1', 'user1');
      const s2 = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(s1).toBe(s2); // same reference
    });

    it('creates separate sessions for different users', () => {
      const s1 = sm.getOrCreate('telegram', 'chat1', 'userA');
      const s2 = sm.getOrCreate('telegram', 'chat1', 'userB');
      expect(s1.conversationId).not.toBe(s2.conversationId);
    });

    it('creates separate sessions for different chats', () => {
      const s1 = sm.getOrCreate('telegram', 'chat1', 'user1');
      const s2 = sm.getOrCreate('telegram', 'chat2', 'user1');
      expect(s1.conversationId).not.toBe(s2.conversationId);
    });

    it('creates separate sessions for different platforms', () => {
      const s1 = sm.getOrCreate('telegram', 'chat1', 'user1');
      const s2 = sm.getOrCreate('discord', 'chat1', 'user1');
      expect(s1.conversationId).toBe('bot_telegram_chat1_user1');
      expect(s2.conversationId).toBe('bot_discord_chat1_user1');
    });

    it('new sessions have runtimeSessionId as null (Spec 7: the compat alias is gone)', () => {
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.runtimeSessionId).toBeNull();
      expect('sdkSessionId' in session).toBe(false);
    });

    it('sets createdAt on first call', () => {
      const now = Date.now();
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.createdAt).toBe(now);
    });

    it('updates lastMessageAt on each call', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      vi.advanceTimersByTime(5000);
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.lastMessageAt).toBe(Date.now());
    });
  });

  // ─── reset() ──────────────────────────────────────────────────

  describe('reset()', () => {
    it('creates new session with different conversationId (includes timestamp)', () => {
      const original = sm.getOrCreate('telegram', 'chat1', 'user1');
      const originalId = original.conversationId;

      vi.advanceTimersByTime(1000);
      const resetSession = sm.reset('telegram', 'chat1', 'user1');

      expect(resetSession.conversationId).not.toBe(originalId);
      expect(resetSession.conversationId).toMatch(
        /^bot_telegram_chat1_user1_\d+$/
      );
    });

    it('after reset, getOrCreate returns messageCount of 1', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      sm.getOrCreate('telegram', 'chat1', 'user1');
      // messageCount is now 2

      sm.reset('telegram', 'chat1', 'user1');
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      // reset sets messageCount to 0, then getOrCreate increments to 1
      expect(session.messageCount).toBe(1);
    });

    it('reset clears runtimeSessionId', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      sm.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt_abc');
      sm.reset('telegram', 'chat1', 'user1');
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.runtimeSessionId).toBeNull();
    });

    it('reset returns a session with messageCount 0', () => {
      const resetSession = sm.reset('telegram', 'chat1', 'user1');
      expect(resetSession.messageCount).toBe(0);
    });

    it('/new remains an explicit fresh reset for a legacy-possible pairing', () => {
      const restarted = new SessionManager({
        appDataDir: null,
        getPairingFn: () => pairing(),
        probePiSessionFn: () => ({ valid: false, runtimeSessionId: null }),
      });

      const reset = restarted.reset('telegram', 'chat42', 'user7');
      const session = restarted.getOrCreate('telegram', 'chat42', 'user7');

      expect(session).toBe(reset);
      expect(session).toMatchObject({
        runtimeKind: 'pi',
        runtimeSessionId: null,
        legacySdkSessionId: null,
      });
    });
  });

  // ─── updateRuntimeSessionId() (Spec 7: the deprecated updateSdkSessionId
  //     delegate + read-through alias were removed with the persistence
  //     migration; same behavioral rows, canonical name) ───────────

  describe('updateRuntimeSessionId()', () => {
    it('stores the runtime session ID', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      sm.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt_session_42');
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.runtimeSessionId).toBe('rt_session_42');
    });

    it('the deprecated updateSdkSessionId delegate is gone', () => {
      expect((sm as { updateSdkSessionId?: unknown }).updateSdkSessionId).toBeUndefined();
    });

    it('is a no-op for non-existent sessions', () => {
      expect(() => {
        sm.updateRuntimeSessionId('telegram', 'nonexistent', 'nope', 'rt_abc');
      }).not.toThrow();
    });

    it('overwrites previous runtime session ID', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      sm.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt_old');
      sm.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt_new');
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.runtimeSessionId).toBe('rt_new');
    });

    it('survives across getOrCreate calls (same session)', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      sm.updateRuntimeSessionId('telegram', 'chat1', 'user1', 'rt_persist');
      const session = sm.getOrCreate('telegram', 'chat1', 'user1');
      expect(session.runtimeSessionId).toBe('rt_persist');
      expect(session.messageCount).toBe(2);
    });
  });

  // ─── listRecent() ────────────────────────────────────────────

  describe('listRecent()', () => {
    it('returns sessions sorted by lastMessageAt descending', () => {
      sm.getOrCreate('telegram', 'chatA', 'user1');
      vi.advanceTimersByTime(1000);
      sm.getOrCreate('telegram', 'chatB', 'user1');
      vi.advanceTimersByTime(1000);
      sm.getOrCreate('telegram', 'chatC', 'user1');

      const recent = sm.listRecent('telegram', 'user1');
      expect(recent.length).toBe(3);
      expect(recent[0].conversationId).toBe('bot_telegram_chatC_user1');
      expect(recent[1].conversationId).toBe('bot_telegram_chatB_user1');
      expect(recent[2].conversationId).toBe('bot_telegram_chatA_user1');
    });

    it('respects limit parameter', () => {
      sm.getOrCreate('telegram', 'chatA', 'user1');
      vi.advanceTimersByTime(1000);
      sm.getOrCreate('telegram', 'chatB', 'user1');
      vi.advanceTimersByTime(1000);
      sm.getOrCreate('telegram', 'chatC', 'user1');

      const recent = sm.listRecent('telegram', 'user1', 2);
      expect(recent.length).toBe(2);
    });

    it('defaults to limit of 5', () => {
      for (let i = 0; i < 8; i++) {
        sm.getOrCreate('telegram', `chat${i}`, 'user1');
        vi.advanceTimersByTime(100);
      }

      const recent = sm.listRecent('telegram', 'user1');
      expect(recent.length).toBe(5);
    });

    it('returns empty array when no sessions exist', () => {
      expect(sm.listRecent('telegram', 'user1')).toEqual([]);
    });

    it('filters by platform and userId only', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      sm.getOrCreate('discord', 'chat1', 'user1');
      sm.getOrCreate('telegram', 'chat1', 'user2');

      const recent = sm.listRecent('telegram', 'user1');
      expect(recent.length).toBe(1);
      expect(recent[0].conversationId).toBe('bot_telegram_chat1_user1');
    });

    it('includes reset sessions for the same user', () => {
      sm.getOrCreate('telegram', 'chat1', 'user1');
      sm.reset('telegram', 'chat1', 'user1');
      // After reset, key is the same but session is new

      const recent = sm.listRecent('telegram', 'user1');
      // The reset replaces the session at the same key, so still 1
      expect(recent.length).toBe(1);
    });
  });
});
