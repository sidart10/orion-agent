import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_MODEL_ID,
  getModelEngine,
  MODEL_REGISTRY,
  useChatSettingsStore,
} from '@/stores/chatSettingsStore';
import { applyAccessPolicyRollout } from '@/lib/access-mode';

describe('chatSettingsStore access profile', () => {
  beforeEach(() => {
    useChatSettingsStore.getState().reset();
  });

  it('defaults to the safe sandboxed profile', () => {
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
    expect(useChatSettingsStore.getState().getAccessMode()).toBe('sandboxed');
  });

  it('exposes exactly sandboxed and unrestricted values', () => {
    useChatSettingsStore.getState().setAccessMode('unrestricted');
    expect(useChatSettingsStore.getState().getAccessMode()).toBe('unrestricted');
    useChatSettingsStore.getState().setAccessMode('sandboxed');
    expect(useChatSettingsStore.getState().getAccessMode()).toBe('sandboxed');
  });

  it('resets unrestricted access to sandboxed', () => {
    useChatSettingsStore.getState().setAccessMode('unrestricted');
    useChatSettingsStore.getState().reset();
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
    expect(useChatSettingsStore.getState().selectedModel).toBe(DEFAULT_MODEL_ID);
  });

  // #587 Phase B (D3): N/N-1-safe persistence.
  describe('legacy accessMode sentinel', () => {
    it('never leaves the legacy field at unrestricted, even after a request', () => {
      useChatSettingsStore.getState().setAccessMode('unrestricted');
      expect(useChatSettingsStore.getState().requestedAccessMode).toBe('unrestricted');
      expect(useChatSettingsStore.getState().accessMode).toBe('sandboxed');
    });

    it('persists the legacy field as sandboxed while carrying the request (N-1 rollback stays Sandboxed)', () => {
      useChatSettingsStore.getState().setAccessMode('unrestricted');
      const partialize = useChatSettingsStore.persist.getOptions().partialize;
      if (!partialize) throw new Error('partialize missing');
      const persisted = partialize(useChatSettingsStore.getState()) as Record<string, unknown>;
      expect(persisted.accessMode).toBe('sandboxed');
      expect(persisted.requestedAccessMode).toBe('unrestricted');
      expect(useChatSettingsStore.persist.getOptions().version).toBe(8);
    });

    it('normalizes legacy tokens on set', () => {
      useChatSettingsStore.getState().setAccessMode('yolo' as never);
      expect(useChatSettingsStore.getState().requestedAccessMode).toBe('unrestricted');
      useChatSettingsStore.getState().setAccessMode('plan' as never);
      expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
    });
  });

  it('rollout and emergency switches only reduce access', () => {
    expect(applyAccessPolicyRollout('unrestricted', true, false)).toBe('unrestricted');
    expect(applyAccessPolicyRollout('unrestricted', false, false)).toBe('sandboxed');
    expect(applyAccessPolicyRollout('unrestricted', true, true)).toBe('sandboxed');
  });

  describe('v7 migration', () => {
    const migrate = (state: Record<string, unknown>, version: number) => {
      const fn = useChatSettingsStore.persist.getOptions().migrate;
      if (!fn) throw new Error('migrate missing');
      return fn(state, version) as Promise<Record<string, unknown>> | Record<string, unknown>;
    };

    it.each([
      ['yolo', 'unrestricted'],
      ['bypassPermissions', 'unrestricted'],
      ['default', 'sandboxed'],
      ['plan', 'sandboxed'],
      ['invalid', 'sandboxed'],
      [undefined, 'sandboxed'],
    ])('normalizes legacy %s to %s', async (legacy, expected) => {
      const result = await migrate({ mode: legacy }, 6);
      expect(result.requestedAccessMode).toBe(expected);
      expect(result.accessMode).toBe('sandboxed');
      expect(result).not.toHaveProperty('mode');
      expect(result).not.toHaveProperty('permissionMode');
      expect(result).not.toHaveProperty('isYoloMode');
    });

    it('migrates the oldest binary yolo state through all versions', async () => {
      const result = await migrate({ isYoloMode: true }, 0);
      expect(result.requestedAccessMode).toBe('unrestricted');
      expect(result.accessMode).toBe('sandboxed');
      expect(result.selectedModel).toBe(DEFAULT_MODEL_ID);
    });
  });

  // #587 Phase B (D3): upgrade → consent → rollback → upgrade fixtures.
  describe('v8 migration (requested profile + frozen legacy sentinel)', () => {
    const migrate = (state: Record<string, unknown>, version: number) => {
      const fn = useChatSettingsStore.persist.getOptions().migrate;
      if (!fn) throw new Error('migrate missing');
      return fn(state, version) as Promise<Record<string, unknown>> | Record<string, unknown>;
    };

    it('a v7 Unrestricted user becomes REQUESTED-unrestricted (consent-pending at runtime) with the legacy field frozen', async () => {
      const result = await migrate({ accessMode: 'unrestricted', selectedModel: 'x' }, 7);
      expect(result.requestedAccessMode).toBe('unrestricted');
      expect(result.accessMode).toBe('sandboxed');
      expect(result.selectedModel).toBe('x');
    });

    it('a v7 Sandboxed user stays Sandboxed', async () => {
      const result = await migrate({ accessMode: 'sandboxed' }, 7);
      expect(result.requestedAccessMode).toBe('sandboxed');
      expect(result.accessMode).toBe('sandboxed');
    });

    it('rollback → upgrade keeps the request an N-1 binary carried through untouched', async () => {
      // An N-1 (v7) binary rehydrates a v8 blob, reads only `accessMode`
      // (sandboxed), and writes the whole state back under version 7 — the
      // unknown `requestedAccessMode` key rides along.
      const result = await migrate({ accessMode: 'sandboxed', requestedAccessMode: 'unrestricted' }, 7);
      expect(result.requestedAccessMode).toBe('unrestricted');
      expect(result.accessMode).toBe('sandboxed');
    });

    it('a malformed carried request normalizes to sandboxed', async () => {
      const result = await migrate({ accessMode: 'sandboxed', requestedAccessMode: 'root' }, 7);
      expect(result.requestedAccessMode).toBe('sandboxed');
    });
  });
});

describe('chatSettingsStore model registry', () => {
  it('declares every offered group as Pi', () => {
    expect(Object.values(MODEL_REGISTRY).map(({ engine }) => engine)).toEqual(
      Array(Object.keys(MODEL_REGISTRY).length).fill('pi'),
    );
  });

  it('preserves the complete bare-Claude inventory while marking it Pi', () => {
    expect(MODEL_REGISTRY.claude).toEqual({
      label: 'Claude (Anthropic)',
      engine: 'pi',
      models: [
        { id: 'claude-sonnet-4-6[1m]', label: 'Sonnet 4.6 (1M)', default: true },
        { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
        { id: 'claude-opus-4-8[1m]', label: 'Opus 4.8 (1M)' },
        { id: 'claude-opus-4-8', label: 'Opus 4.8' },
        { id: 'claude-opus-4-7[1m]', label: 'Opus 4.7 (1M)' },
        { id: 'claude-opus-4-7', label: 'Opus 4.7' },
        { id: 'claude-opus-4-6[1m]', label: 'Opus 4.6 (1M)' },
        { id: 'claude-opus-4-6', label: 'Opus 4.6' },
      ],
    });
    expect(getModelEngine('claude-sonnet-4-6')).toBe('pi');
    expect(getModelEngine('unlisted-bare-model')).toBe('pi');
  });
});
