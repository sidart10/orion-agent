'use client';

import { useState } from 'react';

export type AppConfigGuardStatus = 'loading' | 'ok' | 'kill_switch' | 'update_required';

export interface AppConfigGuardResult {
  status: AppConfigGuardStatus;
  minVersion: string | null;
  currentVersion: string | null;
  configFetchFailed: boolean;
}

/** Test-only no-op kept for backward compatibility with existing test imports. */
export function __resetAppConfigGuardCacheForTests(): void {
  // No remote config cache in local-first standalone mode.
}

/**
 * Local-first startup guard — always returns `ok` with zero outbound network calls.
 */
export function useAppConfigGuard(): AppConfigGuardResult {
  const [result] = useState<AppConfigGuardResult>({
    status: 'ok',
    minVersion: null,
    currentVersion: null,
    configFetchFailed: false,
  });
  return result;
}
