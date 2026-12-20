import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cacheSession,
  getSession,
  validateCachedSessionRegistration,
  _reset,
} from '../../../../src-tauri/sidecar/engine/pi-live-session-cache.mjs';
import {
  PI_TOOL_REGISTRATION_CONTRACT_VERSION,
  preparePiToolRegistration,
} from '../../../../src-tauri/sidecar/engine/pi-tool-registration.mjs';

const definition = (name: string) => ({
  name,
  label: name,
  description: `${name} tool`,
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  execute: async () => ({ content: [{ type: 'text', text: name }], details: {} }),
});

function cacheMetadata(prepared: ReturnType<typeof preparePiToolRegistration>) {
  return {
    provider: 'google',
    modelId: 'gemini-2.5-pro',
    conversationId: 'conv-registration',
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    toolRegistration: {
      contractVersion: prepared.contractVersion,
      expectedActiveToolNames: [...prepared.expectedActiveToolNames],
      fingerprint: prepared.fingerprint,
      definitionByName: prepared.definitionByName,
    },
  };
}

function exactSession(prepared: ReturnType<typeof preparePiToolRegistration>) {
  return {
    dispose: vi.fn(),
    getActiveToolNames: vi.fn(() => [...prepared.expectedActiveToolNames]),
    getAllTools: vi.fn(() =>
      prepared.expectedActiveToolNames.map((name: string) => ({
        name,
        sourceInfo: { source: 'sdk', path: `<sdk:${name}>` },
      }))),
    getToolDefinition: vi.fn((name: string) => prepared.definitionByName.get(name)),
  };
}

describe('pi live-session registration validation', () => {
  beforeEach(() => {
    _reset();
  });

  it('retains the version, names, fingerprint, and exact definition references', () => {
    const read = definition('read');
    const prepared = preparePiToolRegistration({ baseTools: [read] });
    const metadata = cacheMetadata(prepared);
    cacheSession('conv-registration', exactSession(prepared), metadata);

    const cached = validateCachedSessionRegistration('conv-registration');

    expect(cached).not.toBeNull();
    expect(cached!.metadata.toolRegistration).toMatchObject({
      contractVersion: PI_TOOL_REGISTRATION_CONTRACT_VERSION,
      expectedActiveToolNames: ['read'],
      fingerprint: prepared.fingerprint,
    });
    expect(cached!.metadata.toolRegistration.definitionByName.get('read')).toBe(read);
  });

  it('evicts and disposes a cached session whose active surface drifted', () => {
    const prepared = preparePiToolRegistration({ baseTools: [definition('read')] });
    const session = exactSession(prepared);
    session.getActiveToolNames.mockReturnValue([]);
    cacheSession('conv-registration', session, cacheMetadata(prepared));

    expect(getSession('conv-registration')).toBeNull();
    expect(session.dispose).toHaveBeenCalledOnce();
  });

  it('evicts metadata with a stale contract version or forged fingerprint', () => {
    const prepared = preparePiToolRegistration({ baseTools: [definition('read')] });
    const staleSession = exactSession(prepared);
    const stale = cacheMetadata(prepared);
    stale.toolRegistration.contractVersion = PI_TOOL_REGISTRATION_CONTRACT_VERSION - 1;
    cacheSession('stale', staleSession, stale);
    expect(validateCachedSessionRegistration('stale')).toBeNull();
    expect(staleSession.dispose).toHaveBeenCalledOnce();

    const forgedSession = exactSession(prepared);
    const forged = cacheMetadata(prepared);
    forged.toolRegistration.fingerprint = 'pi-tool-registration/v1/forged';
    cacheSession('forged', forgedSession, forged);
    expect(validateCachedSessionRegistration('forged')).toBeNull();
    expect(forgedSession.dispose).toHaveBeenCalledOnce();
  });

  it('keeps legacy entries readable when no registration contract was recorded', () => {
    const session = { dispose: vi.fn() };
    cacheSession('legacy', session, {
      provider: 'google',
      modelId: 'gemini-2.5-pro',
      conversationId: 'legacy',
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    });

    expect(getSession('legacy')!.session).toBe(session);
    expect(session.dispose).not.toHaveBeenCalled();
  });
});
