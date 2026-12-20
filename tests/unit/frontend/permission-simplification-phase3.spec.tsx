import { beforeEach, describe, expect, it } from 'vitest';
import { useChatSettingsStore } from '@/stores/chatSettingsStore';

describe('public access profile contract', () => {
  beforeEach(() => useChatSettingsStore.getState().reset());

  it('exposes only sandboxed and unrestricted state', () => {
    const state = useChatSettingsStore.getState();
    expect(state.accessMode).toBe('sandboxed');
    expect(state).not.toHaveProperty('mode');
    expect(state).not.toHaveProperty('isYoloMode');
    expect(state).not.toHaveProperty('getPermissionMode');
  });

  it('switches to unrestricted without SDK-specific values', () => {
    useChatSettingsStore.getState().setAccessMode('unrestricted');
    expect(useChatSettingsStore.getState().getAccessMode()).toBe('unrestricted');
  });
});
