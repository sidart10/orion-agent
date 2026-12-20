/**
 * BACKGROUND_MODEL parity test
 *
 * Guards against drift between the two hand-mirrored copies of the background
 * task model defaults:
 *   - Sidecar: BACKGROUND_MODEL_DEFAULTS in src-tauri/sidecar/config/constants.mjs
 *   - Frontend: BACKGROUND_TASK_DEFAULTS in src/lib/ipc/preferences.ts
 *
 * Both files have "keep in sync" comments but no CI guard. If a future change
 * updates one without the other, Settings shows one default while cron uses
 * another. This deep-equal assertion fails fast with a clear diff naming the
 * drifted key(s).
 *
 * See: docs/architecture/cron-engine-routing.md, task H6.
 */

import { describe, it, expect } from "vitest";
import {
  BACKGROUND_MODEL_DEFAULTS,
  BACKGROUND_MODEL_FALLBACKS,
} from "../../../src-tauri/sidecar/config/constants.mjs";
import {
  BACKGROUND_TASK_DEFAULTS,
  BACKGROUND_TASK_FALLBACKS,
} from "@/lib/ipc/preferences";

describe("BACKGROUND_MODEL parity", () => {
  it("sidecar constants.mjs BACKGROUND_MODEL_DEFAULTS matches frontend preferences.ts BACKGROUND_TASK_DEFAULTS", () => {
    expect(BACKGROUND_MODEL_DEFAULTS).toEqual(BACKGROUND_TASK_DEFAULTS);
  });

  it("sidecar constants.mjs BACKGROUND_MODEL_FALLBACKS matches frontend preferences.ts BACKGROUND_TASK_FALLBACKS", () => {
    expect(BACKGROUND_MODEL_FALLBACKS).toEqual(BACKGROUND_TASK_FALLBACKS);
  });
});
