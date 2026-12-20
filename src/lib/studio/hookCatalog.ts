/**
 * hookCatalog — typed access to the generated hooks catalog for the Studio
 * Hooks tab.
 *
 * The catalog (`src/lib/generated/hooks-catalog.json`, produced by
 * `scripts/generate-hooks-catalog.mjs`) is the browser-safe, synchronous
 * source for Orion's runtime hooks: `prompts/settings.json` + the sidecar
 * hook scripts are bundled, read-only files the frontend cannot reach, and
 * they only change with an app build — same architecture decision as the
 * tools catalog. Hooks are READ-ONLY in the UI (registration lives in the
 * developer-shipped settings file; there is no per-user disable mechanism
 * today), so this module is types + lookup helpers only.
 */

import rawCatalog from "@/lib/generated/hooks-catalog.json";

export interface CatalogHook {
  /** Stable id: `event:groupIdx:hookIdx` (also the studioStore selection key). */
  id: string;
  /** Derived from the script filename (para-context-hook.mjs → para-context). */
  slug: string;
  /** Curated humanized title ("Add project context"). */
  name: string;
  /** Curated one-liner for the list row. */
  description: string;
  /** Curated longer copy for the workspace; null when uncurated. */
  detail: string | null;
  /** SDK hook handler type — currently always 'command' in Orion's config. */
  type: string;
  command: string | null;
  timeout: number | null;
  scriptFile: string | null;
  /** Full script source for the workspace Source view; null when unreadable. */
  source: string | null;
  /** settings.json path, e.g. `hooks.PreToolUse[0].hooks[0]`. */
  registrationKey: string;
}

export interface HookGroup {
  /** Tool-name matcher (`Write|Edit`) or null for unfiltered events. */
  matcher: string | null;
  hooks: CatalogHook[];
}

export interface HookEvent {
  /** SDK event name (UserPromptSubmit, PreToolUse, …). */
  event: string;
  /** Humanized label ("When you submit a prompt"). */
  label: string;
  groups: HookGroup[];
}

export interface UnwiredEvent {
  event: string;
  label: string;
}

interface HooksCatalogFile {
  _meta: { totals: { hooks: number; events: number } } & Record<string, unknown>;
  events: HookEvent[];
  unwired: UnwiredEvent[];
}

export const HOOKS_CATALOG = rawCatalog as unknown as HooksCatalogFile;

/** A hook plus the event context its row renders under. */
export interface HookWithEvent {
  hook: CatalogHook;
  event: HookEvent;
  matcher: string | null;
}

/** Flat list in render order (event order → group order → hook order). */
export function allHooks(): HookWithEvent[] {
  const out: HookWithEvent[] = [];
  for (const event of HOOKS_CATALOG.events) {
    for (const group of event.groups) {
      for (const hook of group.hooks) {
        out.push({ hook, event, matcher: group.matcher });
      }
    }
  }
  return out;
}

export function findHook(id: string | null): HookWithEvent | null {
  if (!id) return null;
  return allHooks().find((h) => h.hook.id === id) ?? null;
}
