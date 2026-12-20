/**
 * useCronRunEventsListener (IMPL-4)
 *
 * Mounts the Tauri IPC listener for `cronRunEvent` envelopes arriving on the
 * `orion://cron/update` channel. The listener routes live cron events into
 * the cronRunEventsStore so CronRunHistory can render them in real time.
 *
 * Safe for React Strict Mode — the underlying setupCronRunEventListeners
 * uses the cancelled-flag pattern. Mount this once in a component that stays
 * rendered across route changes (e.g., a Settings-layout wrapper).
 */

import { useEffect } from "react";
import { setupCronRunEventListeners } from "@/stores/cronRunEventsStore";

export function useCronRunEventsListener(): void {
  useEffect(() => {
    return setupCronRunEventListeners();
  }, []);
}
