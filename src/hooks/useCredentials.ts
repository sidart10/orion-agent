/**
 * useCredentials — BYOK credential status hook (VAL-021)
 *
 * Loads the combined BYOK status for every known provider via
 * `credentialsListStatus` and exposes a `refresh()` to re-fetch after any
 * set/delete/verify mutation. The raw key material never reaches the frontend;
 * this hook only ever holds masked previews + source flags.
 */

'use client';

import { useCallback, useEffect, useState } from 'react';
import { credentialsListStatus, type ProviderStatusView } from '@/lib/ipc/credentials';
import { logger } from '@/lib/logger';

export interface UseCredentialsResult {
  /** Per-provider status, keyed by provider slug. */
  statuses: Record<string, ProviderStatusView>;
  /** True while the initial load is in flight. */
  loading: boolean;
  /** Re-fetch all provider statuses (call after a set/delete). */
  refresh: () => Promise<void>;
}

export function useCredentials(): UseCredentialsResult {
  const [statuses, setStatuses] = useState<Record<string, ProviderStatusView>>({});
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const list = await credentialsListStatus();
      const next: Record<string, ProviderStatusView> = {};
      for (const s of list ?? []) {
        next[s.provider] = s;
      }
      setStatuses(next);
    } catch (err) {
      logger.warn('[useCredentials] Failed to load credential statuses:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { statuses, loading, refresh };
}
