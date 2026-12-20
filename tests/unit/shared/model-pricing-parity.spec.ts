/**
 * MODEL_PRICING parity test (H9)
 *
 * Guards against drift between the two hand-mirrored copies of text-model
 * pricing:
 *   - Worker (source of truth): MODEL_REGISTRY in orion-worker/src/credits.ts
 *   - Frontend (mirror):        MODEL_PRICING in src/lib/model-pricing.ts
 *
 * The worker registry is the canonical pricing source (consumed by the
 * billing pipeline). The frontend holds a minimal mirror because
 * `orion-worker/` is excluded from the app tsconfig and can't be directly
 * imported by React components.
 *
 * This deep-equal-per-key assertion fails fast with a clear diff naming the
 * drifted key(s). Modeled on H6's BACKGROUND_MODEL parity test.
 *
 * See: docs/architecture/model-catalog.md (Prices).
 */

import { describe, it, expect } from "vitest";
import { MODEL_REGISTRY } from "../../../orion-worker/src/credits";
import { MODEL_PRICING } from "@/lib/model-pricing";

describe("MODEL_PRICING parity (frontend ↔ orion-worker)", () => {
  it("every frontend MODEL_PRICING key exists in orion-worker MODEL_REGISTRY with the same input/output rates", () => {
    const drift: string[] = [];

    for (const [key, frontendEntry] of Object.entries(MODEL_PRICING)) {
      const workerEntry = MODEL_REGISTRY[key];
      if (!workerEntry) {
        drift.push(
          `  - "${key}": present in frontend MODEL_PRICING but MISSING in worker MODEL_REGISTRY`,
        );
        continue;
      }
      if (workerEntry.billing.type !== "token") {
        drift.push(
          `  - "${key}": worker entry is ${workerEntry.billing.type}, not token-based — should be removed from frontend MODEL_PRICING (it only carries text/token models)`,
        );
        continue;
      }
      const workerBilling = workerEntry.billing;
      if (workerBilling.inputPerMTok !== frontendEntry.inputPerMTok) {
        drift.push(
          `  - "${key}": inputPerMTok drift — frontend=${frontendEntry.inputPerMTok} vs worker=${workerBilling.inputPerMTok}`,
        );
      }
      if (workerBilling.outputPerMTok !== frontendEntry.outputPerMTok) {
        drift.push(
          `  - "${key}": outputPerMTok drift — frontend=${frontendEntry.outputPerMTok} vs worker=${workerBilling.outputPerMTok}`,
        );
      }
    }

    if (drift.length > 0) {
      // Fail with an actionable multi-line diff
      throw new Error(
        `MODEL_PRICING parity broken (${drift.length} key(s)):\n${drift.join("\n")}\n\n` +
          `Fix: update src/lib/model-pricing.ts to match orion-worker/src/credits.ts MODEL_REGISTRY.`,
      );
    }
  });

  it("every token-billed Claude/Google/Pi text entry in worker MODEL_REGISTRY that the frontend user could pick has a frontend mirror", () => {
    // The frontend only surfaces models from chatSettingsStore.MODEL_REGISTRY +
    // useAvailableModels.BACKGROUND_EXTRAS. We don't require the frontend to
    // mirror every worker entry — just the ones a user can pick. This guard
    // catches the reverse drift: a user-visible model missing a frontend price.
    //
    // Source IDs are hard-coded here to avoid recursive imports from
    // chatSettingsStore in a CI-friendly way. Keep in sync with the store's
    // MODEL_REGISTRY and useAvailableModels' BACKGROUND_EXTRAS.
    const userVisibleIds: string[] = [
      // Claude (chatSettingsStore MODEL_REGISTRY)
      "claude-sonnet-4-6",
      "claude-opus-4-6",
      // Claude background-task default (useAvailableModels BACKGROUND_EXTRAS)
      "claude-haiku-4-5",
      // Google background-task default (BACKGROUND_EXTRAS)
      "gemini-2.5-flash",
    ];

    const missingPrices: string[] = [];

    for (const id of userVisibleIds) {
      const workerEntry = MODEL_REGISTRY[id];
      if (!workerEntry) continue; // not in worker — skip, worker is source of truth
      if (workerEntry.billing.type !== "token") continue; // not billed by token
      const frontendEntry = MODEL_PRICING[id];
      if (!frontendEntry) {
        missingPrices.push(
          `  - "${id}": in worker MODEL_REGISTRY but MISSING from frontend MODEL_PRICING — user will see no price in the picker`,
        );
      }
    }

    if (missingPrices.length > 0) {
      throw new Error(
        `User-visible models missing frontend pricing (${missingPrices.length}):\n${missingPrices.join("\n")}\n\n` +
          `Fix: add these keys to src/lib/model-pricing.ts with rates from orion-worker/src/credits.ts.`,
      );
    }
  });
});
