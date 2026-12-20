/**
 * Spec 9 (Task 16 review) — the legacy Claude transcript reader.
 *
 * `run-pi-engine.mjs` seeded a converting legacy conversation ONLY from
 * `query/conversation-context.mjs`, a cache that `cleanupStaleFiles()` unlinks
 * at a 7-day mtime cutoff. Under Pi-only that made the cache the sole seed
 * input, so a legacy conversation untouched for a week converted with no
 * history. The durable record — the Claude JSONL under
 * `{appData}/sdk-sessions/`, which 75045c1a4 guarantees is never deleted — is
 * what this module reads.
 *
 * Real fs (temp ORION_APP_DATA_DIR): the reader must open and parse REAL
 * Claude-shaped JSONL, so the fixtures below mirror the record types an actual
 * transcript carries (verified against on-disk transcripts).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  realpathSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import * as legacyTranscriptReader from '../../../../src-tauri/sidecar/sessions/legacy-transcript-reader.mjs';
import {
  locateLegacyTranscript,
  parseLegacyTranscript,
  readLegacyTranscript,
} from '../../../../src-tauri/sidecar/sessions/legacy-transcript-reader.mjs';

let appData = '';
let savedAppData: string | undefined;

function writeTranscript(
  conversationId: string,
  sdkSessionId: string,
  entries: unknown[],
  { projectDir = '-Users-sid-Orion-vaults-uid' } = {},
) {
  const dir = join(appData, 'sdk-sessions', conversationId, 'projects', projectDir);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${sdkSessionId}.jsonl`);
  writeFileSync(path, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return path;
}

const userTurn = (text: string, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  isSidechain: false,
  userType: 'external',
  message: { role: 'user', content: [{ type: 'text', text }] },
  ...extra,
});

const assistantTurn = (blocks: unknown[], extra: Record<string, unknown> = {}) => ({
  type: 'assistant',
  isSidechain: false,
  userType: 'external',
  message: { role: 'assistant', content: blocks },
  ...extra,
});

beforeEach(() => {
  savedAppData = process.env.ORION_APP_DATA_DIR;
  appData = realpathSync(mkdtempSync(join(tmpdir(), 'orion-legacy-reader-')));
  process.env.ORION_APP_DATA_DIR = appData;
});

afterEach(() => {
  if (savedAppData === undefined) delete process.env.ORION_APP_DATA_DIR;
  else process.env.ORION_APP_DATA_DIR = savedAppData;
  rmSync(appData, { recursive: true, force: true });
});

describe('readLegacyTranscript — durable seed source (Spec 9)', () => {
  it('reads user + assistant turns out of a real-shaped Claude transcript', () => {
    writeTranscript('conv_a', 'sdk-1', [
      { type: 'queue-operation', operation: 'enqueue' },
      { type: 'progress', data: {} },
      userTurn('What is the plan?'),
      { type: 'file-history-snapshot', snapshot: {} },
      assistantTurn([{ type: 'text', text: 'The plan is three steps.' }]),
      { type: 'last-prompt', lastPrompt: 'What is the plan?' },
    ]);

    expect(readLegacyTranscript({ conversationId: 'conv_a' })).toEqual([
      { role: 'user', content: 'What is the plan?' },
      { role: 'assistant', content: 'The plan is three steps.' },
    ]);
  });

  it('accepts string content (the SDK writes both string and block-array forms)', () => {
    writeTranscript('conv_str', 'sdk-1', [
      { type: 'user', message: { role: 'user', content: 'plain string prompt' } },
      assistantTurn([{ type: 'text', text: 'ack' }]),
    ]);

    expect(readLegacyTranscript({ conversationId: 'conv_str' })).toEqual([
      { role: 'user', content: 'plain string prompt' },
      { role: 'assistant', content: 'ack' },
    ]);
  });

  it('drops thinking blocks, sidechain (subagent) entries, and isMeta injections', () => {
    writeTranscript('conv_b', 'sdk-1', [
      // A system-injected context blob — routinely tens of KB, never user speech.
      userTurn('<system-reminder>huge injected context</system-reminder>', { isMeta: true }),
      userTurn('real question'),
      assistantTurn([
        { type: 'thinking', thinking: 'internal reasoning that must not leak' },
        { type: 'text', text: 'real answer' },
      ]),
      // Subagent traffic belongs to a different conversation.
      assistantTurn([{ type: 'text', text: 'subagent chatter' }], { isSidechain: true }),
    ]);

    const turns = readLegacyTranscript({ conversationId: 'conv_b' });
    expect(turns).toEqual([
      { role: 'user', content: 'real question' },
      { role: 'assistant', content: 'real answer' },
    ]);
    expect(JSON.stringify(turns)).not.toContain('internal reasoning');
    expect(JSON.stringify(turns)).not.toContain('huge injected context');
  });

  it('summarizes tool use and flags errors from the matching tool_result', () => {
    writeTranscript('conv_c', 'sdk-1', [
      userTurn('run it'),
      assistantTurn([
        { type: 'text', text: 'Running.' },
        { type: 'tool_use', id: 'tu_1', name: 'Bash' },
      ]),
      // A user record carrying ONLY tool_result is a tool round-trip, not a
      // user turn — so the assistant's work stays one coalesced turn.
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: true }],
        },
      },
      assistantTurn([
        { type: 'text', text: 'That failed, retrying.' },
        { type: 'tool_use', id: 'tu_2', name: 'Write' },
      ]),
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_2', is_error: false }],
        },
      },
    ]);

    expect(readLegacyTranscript({ conversationId: 'conv_c' })).toEqual([
      { role: 'user', content: 'run it' },
      {
        role: 'assistant',
        content: 'Running.\nThat failed, retrying.',
        tools: [
          { name: 'Bash', isError: true },
          { name: 'Write', isError: false },
        ],
      },
    ]);
  });

  it('survives corrupt lines instead of losing the whole transcript', () => {
    const dir = join(appData, 'sdk-sessions', 'conv_d', 'projects', '-p');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'sdk-1.jsonl'),
      [
        JSON.stringify(userTurn('before the corruption')),
        '{"type":"assistant","message":{ TRUNCATED',
        JSON.stringify(assistantTurn([{ type: 'text', text: 'after the corruption' }])),
      ].join('\n') + '\n',
    );

    expect(readLegacyTranscript({ conversationId: 'conv_d' })).toEqual([
      { role: 'user', content: 'before the corruption' },
      { role: 'assistant', content: 'after the corruption' },
    ]);
  });

  it('returns null when there is no transcript, and never escapes the conversation dir', () => {
    expect(readLegacyTranscript({ conversationId: 'conv_missing' })).toBeNull();
    // Traversal-shaped ids are rejected before any fs access.
    expect(locateLegacyTranscript({ conversationId: '../../etc' })).toBeNull();
    expect(locateLegacyTranscript({ conversationId: 'conv_a', appDataDir: null })).toBeNull();
  });

  it('returns null for a transcript with no conversation-bearing records', () => {
    writeTranscript('conv_empty', 'sdk-1', [
      { type: 'queue-operation', operation: 'enqueue' },
      { type: 'last-prompt', lastPrompt: 'x' },
    ]);
    expect(readLegacyTranscript({ conversationId: 'conv_empty' })).toBeNull();
  });

  it('prefers the transcript named by legacySdkSessionId over the newest file', () => {
    // A conversation that ran under two cwds has one transcript per project
    // dir; the DB-recorded sdk session id disambiguates.
    writeTranscript('conv_e', 'sdk-old', [userTurn('from the recorded session')], {
      projectDir: '-project-one',
    });
    writeTranscript('conv_e', 'sdk-new', [userTurn('from a different cwd')], {
      projectDir: '-project-two',
    });

    expect(
      readLegacyTranscript({ conversationId: 'conv_e', legacySdkSessionId: 'sdk-old' }),
    ).toEqual([{ role: 'user', content: 'from the recorded session' }]);

    // An id with no matching file degrades to newest-wins rather than failing.
    const fallback = readLegacyTranscript({
      conversationId: 'conv_e',
      legacySdkSessionId: 'sdk-does-not-exist',
    });
    expect(fallback).toHaveLength(1);
  });

  it('caps the returned turns to the tail', () => {
    const entries: unknown[] = [];
    for (let i = 0; i < 60; i++) entries.push(userTurn(`q${i}`), assistantTurn([{ type: 'text', text: `a${i}` }]));
    writeTranscript('conv_f', 'sdk-1', entries);

    const turns = readLegacyTranscript({ conversationId: 'conv_f', maxTurns: 6 })!;
    expect(turns).toHaveLength(6);
    // The TAIL is what survives — the most recent exchange, not the oldest.
    expect(turns[turns.length - 1]).toEqual({ role: 'assistant', content: 'a59' });
  });

  it('reads the already-selected exact path without re-entering newest-file fallback', () => {
    const selectedPath = writeTranscript('conv_exact', 'sdk-selected', [
      userTurn('selected question'),
      assistantTurn([{ type: 'text', text: 'selected answer' }]),
    ], { projectDir: '-selected-project' });
    const unrelatedPath = writeTranscript('conv_exact', 'sdk-unrelated', [
      userTurn('newer unrelated question'),
      assistantTurn([{ type: 'text', text: 'newer unrelated answer' }]),
    ], { projectDir: '-unrelated-project' });
    const newer = new Date(Date.now() + 60_000);
    utimesSync(unrelatedPath, newer, newer);
    const sourceBefore = readFileSync(selectedPath);
    const exactReader = (
      legacyTranscriptReader as typeof legacyTranscriptReader & {
        readLegacyTranscriptAtExactPath?: (params: {
          path: string;
          maxTurns?: number;
        }) => unknown;
      }
    ).readLegacyTranscriptAtExactPath;

    expect(typeof exactReader).toBe('function');
    expect(exactReader!({ path: selectedPath, maxTurns: 20 })).toEqual([
      { role: 'user', content: 'selected question' },
      { role: 'assistant', content: 'selected answer' },
    ]);
    expect(readFileSync(selectedPath)).toEqual(sourceBefore);
  });
});

describe('parseLegacyTranscript', () => {
  it('returns an empty array for empty input', () => {
    expect(parseLegacyTranscript('')).toEqual([]);
    expect(parseLegacyTranscript('\n\n')).toEqual([]);
  });

  it('keeps an assistant turn that is tool-use only (no text)', () => {
    const text = [
      JSON.stringify(userTurn('do it')),
      JSON.stringify(assistantTurn([{ type: 'tool_use', id: 'tu_1', name: 'Read' }])),
    ].join('\n');
    expect(parseLegacyTranscript(text)).toEqual([
      { role: 'user', content: 'do it' },
      { role: 'assistant', content: '', tools: [{ name: 'Read', isError: false }] },
    ]);
  });

  it('bounds each parsed turn content and tool array before hashing or dispatch', () => {
    const toolBlocks = Array.from({ length: 100 }, (_, index) => ({
      type: 'tool_use',
      id: `tool-${index}`,
      name: index === 0 ? 'T'.repeat(500) : `Tool${index}`,
    }));
    const turns = parseLegacyTranscript(
      [
        JSON.stringify(userTurn(`\ufeff\t${'😀'.repeat(5_000)}\u00a0\n`)),
        JSON.stringify(
          assistantTurn([{ type: 'text', text: 'a'.repeat(5_000) }, ...toolBlocks]),
        ),
      ].join('\n'),
    );

    expect(turns).toHaveLength(2);
    expect(Array.from(turns[0].content)).toHaveLength(1501);
    expect(turns[0].content).toBe('😀'.repeat(1501));
    expect(turns[1].content).toHaveLength(1501);
    expect(turns[1].tools).toHaveLength(64);
    expect(turns[1].tools?.[0].name).toHaveLength(200);
  });

  it('never returns more than 20 turns even when a larger limit is requested', () => {
    const lines = Array.from({ length: 30 }, (_, index) =>
      JSON.stringify(
        index % 2 === 0
          ? userTurn(`question-${index}`)
          : assistantTurn([{ type: 'text', text: `answer-${index}` }]),
      ),
    );

    const turns = parseLegacyTranscript(lines.join('\n'), 100);

    expect(turns).toHaveLength(20);
    expect(turns[0].content).toBe('question-10');
  });
});
