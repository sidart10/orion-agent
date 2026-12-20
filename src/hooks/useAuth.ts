'use client';

import { useEffect } from 'react';
import { createAuthLifecycleBinding, useAuthStore } from '@/stores/authStore';

export const LOCAL_PROFILE_UID = 'local';

const LOCAL_USER = {
  uid: LOCAL_PROFILE_UID,
  email: null,
  displayName: null,
  photoURL: null,
} as const;

/**
 * useAuth — Local-first profile bootstrap.
 *
 * Orion Agent runs completely locally without cloud sign-in or hosted auth.
 * Initializes the default local profile (`uid = 'local'`) and synchronizes it
 * with the Rust backend so vault, SQLite database, cron, and bot services use
 * the local vault cleanly.
 */
export function useAuth() {
  const setUser = useAuthStore((s) => s.setUser);
  const setLoading = useAuthStore((s) => s.setLoading);
  const setIdToken = useAuthStore((s) => s.setIdToken);
  const setDeviceLinked = useAuthStore((s) => s.setDeviceLinked);
  const setDeviceLinkFailed = useAuthStore((s) => s.setDeviceLinkFailed);
  const setError = useAuthStore((s) => s.setError);

  useEffect(() => {
    let cancelled = false;

    async function initLocalProfile() {
      try {
        if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
          const { invoke } = await import('@tauri-apps/api/core');
          const binding = createAuthLifecycleBinding();
          await invoke('set_firebase_auth', {
            token: 'local',
            uid: LOCAL_PROFILE_UID,
            email: null,
            attemptId: binding.attemptId,
            generation: binding.generation,
          });
        }
      } catch (err) {
        // Non-fatal in browser dev mode or if backend already bound the local profile
        console.warn('[useAuth] Local profile backend sync skipped:', err);
      }

      if (cancelled) return;
      setError(null);
      setIdToken(null);
      setUser({ ...LOCAL_USER });
      setDeviceLinked(true);
      setDeviceLinkFailed(false);
      setLoading(false);
    }

    void initLocalProfile();

    return () => {
      cancelled = true;
    };
  }, [setUser, setLoading, setIdToken, setDeviceLinked, setDeviceLinkFailed, setError]);
}
