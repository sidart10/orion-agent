import { killQueryProcesses, getActiveProcessesMap } from "./ccw/cli/executor.mjs";
import { killAllRuns } from "./ccw/services/cli-runner.mjs";
import { killAllDelegations } from "./ccw/services/delegation-manager.mjs";
import { emit, log } from "./protocol/emit.mjs";
import { getActiveQueries } from "./query/active-queries.mjs";

let _sweepInProgress = false;

export function performCrashSweep({
  reason = "SIDECAR_CRASHED",
  subreason,
  message,
}) {
  if (_sweepInProgress) {
    try {
      log("[crash-sweep] re-entry suppressed");
    } catch {}
    return { reentered: true };
  }

  _sweepInProgress = true;
  try {
    const queryIds = Array.from(getActiveQueries().keys());
    const trackerIds = Array.from(getActiveProcessesMap().keys());
    const queryIdSet = new Set(queryIds);
    const trackerOnly = trackerIds.filter((id) => !queryIdSet.has(id));
    let runsSwept = 0;
    let delegationsSwept = 0;
    let fallbackEmitted = false;

    try {
      for (const id of queryIds) {
        try {
          emit({
            type: "error",
            id,
            code: reason,
            subreason,
            message,
            recoverable: false,
          });
        } catch (e) {
          try {
            log(`[crash-sweep] notify failed for ${id}: ${e?.message ?? e}`);
          } catch {}
        }
      }
    } catch (e) {
      try {
        log(`[crash-sweep] notify step failed: ${e?.message ?? e}`);
      } catch {}
    }

    try {
      for (const id of queryIds) {
        try {
          killQueryProcesses(id);
        } catch (e) {
          try {
            log(
              `[crash-sweep] kill query children failed for ${id}: ${e?.message ?? e}`,
            );
          } catch {}
        }
      }
    } catch (e) {
      try {
        log(`[crash-sweep] kill query children step failed: ${e?.message ?? e}`);
      } catch {}
    }

    try {
      for (const id of trackerOnly) {
        try {
          killQueryProcesses(id);
        } catch (e) {
          try {
            log(
              `[crash-sweep] kill orphan tracker failed for ${id}: ${e?.message ?? e}`,
            );
          } catch {}
        }
      }
    } catch (e) {
      try {
        log(`[crash-sweep] kill orphan tracker step failed: ${e?.message ?? e}`);
      } catch {}
    }

    try {
      runsSwept = killAllRuns({ subreason });
    } catch (e) {
      runsSwept = 0;
      try {
        log(`[crash-sweep] killAllRuns failed: ${e?.message ?? e}`);
      } catch {}
    }

    try {
      delegationsSwept = killAllDelegations({ subreason });
    } catch (e) {
      delegationsSwept = 0;
      try {
        log(`[crash-sweep] killAllDelegations failed: ${e?.message ?? e}`);
      } catch {}
    }

    if (
      queryIds.length === 0 &&
      trackerIds.length === 0 &&
      runsSwept === 0 &&
      delegationsSwept === 0
    ) {
      try {
        emit({
          type: "error",
          id: "crash_guard",
          code: reason,
          subreason,
          message,
          recoverable: false,
        });
        fallbackEmitted = true;
      } catch (e) {
        try {
          log(`[crash-sweep] fallback emit failed: ${e?.message ?? e}`);
        } catch {}
      }
    }

    return {
      queryIds,
      trackerOnly,
      runsSwept,
      delegationsSwept,
      fallbackEmitted,
      reentered: false,
    };
  } finally {
    _sweepInProgress = false;
  }
}
