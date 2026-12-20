/**
 * AppShell Mock Factories
 *
 * Exports value factories for vi.mock() calls. Because vi.mock() is hoisted
 * to module top-level at compile time, this file MUST NOT contain vi.mock()
 * registrations. Each test file calls vi.mock() at top level, using these
 * factories to provide the mock module shape.
 *
 * Usage in test files:
 *   import { mockAppConfigGuard, ... } from '../../helpers/appshell-mocks'
 *   vi.mock('@/hooks/useAppConfigGuard', () => mockAppConfigGuard())
 *
 * @see src/components/layout/AppShell.tsx — the component under test
 * @see tests/helpers/mock-streaming-machine.ts — streaming mock factory
 */

import { vi } from 'vitest';
import React from 'react';
import { createMockStreamingMachineReturn } from './mock-streaming-machine';

/**
 * Mock for useAppConfigGuard hook.
 * Default: status 'ok' so AppShell proceeds past the config gate.
 */
export const mockAppConfigGuard = (
  overrides?: Partial<{
    status: string;
    minVersion: string | null;
    currentVersion: string | null;
  }>,
) => ({
  useAppConfigGuard: () => ({
    status: 'ok',
    minVersion: null,
    currentVersion: '0.1.0',
    ...overrides,
  }),
});

/**
 * Mock for KillSwitchOverlay component.
 * Renders nothing — just prevents import errors.
 */
export const mockKillSwitchOverlay = () => ({
  KillSwitchOverlay: () => null,
});

/**
 * Mock for UpdateRequiredOverlay component.
 * Renders nothing — just prevents import errors.
 */
export const mockUpdateRequiredOverlay = () => ({
  UpdateRequiredOverlay: () => null,
});

/**
 * Mock for VaultProvider.
 * Passes children through without vault initialization.
 */
export const mockVaultProvider = () => ({
  VaultProvider: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
});

/**
 * Mock for ParaProvider.
 * Passes children through without PARA initialization.
 */
export const mockParaProvider = () => ({
  ParaProvider: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
});

/**
 * Mock for DatabaseProvider and its hooks.
 * Passes children through, reports database as ready.
 */
export const mockDatabaseProvider = () => ({
  DatabaseProvider: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
  useDatabaseStatus: () => ({
    state: { status: 'ready' as const },
    retry: async () => {},
  }),
});

/**
 * Mock for StreamingProvider context.
 * Uses createMockStreamingMachineReturn for the full 37-field mock.
 *
 * Provides BOTH consumption paths of the real module:
 *  - useStreamingContext (legacy per-frame context, chat subtree)
 *  - useStreamingStore / useStreamingSelector / shallowArrayEqual
 *    (stable-store path used by AppShellContent + side-effect hooks)
 */
export const mockStreamingProvider = (overrides?: Record<string, unknown>) => {
  const getSnapshot = () => createMockStreamingMachineReturn(overrides);
  return {
    useStreamingContext: getSnapshot,
    useStreamingStore: () => ({
      getSnapshot,
      subscribe: () => () => {},
      _notify: () => {},
    }),
    useStreamingSelector: (selector: (s: ReturnType<typeof getSnapshot>) => unknown) =>
      selector(getSnapshot()),
    shallowArrayEqual: (a: readonly unknown[], b: readonly unknown[]) =>
      a === b || (a.length === b.length && a.every((v, i) => Object.is(v, b[i]))),
  };
};

/**
 * Mock for useActivationStore.
 * Default: isActivated true, isLoading false so AppShell proceeds past the activation gate.
 */
export function mockActivationStore() {
  return {
    useActivationStore: Object.assign(
      vi.fn((selector?: (s: any) => any) => {
        const state = {
          isActivated: true,
          isLoading: false,
          checkActivation: vi.fn(),
          setActivated: vi.fn(),
        };
        return selector ? selector(state) : state;
      }),
      {
        getState: () => ({
          isActivated: true,
          isLoading: false,
          checkActivation: vi.fn(),
          setActivated: vi.fn(),
        }),
      },
    ),
  };
}

/**
 * Mock for useOnboardingTourStore.
 * Default: skipped so onboarding UI does not render.
 */
export function mockOnboardingTourStore() {
  return {
    useOnboardingTourStore: Object.assign(
      vi.fn((selector?: (s: any) => any) => {
        const state = {
          isSeeded: false,
          isSkipped: true,
          seedStarted: false,
          setSeeded: vi.fn(),
          setSkipped: vi.fn(),
        };
        return selector ? selector(state) : state;
      }),
      {
        getState: () => ({
          isSeeded: false,
          isSkipped: true,
          seedStarted: false,
          setSeeded: vi.fn(),
          setSkipped: vi.fn(),
        }),
      },
    ),
  };
}
