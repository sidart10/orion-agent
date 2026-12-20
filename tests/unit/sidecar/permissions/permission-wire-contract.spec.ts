/**
 * Permission wire contract — sidecar side (#587 Phase A, user story 35).
 *
 * The fixtures under `tests/fixtures/permission-wire/` are asserted from BOTH
 * sides of the Node ⇄ Rust boundary. This spec proves the shapes the sidecar
 * EMITS (permissionRequest) and ACCEPTS (permissionResponse / prepare /
 * abort / commit). The Rust twin is `src-tauri/tests/permission_wire_contract.rs`.
 *
 * If a field is added, renamed, or retyped on one side without the other,
 * one of the two suites fails — that is the point.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
  debugLog: vi.fn(),
}));

import { buildPermissionRequestEvent } from '../../../../src-tauri/sidecar/permissions/permission-request-event.mjs';
import {
  abortPermissionResponse,
  cleanupPending,
  handlePermissionResponse,
  preparePermissionResponse,
  waitForPermissionResponse,
} from '../../../../src-tauri/sidecar/permissions/pending.mjs';
import { OFFERED_PATH_SCOPES } from '../../../../src-tauri/sidecar/engine/pi-sandbox/canonical-path-policy.mjs';
import { computeRuleGeneration } from '../../../../src-tauri/sidecar/permissions/run-policy-context.mjs';

const FIXTURE_DIR = join(process.cwd(), 'tests', 'fixtures', 'permission-wire');

function fixture<T = Record<string, unknown>>(name: string): T {
  return JSON.parse(readFileSync(join(FIXTURE_DIR, name), 'utf8')) as T;
}

describe('permission wire contract — emitted permissionRequest', () => {
  it('builds the exact correlated event shape Rust deserializes', () => {
    expect(
      buildPermissionRequestEvent({
        id: 'req-1',
        requestId: 'perm-1',
        toolId: 'toolu_01',
        toolName: 'mcp__slack__send_message',
        input: { channel: 'general' },
        dangerLevel: 'medium',
        dangerPatterns: [],
        conversationId: 'conv-1',
        projectPath: '/workspace/project',
        accessMode: 'sandboxed',
      }),
    ).toEqual(fixture('permission-request.event.json'));
  });

  // #587 Phase C (D2): local-filesystem prompts name every obligation and the
  // scopes the runtime OFFERS (Phase C2: once + project + global).
  it('builds the exact path-obligation event shape', () => {
    expect(
      buildPermissionRequestEvent({
        id: 'req-3',
        requestId: 'perm-3',
        toolId: 'toolu_03',
        toolName: 'pi-sandbox-write',
        input: { filePath: '/Users/me/Pictures/out.png', reason: 'path outside the Sandboxed access roots' },
        dangerLevel: 'medium',
        dangerPatterns: [],
        conversationId: 'conv-3',
        projectPath: '/workspace/project',
        accessMode: 'sandboxed',
        resourceObligations: [
          {
            capability: 'write',
            presentedPath: '/Users/me/Pictures/out.png',
            resolvedPath: '/Users/me/Pictures/out.png',
            kind: 'file',
            scopes: ['once', 'project', 'global'],
            targets: ['file', 'directory'],
          },
        ],
      }),
    ).toEqual(fixture('permission-request.path-obligation.event.json'));
  });

  it('builds the exact uncorrelated / conversation-less event shape (nulls, never undefined)', () => {
    expect(
      buildPermissionRequestEvent({
        id: 'req-2',
        requestId: 'perm-2',
        toolName: 'bash',
        input: { command: 'ls' },
        dangerLevel: 'low',
        dangerPatterns: [],
        conversationId: undefined,
        projectPath: undefined,
        accessMode: 'unrestricted',
      }),
    ).toEqual(fixture('permission-request.null-conversation.event.json'));
  });
});

describe('permission wire contract — accepted Rust commands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(() => {
    cleanupPending();
  });

  it('no command fixture carries the never-produced `decision` field', () => {
    const commandFixtures = readdirSync(FIXTURE_DIR).filter((name) => name.endsWith('.command.json'));
    expect(commandFixtures.length).toBeGreaterThanOrEqual(5);
    for (const name of commandFixtures) {
      expect(Object.keys(fixture(name))).not.toContain('decision');
    }
  });

  // The pending registry is a process singleton that remembers completed ids,
  // so each test rebinds the fixture's `requestId` to a unique waiter. The
  // fixture proves the SHAPE; the id is bookkeeping.
  function withRequestId<T extends { requestId: string }>(payload: T, requestId: string): T {
    return { ...payload, requestId };
  }

  it('permissionResponse allow fixture resolves the waiter as allowed', async () => {
    const response = withRequestId(
      fixture<{ requestId: string }>('permission-response.allow.command.json'),
      'wire-allow',
    );
    const waiter = waitForPermissionResponse(response.requestId, { ownerRequestId: 'query-1' });

    expect(handlePermissionResponse(response)).toBe(true);
    await expect(waiter).resolves.toMatchObject({ allowed: true });
  });

  it('permissionResponse deny fixture resolves the waiter as denied with the message', async () => {
    const response = withRequestId(
      fixture<{ requestId: string }>('permission-response.deny.command.json'),
      'wire-deny',
    );
    const waiter = waitForPermissionResponse(response.requestId, { ownerRequestId: 'query-1' });

    expect(handlePermissionResponse(response)).toBe(true);
    await expect(waiter).resolves.toMatchObject({ allowed: false, message: 'User denied' });
  });

  it('permissionPrepare → permissionCommit consumes the waiter only with the issued token', async () => {
    const prepare = withRequestId(
      fixture<{ requestId: string }>('permission-prepare.command.json'),
      'wire-commit',
    );
    const commit = withRequestId(
      fixture<{ requestId: string; prepareToken: string }>('permission-commit.command.json'),
      'wire-commit',
    );
    const waiter = waitForPermissionResponse(prepare.requestId, { ownerRequestId: 'query-1' });

    const prepared = preparePermissionResponse(prepare.requestId);
    expect(prepared.accepted).toBe(true);

    // The fixture token is a placeholder; the sidecar mints the real one.
    expect(handlePermissionResponse(commit)).toBe(false);
    expect(handlePermissionResponse({ ...commit, prepareToken: prepared.prepareToken })).toBe(true);
    await expect(waiter).resolves.toMatchObject({ allowed: true });
  });

  it('permissionAbort releases a prepared claim only with the issued token', async () => {
    const abort = withRequestId(
      fixture<{ requestId: string; prepareToken: string }>('permission-abort.command.json'),
      'wire-abort',
    );
    const waiter = waitForPermissionResponse(abort.requestId, { ownerRequestId: 'query-1' });
    const prepared = preparePermissionResponse(abort.requestId);

    expect(abortPermissionResponse(abort.requestId, abort.prepareToken)).toBe(false);
    expect(abortPermissionResponse(abort.requestId, prepared.prepareToken as string)).toBe(true);

    // Waiter is retryable after abort.
    expect(handlePermissionResponse({ requestId: abort.requestId, allowed: false, message: null })).toBe(true);
    await expect(waiter).resolves.toMatchObject({ allowed: false });
  });
});

describe('permission wire contract — durable-grant scope payloads (UI → Rust)', () => {
  it('project scope names the kind and the camelCase projectPath the UI sends', () => {
    expect(fixture('permission-scope.project.json')).toEqual({
      kind: 'project',
      projectPath: '/workspace/project',
    });
  });

  it('global scope is kind-only', () => {
    expect(fixture('permission-scope.global.json')).toEqual({ kind: 'global' });
  });

  // #587 Phase C2 (D2): a path prompt's durable scope also names the grant
  // TARGET; the pending record (never renderer text) supplies the path.
  it('path-grant scope names the target the UI sends', () => {
    expect(fixture('permission-scope.project-folder.json')).toEqual({
      kind: 'project',
      projectPath: '/workspace/project',
      target: 'directory',
    });
  });
});

describe('permission wire contract — rule generation digest (Rust ⇄ Node)', () => {
  // #587 Phase C2: `sha256(JSON(rules) + "\n" + JSON(grants))`, asserted
  // byte-for-byte by `access_policy.rs` from the same fixture.
  it('recomputes the exact generation Rust ships for rules + path grants', () => {
    const shared = fixture('run-policy-generation.json') as {
      activeRules: unknown[];
      pathGrants: unknown[];
      ruleGeneration: string;
    };
    expect(computeRuleGeneration(shared.activeRules, process.cwd(), shared.pathGrants)).toBe(
      shared.ruleGeneration,
    );
    expect(computeRuleGeneration(shared.activeRules, process.cwd(), [])).not.toBe(
      shared.ruleGeneration,
    );
  });
});
