'use client';

import { useEffect } from 'react';
import { initSentry, isSentryInitialized, isSentryOptedOut, reinitSentry } from '@/lib/sentry';

/**
 * SentryProvider — initializes Sentry crash reporting on mount.
 * Must be mounted ABOVE AuthProvider so crash reporting is active
 * before any auth-related code fires.
 */
export function SentryProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    performance.mark('app-launch-start');
    initSentry();
  }, []);

  // Re-attempt after config is available (DSN may arrive late). Both
  // initialized AND opted-out are terminal — with the opt-IN telemetry
  // default (decision #6) most users are opted out, and polling forever
  // would burn an IPC + DB read every 5s for nothing. Opting in
  // mid-session re-inits via retrySentryAfterOptIn (Privacy & Data toggle).
  useEffect(() => {
    const checkInterval = setInterval(async () => {
      if (isSentryInitialized() || isSentryOptedOut()) {
        clearInterval(checkInterval);
      } else {
        await reinitSentry();
      }
    }, 5000);
    return () => clearInterval(checkInterval);
  }, []);

  return <>{children}</>;
}
