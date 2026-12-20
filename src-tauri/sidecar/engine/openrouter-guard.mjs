/**
 * OpenRouter BYOK sharp-edge guard (VAL-033).
 *
 * When a user brings their own OpenRouter key (BYOK), OpenRouter will — by
 * default — silently route a request to a DIFFERENT (often pricier) upstream
 * provider if the obvious one is unavailable. That silent fallback bills the
 * user's OpenRouter credits with no warning. The documented mitigation
 * (OpenRouter's own BYOK support article) is to send BOTH:
 *
 *   provider.allow_fallbacks: false   — fail closed, never silently re-route
 *   provider.only: ["<slug>", ...]    — restrict to the user-chosen upstream(s)
 *
 * Either parameter alone leaves the surprise-billing surface open.
 *
 * The Pi SDK's `openai-completions` provider reads `model.compat.openRouterRouting`
 * at request-build time and copies it verbatim into the request body's
 * `provider` field (see `node_modules/@earendil-works/pi-ai/dist/providers/
 * openai-completions.js` — `buildParams()`, the `model.baseUrl.includes(
 * "openrouter.ai")` branch). So injecting the guard means setting
 * `compat.openRouterRouting` on the model object handed to `createAgentSession`.
 *
 * The model objects returned by the Pi model registry / `getModel()` are shared
 * references into the SDK's global `MODELS` table — mutating them in place would
 * leak the guard into unrelated, non-BYOK queries. `applyOpenRouterGuard()`
 * therefore CLONES the model and injects into the clone only.
 *
 * This guard fires ONLY when OpenRouter is in BYOK mode. When OpenRouter routes
 * through Orion's pooled-credits key, Orion owns the routing choice and the
 * guard does not apply.
 *
 * @module engine/openrouter-guard
 */

import { createRequire } from 'node:module';

const _require = createRequire(import.meta.url);

/**
 * The `user_preferences` key that stores the user-chosen OpenRouter upstream
 * provider lock. The value is a comma-separated list of OpenRouter
 * upstream-provider slugs (e.g. `"anthropic"` or `"anthropic,openai"`). The
 * user picks/confirms this in Settings → AI Accounts when saving an OpenRouter
 * BYOK key.
 */
export const OPENROUTER_PROVIDER_LOCK_KEY = 'openrouter_provider_lock';

/**
 * The default upstream-provider slug suggested in the UI when a user first
 * configures an OpenRouter BYOK key. `openai` is the single most common
 * upstream and a safe non-empty default — the field is editable, so a
 * power-user can change it or add more slugs.
 */
export const DEFAULT_OPENROUTER_LOCK_SLUG = 'openai';

/**
 * Parse a raw `openrouter_provider_lock` preference value into a clean,
 * de-duplicated array of OpenRouter upstream-provider slugs.
 *
 * Accepts a comma-separated string. Each entry is trimmed and lowercased;
 * empty entries are dropped. Returns `[]` for null / undefined / blank input.
 *
 * Slugs are kept as free-form strings on purpose — OpenRouter publishes new
 * upstream slugs continuously and Orion must not gate on a stale allowlist.
 *
 * @param {string|null|undefined} raw - The stored preference value.
 * @returns {string[]} De-duplicated, normalized slugs (possibly empty).
 */
export function parseOpenRouterLockSlugs(raw) {
  if (typeof raw !== 'string') return [];
  const seen = new Set();
  const out = [];
  for (const part of raw.split(',')) {
    const slug = part.trim().toLowerCase();
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      out.push(slug);
    }
  }
  return out;
}

/**
 * Build the OpenRouter `provider` routing object for a BYOK request.
 *
 * The returned object is what the Pi SDK copies verbatim into the request
 * body's `provider` field. It ALWAYS sets `allow_fallbacks: false` — the
 * non-negotiable guard that prevents the silent pricier-fallback. It ALWAYS
 * sets a non-empty `only` list — VAL-033 requires BOTH parameters. When the
 * caller supplies no valid slugs, the function falls back to
 * `DEFAULT_OPENROUTER_LOCK_SLUG` so `only` is never empty (an empty `only`
 * list would be rejected by OpenRouter and would defeat the guard).
 *
 * @param {string[]|null|undefined} lockSlugs - User-chosen upstream slugs.
 * @returns {{ allow_fallbacks: false, only: string[] }} The routing object.
 */
export function buildOpenRouterProviderField(lockSlugs) {
  const slugs = Array.isArray(lockSlugs)
    ? lockSlugs.filter((s) => typeof s === 'string' && s.trim().length > 0)
    : [];
  const only = slugs.length > 0 ? slugs : [DEFAULT_OPENROUTER_LOCK_SLUG];
  return {
    // Non-negotiable: fail closed. Never silently re-route to a pricier
    // upstream and bill the user's OpenRouter credits by surprise.
    allow_fallbacks: false,
    // VAL-033 hard requirement — BOTH params, always. `only` is never empty.
    only,
  };
}

/**
 * Apply the OpenRouter BYOK guard to a Pi model object.
 *
 * Returns a SHALLOW CLONE of `model` with `compat.openRouterRouting` set to the
 * guard's `provider` routing object. The original `model` is never mutated —
 * the Pi registry hands out shared references and an in-place write would leak
 * the guard into unrelated (non-BYOK) queries.
 *
 * The clone preserves any existing `compat` fields (e.g. `thinkingFormat`) and
 * MERGES into any pre-existing `openRouterRouting` — the guard's
 * `allow_fallbacks` / `only` win, but other routing hints survive.
 *
 * Pass-throughs: a null/undefined model is returned unchanged (defensive — the
 * caller should never reach here without a model).
 *
 * @param {object} model - The Pi model object bound for `createAgentSession`.
 * @param {string[]|null|undefined} lockSlugs - User-chosen upstream slugs.
 * @returns {object} A cloned model carrying the guard (or the input unchanged
 *   when `model` is null/undefined).
 */
export function applyOpenRouterGuard(model, lockSlugs) {
  if (!model || typeof model !== 'object') return model;
  const providerField = buildOpenRouterProviderField(lockSlugs);
  return {
    ...model,
    compat: {
      ...(model.compat || {}),
      openRouterRouting: {
        ...(model.compat?.openRouterRouting || {}),
        ...providerField,
      },
    },
  };
}

/**
 * Faithfully replicate the Pi SDK's OpenRouter request-body injection rule.
 *
 * The Pi SDK's `openai-completions` provider, in `buildParams()`, runs exactly:
 *
 *   if (model.baseUrl.includes("openrouter.ai") && model.compat?.openRouterRouting) {
 *     params.provider = model.compat.openRouterRouting;
 *   }
 *
 * (`node_modules/@earendil-works/pi-ai/dist/providers/openai-completions.js`,
 * the `// OpenRouter provider routing preferences` block.)
 *
 * This helper mirrors that rule so an integration test can build the EXACT
 * `provider` field the SDK would put on the wire for a given model — without
 * importing the SDK provider module (whose transitive `openai` dep is not
 * resolvable from the test project). If the SDK's rule ever changes, this
 * mirror — and the tests asserting against it — must be updated in lockstep.
 *
 * @param {object} model - A Pi model object (post-`applyOpenRouterGuard`).
 * @returns {object|undefined} The `provider` field the SDK would inject into
 *   the request body, or `undefined` when the SDK would inject nothing.
 */
export function buildOpenRouterRequestProvider(model) {
  if (!model || typeof model !== 'object') return undefined;
  const baseUrl = typeof model.baseUrl === 'string' ? model.baseUrl : '';
  if (baseUrl.includes('openrouter.ai') && model.compat?.openRouterRouting) {
    return model.compat.openRouterRouting;
  }
  return undefined;
}

/**
 * Read the user-chosen OpenRouter provider lock from `user_preferences`.
 *
 * Thin DB wrapper around the pure `parseOpenRouterLockSlugs()` — opens a
 * short-lived `node:sqlite` connection against `ORION_DB_PATH` (the same env
 * var every sidecar process receives from Rust at spawn time). On any failure
 * (no DB path, DB read error, missing row) it returns `[]` — the guard's
 * `buildOpenRouterProviderField()` then falls back to the safe default slug, so
 * the BYOK request still ships BOTH params and never silently falls back.
 *
 * @param {(msg: string) => void} [log] - Optional logger for diagnostics.
 * @returns {Promise<string[]>} The parsed lock slugs (possibly empty).
 */
export async function readOpenRouterLockSlugs(log = () => {}) {
  const dbPath = process.env.ORION_DB_PATH;
  if (!dbPath) {
    log('[openrouter-guard] ORION_DB_PATH unset — using default provider lock');
    return [];
  }
  let db = null;
  try {
    const { DatabaseSync } = _require('node:sqlite');
    db = new DatabaseSync(dbPath, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 5000');
    const row = db
      .prepare('SELECT value FROM user_preferences WHERE key = ?')
      .get(OPENROUTER_PROVIDER_LOCK_KEY);
    return parseOpenRouterLockSlugs(row?.value);
  } catch (err) {
    log(
      `[openrouter-guard] failed to read ${OPENROUTER_PROVIDER_LOCK_KEY}: ` +
        `${err?.message ?? err} — using default provider lock`,
    );
    return [];
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
    }
  }
}
