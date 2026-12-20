/**
 * Parent-process watchdog for sidecar self-termination.
 *
 * IMPL-001 (WFS-bg-services-consolidation-2026-05-01) — orphan-sidecar safety net.
 *
 * Background: Tauri's `RunEvent::ExitRequested` shutdown handler + tokio
 * `Command::kill_on_drop(true)` only fire on graceful exit. App crash, SIGKILL,
 * dev-mode restart, panic — all bypass them, leaving sidecar processes orphaned
 * (re-parented to launchd / init with PPID=1). 8 such orphans were found
 * accumulated over 7 days in 2026-05-01 forensic scan, all stuck in
 * TriggerUncaughtException loops.
 *
 * This module gives the SIDECAR an OS-level safety net: poll the parent PID
 * every N seconds via `process.kill(pid, 0)` (a no-op signal that only checks
 * existence). If the parent is gone (ESRCH), exit cleanly so we don't leak.
 *
 * Cross-platform: `process.kill(pid, 0)` is implemented natively on macOS,
 * Linux, AND Windows by Node 18+. On Windows it uses
 * OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION) under the hood — same
 * signal-zero semantics as Unix kill(2).
 *
 * @see docs/architecture/sidecar-overview.md (Lifecycle safety nets)
 */

const TAG = "[parent-watch]";

/**
 * Start polling the parent process. When the parent disappears, log the cause
 * and exit cleanly with code 0 (so the OS doesn't restart-trigger us).
 *
 * @param {number|string} parentPid - The PID of the parent process to watch.
 *                                    Accepts string for convenience (env vars
 *                                    arrive as strings); coerced to integer.
 * @param {number} [intervalMs=5000] - Poll interval in ms. Default 5s balances
 *                                     CPU cost against orphan-window size.
 * @returns {{ stop: () => void }} Handle with a `stop()` method to clear the
 *                                 timer (used in tests + future hot-reload).
 */
export function startParentWatch(parentPid, intervalMs = 5000) {
  const pid = typeof parentPid === "string" ? parseInt(parentPid, 10) : parentPid;

  // Validate: must be a positive integer. NaN (parse failure), 0 (current
  // process group on Unix — wrong semantics), and negatives all no-op.
  if (!Number.isInteger(pid) || pid <= 0) {
    // eslint-disable-next-line no-console
    console.error(
      `${TAG} invalid parent pid (got ${JSON.stringify(parentPid)}) — watch disabled`,
    );
    return { stop: () => {} };
  }

  const interval = Number.isInteger(intervalMs) && intervalMs > 0 ? intervalMs : 5000;

  const timer = setInterval(() => {
    try {
      // Signal 0 is the canonical "is this PID alive?" probe — works on macOS,
      // Linux, and Windows (Node abstracts the platform difference).
      process.kill(pid, 0);
    } catch (err) {
      // ESRCH = "no such process" — parent is gone, time to exit.
      // EPERM = parent exists but we lack signal permission — still alive,
      //         keep watching (rare on macOS/Linux when parent re-parented to
      //         a different uid; effectively never on Windows).
      if (err && err.code === "ESRCH") {
        // eslint-disable-next-line no-console
        console.error(
          `${TAG} parent pid ${pid} is gone (ESRCH) — exiting sidecar cleanly`,
        );
        clearInterval(timer);
        process.exit(0);
        return;
      }
      // Any other error is logged but doesn't trigger exit (we'd rather
      // leak briefly than misfire on transient EPERM / EINVAL).
      // eslint-disable-next-line no-console
      console.error(
        `${TAG} unexpected error polling parent pid ${pid}: code=${err?.code} message=${err?.message}`,
      );
    }
  }, interval);

  // Don't keep the event loop alive solely for this timer — if the sidecar
  // has nothing else to do, let it exit naturally.
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return {
    stop: () => clearInterval(timer),
  };
}
