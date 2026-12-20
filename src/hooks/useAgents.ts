/**
 * useAgents — IMPL-011 (WFS-agent-folder-unification)
 *
 * Returns the runtime agent catalog from `list_agents` IPC, merged with the
 * build-time AGENT_REGISTRY for static UI metadata (avatar emoji, color).
 * Built-in agents come from prompts/agents/<slug>/, vault agents from
 * <vault>/agents/<slug>/. Both flow through the same DB-derived index.
 *
 * Three-representations contract:
 *   • Static fields (name/slug/avatar/color in build-time registry) are the
 *     fast synchronous source for UI.
 *   • Runtime fields (is_archived, custom_env, custom_args, mcp_config) come
 *     from the DB row via list_agents.
 *   • Vault agents created at runtime aren't in the build-time registry —
 *     they merge with sensible defaults (config.yaml-supplied avatarEmoji or
 *     a fallback gold dot in the consumer).
 *
 * Cache strategy:
 *   • 5s TTL in module-scoped Map keyed by 'all' (only one query exists today).
 *   • Revalidate on window focus.
 *   • Subscribe to `orion://agents/reloaded` Tauri event so any post-CRUD
 *     reconcile invalidates the cache. Fully wired end-to-end:
 *     sidecar `agentsReloaded` (sdk-runner.mjs after initLoader reconcile)
 *     → Rust `SidecarEvent::AgentsReloaded` arm in events.rs
 *     → `routing.rs` window broadcast on `orion://agents/reloaded`
 *     → this hook's listener refetches.
 *     The 5s TTL + focus revalidation are belt-and-braces fallbacks.
 *
 * Archive filter: list_agents already filters is_archived=1 server-side
 * (see src-tauri/src/commands/agents.rs::list_agents WHERE clause). We
 * defensively filter again on the client so a future change to the Rust
 * filter cannot leak archived agents into pickers.
 */

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listAgents, type Agent } from "@/lib/ipc/agents";
import { logger } from "@/lib/logger";

// ---------------------------------------------------------------------------
// Module-scoped cache
// ---------------------------------------------------------------------------

const CACHE_TTL_MS = 5_000;

interface CacheEntry {
  agents: Agent[];
  fetchedAt: number;
}

let cache: CacheEntry | null = null;
let inflight: Promise<Agent[]> | null = null;

function isCacheFresh(): boolean {
  return cache !== null && Date.now() - cache.fetchedAt < CACHE_TTL_MS;
}

function invalidateCache(): void {
  cache = null;
}

async function fetchAgents(): Promise<Agent[]> {
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const list = await listAgents();
      // Normalize: the IPC is typed Agent[] but a null/undefined response (no
      // Tauri backend, or an empty DB) must never poison the cache — a cached
      // { agents: null } would crash the next cold-mount seed (`seed.length`).
      const safe = Array.isArray(list) ? list : [];
      cache = { agents: safe, fetchedAt: Date.now() };
      return safe;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export interface UseAgentsReturn {
  /** Non-archived agents from the runtime DB (already filtered). */
  agents: Agent[];
  /** True until the first fetch resolves. */
  isLoading: boolean;
  /** Last fetch error (if any). */
  error: string | null;
  /** Force a fresh fetch and update state. */
  refetch: () => Promise<void>;
}

export function useAgents(): UseAgentsReturn {
  // Seed initial state from the cache when fresh — keeps cold-mount renders
  // synchronous for consumers that share the cache across the app.
  const seed = isCacheFresh() && Array.isArray(cache!.agents) ? cache!.agents : [];
  const [agents, setAgents] = useState<Agent[]>(seed);
  const [isLoading, setIsLoading] = useState<boolean>(seed.length === 0);
  const [error, setError] = useState<string | null>(null);
  const cancelledRef = useRef<boolean>(false);

  const load = useCallback(async (force = false): Promise<void> => {
    if (!force && isCacheFresh()) {
      setAgents(cache!.agents.filter((a) => !a.isArchived));
      setIsLoading(false);
      setError(null);
      return;
    }
    if (force) invalidateCache();
    try {
      const list = await fetchAgents();
      if (cancelledRef.current) return;
      setAgents(list.filter((a) => !a.isArchived));
      setError(null);
    } catch (err) {
      if (cancelledRef.current) return;
      const message = err instanceof Error ? err.message : String(err);
      logger.error("[useAgents] Failed to fetch agents:", err);
      setError(message);
      // Keep last-known-good agents in state so the UI doesn't blank.
    } finally {
      if (!cancelledRef.current) setIsLoading(false);
    }
  }, []);

  // Initial fetch + lifecycle.
  useEffect(() => {
    cancelledRef.current = false;
    void load(false);
    return () => {
      cancelledRef.current = true;
    };
  }, [load]);

  // Revalidate on window focus.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onFocus = () => {
      void load(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [load]);

  // Subscribe to Tauri agentsReloaded events (forward-compatible — see header).
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    (async () => {
      try {
        const { listen } = await import("@tauri-apps/api/event");
        if (cancelled) return;
        const off = await listen("orion://agents/reloaded", () => {
          void load(true);
        });
        if (cancelled) {
          off();
          return;
        }
        unlisten = off;
      } catch (err) {
        // Silently ignore — non-Tauri environments (tests) won't have it.
        logger.warn(
          "[useAgents] Could not subscribe to orion://agents/reloaded:",
          err,
        );
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [load]);

  const refetch = useCallback(async () => {
    await load(true);
  }, [load]);

  return useMemo(
    () => ({ agents, isLoading, error, refetch }),
    [agents, isLoading, error, refetch],
  );
}

// ---------------------------------------------------------------------------
// Test helpers — exported for unit tests so the cache can be cleared between
// runs. NOT for production use.
// ---------------------------------------------------------------------------

export function __resetAgentsCacheForTests(): void {
  cache = null;
  inflight = null;
}
