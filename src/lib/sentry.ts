// @sentry/browser is loaded lazily (see the dynamic import in initSentry) so
// the SDK stays out of the startup chunk — matching the existing dynamic-import
// pattern in app/global-error.tsx and lib/ipc/event-buffer.ts. The type-only
// import below is erased at compile time and adds no runtime dependency.
type SentryModule = typeof import('@sentry/browser');

/** Set once initSentry gets past the opt-out + DSN gates. Null before that. */
let sentryModule: SentryModule | null = null;

let initialized = false;
// Terminal state for the SentryProvider reinit poll: with the opt-IN default
// (decision #6) most users are opted out, and without this flag the 5s poll
// would run for the whole app lifetime (IPC + DB read per tick) chasing an
// init that can never succeed. Cleared by retrySentryAfterOptIn when the
// user enables telemetry mid-session.
let optedOut = false;

export async function initSentry(): Promise<void> {
  if (initialized) return;

  // Telemetry is opt-IN (decision #6): the IPC returns true unless the user
  // explicitly enabled telemetry; an IPC failure also means opted out
  // (fail private).
  if (typeof window !== 'undefined' && '__TAURI__' in window) {
    const { invoke } = await import('@tauri-apps/api/core');
    const optOut = await invoke<boolean>('get_telemetry_opt_out').catch(() => true);
    if (optOut) {
      optedOut = true;
      return;
    }
    optedOut = false;
  }

  // Get DSN from Rust (set by check_app_config or resolve_sentry_dsn)
  let dsn: string | null = null;
  if (typeof window !== 'undefined' && '__TAURI__' in window) {
    const { invoke } = await import('@tauri-apps/api/core');
    dsn = await invoke<string | null>('get_sentry_dsn');
  }

  dsn = dsn?.trim() || null;

  if (!dsn) {
    // No DSN available — skip initialization.
    return;
  }

  const { getVersion } = await import('@tauri-apps/api/app');
  const appVersion = await getVersion().catch(() => '0.1.0');

  const Sentry = await import('@sentry/browser');
  sentryModule = Sentry;

  Sentry.init({
    dsn,
    release: `orion-butler@${appVersion}`,
    environment: process.env.NODE_ENV !== 'production' ? 'development' : 'production',
    // Sample 100% of errors for alpha (low volume)
    sampleRate: 1.0,
    // Disable performance monitoring for now (keep bundle light)
    tracesSampleRate: 0,
    beforeSend(event) {
      // Strip local home directory paths from stack frames to avoid leaking usernames.
      // Tauri desktop app traces contain absolute paths like /Users/jane.doe/...
      if (event.exception?.values) {
        for (const exc of event.exception.values) {
          for (const frame of exc.stacktrace?.frames ?? []) {
            if (frame.filename) {
              frame.filename = frame.filename
                .replace(/^\/Users\/[^/]+/, '~')
                .replace(/^\/home\/[^/]+/, '~')
                .replace(/^C:\\Users\\[^\\]+/, '~');
            }
          }
        }
      }
      return event;
    },
  });

  Sentry.setTag('app_version', appVersion);
  initialized = true;
}

/**
 * Re-attempt Sentry initialization. Called after check_app_config succeeds
 * and sets the DSN (which may not have been available on first mount).
 */
export async function reinitSentry(): Promise<void> {
  if (initialized) return;
  await initSentry();
}

export function isSentryInitialized(): boolean {
  return initialized;
}

/** Opted-out is terminal for the reinit poll (see SentryProvider). */
export function isSentryOptedOut(): boolean {
  return optedOut;
}

/**
 * Called by the Privacy & Data toggle when the user opts IN mid-session so
 * crash reporting starts without a restart (turning it OFF still requires a
 * restart — an active Sentry client is never torn down).
 */
export async function retrySentryAfterOptIn(): Promise<void> {
  optedOut = false;
  await reinitSentry();
}

export function setSentryUser(uid: string | null): void {
  if (!initialized || !sentryModule) return;
  if (uid) {
    sentryModule.setUser({ id: uid });
  } else {
    sentryModule.setUser(null);
  }
}

/**
 * Sync facade over the lazily-loaded SDK, preserving the previous
 * `export { Sentry }` namespace surface for the three call sites
 * (AppErrorBoundary, BugReportModal, tauri-event-handlers).
 *
 * Before the module loads, captureException/addBreadcrumb are no-ops — the
 * same behavior the real SDK has before Sentry.init() runs (callers already
 * rely on that). getIsolationScope throws before load; its only caller wraps
 * it in try/catch for exactly the "Sentry may not be initialized" case.
 */
export const Sentry = {
  captureException: (...args: Parameters<SentryModule['captureException']>): string | undefined =>
    sentryModule?.captureException(...args),
  addBreadcrumb: (...args: Parameters<SentryModule['addBreadcrumb']>): void =>
    sentryModule?.addBreadcrumb(...args),
  getIsolationScope: (): ReturnType<SentryModule['getIsolationScope']> => {
    if (!sentryModule) {
      throw new Error('Sentry not initialized');
    }
    return sentryModule.getIsolationScope();
  },
};
