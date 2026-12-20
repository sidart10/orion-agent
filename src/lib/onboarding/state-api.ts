/**
 * Onboarding State API — TypeScript IPC wrappers.
 *
 * Three public operations:
 *   - `readOnboardingState()`       — fetch the current state
 *   - `mergeOnboardingState(partial)` — deep-merge a partial into storage
 *   - `migrateOnboardingStateIfNeeded()` — idempotent startup migration
 *
 * All three wrap Tauri commands whose IPC shape is **camelCase** per
 * `docs/architecture/sdk-ipc-naming-convention.md`. Consumers of this module
 * always see the canonical **snake_case** `OnboardingState` shape declared
 * in `./state-schema.ts`; the camelCase↔snake_case conversion is applied
 * at the IPC boundary by the helpers below.
 *
 * Subscription (live updates) lives in a sibling module:
 * `./state-events.ts::subscribeToOnboardingState`; use it rather than a raw
 * `listen('onboarding:state-changed', ...)`. Field writers and readers are
 * listed in `./STATE-CONSUMERS.md` and `docs/architecture/onboarding.md`.
 */

import { invoke } from "@tauri-apps/api/core";

import {
  OnboardingStateSchema,
  defaultOnboardingState,
  type OnboardingState,
} from "./state-schema";

// =============================================================================
// Types
// =============================================================================

/**
 * `DeepPartial<T>` — every leaf in `T` may be absent. Used for the `partial`
 * parameter of `mergeOnboardingState`. Does not widen primitive types.
 */
export type DeepPartial<T> = T extends object
  ? { [K in keyof T]?: DeepPartial<T[K]> }
  : T;

// =============================================================================
// Internal: camelCase ↔ snake_case converters (recursive)
// =============================================================================

/**
 * Convert `snake_case_key` → `snakeCaseKey`. Only splits on underscores;
 * already-camelCase keys pass through unchanged. Does NOT touch values.
 */
function toCamelKey(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Convert `camelCaseKey` → `camel_case_key`. Conservative: only splits on
 * uppercase ASCII letters. Does NOT touch values.
 */
function toSnakeKey(key: string): string {
  return key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());
}

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [k: string]: JsonValue };

function isPlainObject(x: unknown): x is Record<string, JsonValue> {
  return (
    x !== null &&
    typeof x === "object" &&
    !Array.isArray(x) &&
    Object.getPrototypeOf(x) === Object.prototype
  );
}

/** Recursively convert every object key from snake_case to camelCase. */
export function snakeToCamel(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(snakeToCamel);
  }
  if (isPlainObject(value)) {
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value)) {
      out[toCamelKey(k)] = snakeToCamel(v);
    }
    return out;
  }
  return value;
}

/** Recursively convert every object key from camelCase to snake_case. */
export function camelToSnake(value: JsonValue): JsonValue {
  if (Array.isArray(value)) {
    return value.map(camelToSnake);
  }
  if (isPlainObject(value)) {
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value)) {
      out[toSnakeKey(k)] = camelToSnake(v);
    }
    return out;
  }
  return value;
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Read the current persisted `OnboardingState`.
 *
 * On fresh install / corrupted row the Rust side returns defaults
 * (never errors — a force-quit mid-write must not brick the app). If the
 * IPC payload fails Zod validation, this helper falls back to
 * `defaultOnboardingState()` and logs a warning.
 */
export async function readOnboardingState(): Promise<OnboardingState> {
  const raw = await invoke<JsonValue>("read_onboarding_state");
  const snake = camelToSnake(raw);
  const parsed = OnboardingStateSchema.safeParse(snake);
  if (!parsed.success) {
    console.warn(
      "[onboarding] read_onboarding_state payload failed schema validation",
      parsed.error.issues,
    );
    return defaultOnboardingState();
  }
  return parsed.data;
}

/**
 * Merge a partial `OnboardingState` into storage. Returns the fully-merged
 * state (not just the delta).
 *
 * Semantics (locked — see `merge_onboarding_state_internal` in
 * `src-tauri/src/commands/onboarding.rs`):
 *   - Leaf-level last-write-wins.
 *   - Arrays REPLACE (do not concatenate).
 *   - Emits `onboarding:state-changed` (subscribers receive the full state).
 *   - Mirrors `completed_steps.includes('done')` → `onboarding_completed`
 *     and `skipped` → `onboarding_skipped` in `user_preferences`.
 */
export async function mergeOnboardingState(
  partial: DeepPartial<OnboardingState>,
): Promise<OnboardingState> {
  const camelPartial = snakeToCamel(partial as JsonValue);
  const raw = await invoke<JsonValue>("merge_onboarding_state", {
    partial: camelPartial,
  });
  const snake = camelToSnake(raw);
  const parsed = OnboardingStateSchema.safeParse(snake);
  if (!parsed.success) {
    console.warn(
      "[onboarding] merge_onboarding_state response failed schema validation",
      parsed.error.issues,
    );
    return defaultOnboardingState();
  }
  return parsed.data;
}

/**
 * Run the onboarding state migration. Idempotent and safe to invoke on every
 * wizard mount before the first read.
 */
export async function migrateOnboardingStateIfNeeded(): Promise<void> {
  await invoke<void>("migrate_onboarding_state_if_needed");
}

/** Re-export the default factory for consumer convenience. */
export { defaultOnboardingState } from "./state-schema";
