/**
 * Spec 7 (B2 — Task 12) — legacy session bridge (mega-plan L1227-1261).
 *
 * `preparePiConversation` is the single legacy→Pi conversion seam. Matrix
 * (plan L1238): unknown-Pi, unknown-Claude, first conversion, idempotent
 * repeat, partial failure, retry. Global constraint L38: "A failed
 * legacy-session conversion must leave the original conversation readable
 * and must not silently start an empty chat" — on failure the legacy
 * transcript stays readable and NO empty runtime session is persisted.
 *
 * M8: background/child namespaced ids (cron_/autopilot_/subagent_) never
 * enter the bridge — they never had Claude SDK transcripts.
 *
 * Real fs (temp ORION_APP_DATA_DIR): the probe must open and validate the
 * REAL Pi session header — filename existence alone is insufficient.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { preparePiConversation } from '../../../../src-tauri/sidecar/sessions/legacy-session-bridge.mjs';
import { probePiSession } from '../../../../src-tauri/sidecar/engine/pi-session-manager.mjs';
import { PiSessionStaleError } from '../../../../src-tauri/sidecar/engine/pi-errors.mjs';

let appData = '';
let savedAppData: string | undefined;

function sessionDir(conversationId: string) {
  return join(appData, 'pi-sessions', conversationId);
}

/** Write a REAL Pi-shaped session file (header line + one entry). */
function writePiSession(conversationId: string, sessionId = 'pi-real-1') {
  const dir = sessionDir(conversationId);
  mkdirSync(dir, { recursive: true });
  const header = {
    type: 'session',
    version: 3,
    id: sessionId,
    timestamp: new Date().toISOString(),
    cwd: appData,
  };
  writeFileSync(
    join(dir, `${sessionId}.jsonl`),
    `${JSON.stringify(header)}\n${JSON.stringify({ type: 'message', id: 'e1' })}\n`,
  );
  return sessionId;
}

function hasNoSessionFiles(conversationId: string) {
  const dir = sessionDir(conversationId);
  if (!existsSync(dir)) return true;
  return readdirSync(dir).filter((f) => f.endsWith('.jsonl')).length === 0;
}

/** Write junk that LOOKS like a session file but carries no valid header. */
function writeInvalidSession(conversationId: string) {
  const dir = sessionDir(conversationId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'junk.jsonl'), 'not-a-session-header\n');
}

const LEGACY_TRANSCRIPT = [
  { role: 'user', content: 'What is the plan?' },
  { role: 'assistant', content: 'The plan is three steps.' },
];

function makeCreateSession(sessionId = 'pi-created-1') {
  return vi.fn(async ({ conversationId }: { conversationId: string }) => {
    writePiSession(conversationId, sessionId);
    return { runtimeSessionId: sessionId };
  });
}

beforeEach(() => {
  savedAppData = process.env.ORION_APP_DATA_DIR;
  appData = realpathSync(mkdtempSync(join(tmpdir(), 'orion-bridge-')));
  process.env.ORION_APP_DATA_DIR = appData;
});

afterEach(() => {
  if (savedAppData === undefined) delete process.env.ORION_APP_DATA_DIR;
  else process.env.ORION_APP_DATA_DIR = savedAppData;
  rmSync(appData, { recursive: true, force: true });
});

describe('probePiSession (real persistence validation)', () => {
  it('classifies a valid on-disk Pi session and returns the REAL header id', () => {
    writePiSession('conv_pi', 'pi-header-id-9');
    const probe = probePiSession({ conversationId: 'conv_pi' });
    expect(probe.valid).toBe(true);
    expect(probe.runtimeSessionId).toBe('pi-header-id-9');
  });

  it('filename existence alone is INSUFFICIENT — an invalid header throws PiSessionStaleError', () => {
    writeInvalidSession('conv_junk');
    expect(() => probePiSession({ conversationId: 'conv_junk' })).toThrow(PiSessionStaleError);
  });

  it('bot_ is an ordinary interactive id and its real Pi header remains probeable', () => {
    writePiSession('bot_telegram_c1_u1', 'pi-bot-runtime');
    expect(probePiSession({ conversationId: 'bot_telegram_c1_u1' })).toEqual({
      valid: true,
      runtimeSessionId: 'pi-bot-runtime',
      matchesCandidate: null,
    });
  });

  it('F9: the header read is BOUNDED — a >4KB first line with no newline is invalid persistence (stale)', () => {
    const dir = sessionDir('conv_bounded');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'huge.jsonl'), 'x'.repeat(64 * 1024));
    expect(() => probePiSession({ conversationId: 'conv_bounded' })).toThrow(
      PiSessionStaleError,
    );
  });

  it('no session files → valid:false, no throw', () => {
    const probe = probePiSession({ conversationId: 'conv_none' });
    expect(probe.valid).toBe(false);
    expect(probe.runtimeSessionId).toBeNull();
  });

  it('reports candidate mismatch without discarding the real id', () => {
    writePiSession('conv_mismatch', 'pi-actual');
    const probe = probePiSession({
      conversationId: 'conv_mismatch',
      candidateSessionId: 'pi-stale-db-value',
    });
    expect(probe.valid).toBe(true);
    expect(probe.runtimeSessionId).toBe('pi-actual');
    expect(probe.matchesCandidate).toBe(false);
  });
});

describe('preparePiConversation — the 6-row matrix', () => {
  it('unknown-Pi: valid Pi persistence resumes directly (no conversion, createSession untouched)', async () => {
    writePiSession('conv_unknown_pi', 'pi-live-3');
    const createSession = makeCreateSession();
    const result = await preparePiConversation({
      conversationId: 'conv_unknown_pi',
      runtimeKind: 'unknown',
      createSession,
    });
    expect(result.action).toBe('resume');
    expect(result.runtimeKind).toBe('pi');
    expect(result.runtimeSessionId).toBe('pi-live-3');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('unknown-Claude: SDK-only row enters transcript import (first conversion → legacy kind)', async () => {
    const createSession = makeCreateSession('pi-first-conv');
    const result = await preparePiConversation({
      conversationId: 'conv_unknown_claude',
      runtimeKind: 'unknown',
      legacySdkSessionId: 'sdk-legacy-77',
      transcript: LEGACY_TRANSCRIPT,
      createSession,
    });
    expect(result.action).toBe('converted');
    expect(result.runtimeKind).toBe('legacy');
    expect(result.runtimeSessionId).toBe('pi-first-conv');
    expect(result.legacySdkSessionId).toBe('sdk-legacy-77');
    // The DB-visible transcript is the seeding source (OQ-1) — threaded to
    // createSession as conversationHistory for the host's preamble path.
    expect(createSession).toHaveBeenCalledTimes(1);
    const arg = createSession.mock.calls[0][0] as {
      conversationId: string;
      conversationHistory?: unknown;
    };
    expect(arg.conversationId).toBe('conv_unknown_claude');
    expect(arg.conversationHistory).toEqual(LEGACY_TRANSCRIPT);
  });

  it('idempotent repeat: a converted (legacy) row with valid persistence resumes — no re-seed', async () => {
    writePiSession('conv_repeat', 'pi-converted-1');
    const createSession = makeCreateSession();
    const result = await preparePiConversation({
      conversationId: 'conv_repeat',
      runtimeKind: 'legacy',
      runtimeSessionId: 'pi-converted-1',
      legacySdkSessionId: 'sdk-legacy-1',
      transcript: LEGACY_TRANSCRIPT,
      createSession,
    });
    expect(result.action).toBe('resume');
    expect(result.runtimeKind).toBe('legacy');
    expect(result.runtimeSessionId).toBe('pi-converted-1');
    expect(result.legacySdkSessionId).toBe('sdk-legacy-1');
    expect(createSession).not.toHaveBeenCalled();
  });

  it('partial failure: createSession throws → legacy transcript stays readable, NO empty runtime session persisted', async () => {
    const transcriptCopy = JSON.parse(JSON.stringify(LEGACY_TRANSCRIPT));
    const failing = vi.fn(async () => {
      // Simulate a partial write before the failure.
      mkdirSync(sessionDir('conv_fail'), { recursive: true });
      writeFileSync(join(sessionDir('conv_fail'), 'partial.jsonl'), 'partial');
      throw new Error('provider unavailable mid-conversion');
    });

    await expect(
      preparePiConversation({
        conversationId: 'conv_fail',
        runtimeKind: 'unknown',
        legacySdkSessionId: 'sdk-legacy-2',
        transcript: transcriptCopy,
        createSession: failing,
      }),
    ).rejects.toThrow('provider unavailable mid-conversion');

    // No empty/partial runtime session is persisted…
    expect(
      existsSync(sessionDir('conv_fail')) && readdirSync(sessionDir('conv_fail')).length > 0,
    ).toBe(false);
    // …and the legacy transcript input is untouched (still readable).
    expect(transcriptCopy).toEqual(LEGACY_TRANSCRIPT);
  });

  it('F10 (re-verify FIX-1): cleanup is SNAPSHOT-scoped — snapshot-time files survive; everything the attempt window created is removed (retry-reconversion wins)', async () => {
    // Pre-existing NON-session files (snapshot members) must survive the
    // cleanup untouched; every file created during the failed attempt
    // window — junk AND flushed sessions — is removed so the retry
    // reconverts. The mid-window concurrent-sibling write is an accepted
    // residual race, narrowed in production by the host's per-conversation
    // dispatch lock (real dispatches serialize).
    mkdirSync(sessionDir('conv_race'), { recursive: true });
    writeFileSync(join(sessionDir('conv_race'), 'notes.txt'), 'snapshot-member');
    const failing = vi.fn(async () => {
      writeFileSync(join(sessionDir('conv_race'), 'partial.jsonl'), 'partial-junk');
      writePiSession('conv_race', 'pi-mid-window');
      throw new Error('conversion dispatch failed mid-race');
    });
    await expect(
      preparePiConversation({
        conversationId: 'conv_race',
        runtimeKind: 'unknown',
        legacySdkSessionId: 'sdk-legacy-race',
        transcript: LEGACY_TRANSCRIPT,
        createSession: failing,
      }),
    ).rejects.toThrow('mid-race');
    const remaining = readdirSync(sessionDir('conv_race'));
    expect(remaining).toContain('notes.txt');
    expect(remaining).not.toContain('partial.jsonl');
    expect(remaining).not.toContain('pi-mid-window.jsonl');
  });

  it('RE-VERIFY FIX-1: a failure AFTER the SDK flushed the attempt session leaves NO attempt file — the retry RECONVERTS and re-seeds the preamble', async () => {
    // The Pi SDK flushes header+entries on the first assistant append —
    // including errored turns. The attempt's own flushed session must NOT
    // survive the failure, or the retry would resume the partial session
    // (hasSessionFiles=true) and silently skip the preamble seeding.
    const failingAfterFlush = vi.fn(async () => {
      writePiSession('conv_flush', 'pi-flushed-partial');
      throw new Error('provider failed after first flush');
    });
    await expect(
      preparePiConversation({
        conversationId: 'conv_flush',
        runtimeKind: 'unknown',
        legacySdkSessionId: 'sdk-legacy-flush',
        transcript: LEGACY_TRANSCRIPT,
        createSession: failingAfterFlush,
      }),
    ).rejects.toThrow('after first flush');
    // No attempt file survives (snapshot-scoped cleanup)…
    expect(hasNoSessionFiles('conv_flush')).toBe(true);

    // …so the retry RE-ENTERS conversion and re-seeds the preamble.
    const retry = vi.fn(async ({ conversationId, conversationHistory }: any) => {
      expect(conversationHistory).toEqual(LEGACY_TRANSCRIPT);
      writePiSession(conversationId, 'pi-retry-reconverted');
      return { runtimeSessionId: 'pi-retry-reconverted' };
    });
    const result = await preparePiConversation({
      conversationId: 'conv_flush',
      runtimeKind: 'unknown',
      legacySdkSessionId: 'sdk-legacy-flush',
      transcript: LEGACY_TRANSCRIPT,
      createSession: retry,
    });
    expect(retry).toHaveBeenCalledTimes(1);
    expect(result.action).toBe('converted');
    expect(result.runtimeSessionId).toBe('pi-retry-reconverted');
  });

  it('retry after failure: succeeds cleanly on the recovered state', async () => {
    const failing = vi.fn(async () => {
      mkdirSync(sessionDir('conv_retry'), { recursive: true });
      writeFileSync(join(sessionDir('conv_retry'), 'partial.jsonl'), 'partial');
      throw new Error('transient failure');
    });
    await expect(
      preparePiConversation({
        conversationId: 'conv_retry',
        runtimeKind: 'unknown',
        legacySdkSessionId: 'sdk-legacy-3',
        transcript: LEGACY_TRANSCRIPT,
        createSession: failing,
      }),
    ).rejects.toThrow('transient failure');

    const createSession = makeCreateSession('pi-retry-ok');
    const result = await preparePiConversation({
      conversationId: 'conv_retry',
      runtimeKind: 'unknown',
      legacySdkSessionId: 'sdk-legacy-3',
      transcript: LEGACY_TRANSCRIPT,
      createSession,
    });
    expect(result.action).toBe('converted');
    expect(result.runtimeSessionId).toBe('pi-retry-ok');
    // The recovered session is REAL — probe validates the header.
    expect(probePiSession({ conversationId: 'conv_retry' }).runtimeSessionId).toBe('pi-retry-ok');
  });

  it('fresh unknown row (no persistence, no legacy inputs): nothing to convert — no createSession call', async () => {
    const createSession = makeCreateSession();
    const result = await preparePiConversation({
      conversationId: 'conv_fresh',
      runtimeKind: 'unknown',
      createSession,
    });
    expect(result.action).toBe('fresh');
    expect(result.runtimeSessionId).toBeNull();
    expect(createSession).not.toHaveBeenCalled();
  });
});

describe('preparePiConversation — namespace defense (M8)', () => {
  for (const id of ['cron_job1', 'autopilot_dispatch1', 'subagent_tool1']) {
    it(`rejects ${id} — background/child ids never enter the bridge`, async () => {
      await expect(
        preparePiConversation({
          conversationId: id,
          runtimeKind: 'unknown',
          createSession: makeCreateSession(),
        }),
      ).rejects.toThrow(/never enter the legacy bridge/i);
    });
  }

  it('does not infer bot provenance from a caller-controlled bot_ prefix', async () => {
    const createSession = makeCreateSession('pi-bot-converted');
    const result = await preparePiConversation({
      conversationId: 'bot_telegram_c1_u1',
      runtimeKind: 'unknown',
      legacySdkSessionId: 'sdk-bot-legacy',
      transcript: LEGACY_TRANSCRIPT,
      createSession,
    });

    expect(result).toMatchObject({
      action: 'converted',
      runtimeKind: 'legacy',
      runtimeSessionId: 'pi-bot-converted',
      legacySdkSessionId: 'sdk-bot-legacy',
    });
    expect(createSession).toHaveBeenCalledWith({
      conversationId: 'bot_telegram_c1_u1',
      conversationHistory: LEGACY_TRANSCRIPT,
    });
  });
});

describe('conversion output feeds the host preamble path (M5)', () => {
  it('threads the DB-visible transcript as conversationHistory (never the raw JSONL)', async () => {
    const createSession = vi.fn(async ({ conversationId, conversationHistory }: any) => {
      // The host renders this via buildCrossEngineContext (capped preamble);
      // the bridge itself performs NO rendering and NO JSONL parsing.
      expect(Array.isArray(conversationHistory)).toBe(true);
      expect(conversationHistory[0]).toEqual(LEGACY_TRANSCRIPT[0]);
      writePiSession(conversationId, 'pi-seeded');
      return { runtimeSessionId: 'pi-seeded' };
    });
    const result = await preparePiConversation({
      conversationId: 'conv_seed',
      runtimeKind: 'unknown',
      legacySdkSessionId: 'sdk-legacy-9',
      transcript: LEGACY_TRANSCRIPT,
      createSession,
    });
    expect(result.action).toBe('converted');
    expect(createSession).toHaveBeenCalledTimes(1);
  });
});
