/**
 * Onboarding State Subscription Helper.
 *
 * Wraps `listen('onboarding:state-changed', ...)` with camelCase→snake_case
 * conversion, Zod validation, and a sync unsubscribe shim.
 *
 * Use this helper rather than a raw `listen()` so payloads are converted to
 * snake_case and validated. List any new subscriber in the Fields table of
 * `./STATE-CONSUMERS.md` (and `docs/architecture/onboarding.md`) in the same PR.
 */

import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { camelToSnake } from "./state-api";
import { OnboardingStateSchema, type OnboardingState } from "./state-schema";

/** Tauri event name — must match the Rust-side `ONBOARDING_STATE_EVENT`. */
const ONBOARDING_STATE_EVENT = "onboarding:state-changed";

type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [k: string]: JsonValue };

/**
 * Subscribe to onboarding state changes.
 *
 * Returns a synchronous `unsubscribe` function. The underlying Tauri
 * `listen()` registration is asynchronous; the returned function resolves
 * the pending registration internally before invoking the unlisten so
 * callers don't need to await anything.
 *
 * Invalid payloads (failing `OnboardingStateSchema.parse()`) are logged
 * and dropped; the handler is NOT invoked. This protects consumers from
 * crashing on a malformed Rust-side emit.
 *
 * @param handler called with the full camelCase→snake_case-normalized state
 *                after each successful merge
 */
export function subscribeToOnboardingState(
  handler: (state: OnboardingState) => void,
): () => void {
  let unlistenFn: UnlistenFn | null = null;
  let cancelled = false;

  const pending = listen<JsonValue>(ONBOARDING_STATE_EVENT, (event) => {
    const snake = camelToSnake(event.payload as JsonValue);
    const parsed = OnboardingStateSchema.safeParse(snake);
    if (!parsed.success) {
      console.warn(
        "[onboarding] invalid onboarding:state-changed payload",
        parsed.error.issues,
      );
      return;
    }
    handler(parsed.data);
  })
    .then((unl) => {
      if (cancelled) {
        unl();
      } else {
        unlistenFn = unl;
      }
    })
    .catch((err) => {
      console.warn(
        "[onboarding] failed to register onboarding:state-changed listener",
        err,
      );
    });

  return () => {
    cancelled = true;
    if (unlistenFn) {
      unlistenFn();
      unlistenFn = null;
    } else {
      // Listener registration still pending — resolve, then unlisten.
      void pending;
    }
  };
}
