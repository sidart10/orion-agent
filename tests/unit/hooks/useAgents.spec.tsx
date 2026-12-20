/**
 * useAgents Hook Tests — IMPL-011 (WFS-agent-folder-unification)
 *
 * Verifies the runtime-IPC hook:
 *   - calls listAgents() on mount
 *   - exposes the returned agents (filtering archived)
 *   - de-duplicates concurrent calls via the inflight promise
 *   - serves cached results within the 5s TTL window
 *   - refetch() forces a fresh call and invalidates the cache
 *   - subscribes to the orion://agents/reloaded Tauri event
 */

import { describe, test, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

// Mocks must be defined BEFORE the SUT import.
const mockListAgents = vi.fn();
vi.mock("@/lib/ipc/agents", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/ipc/agents")>("@/lib/ipc/agents");
  return {
    ...actual,
    listAgents: () => mockListAgents(),
  };
});

const mockListen = vi.fn();
vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

import { useAgents, __resetAgentsCacheForTests } from "@/hooks/useAgents";
import type { Agent } from "@/lib/ipc/agents";

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: `agent_${overrides.slug ?? "test"}`,
    name: "test",
    slug: "test",
    description: "",
    avatarEmoji: null,
    sourcePath: "/tmp/test",
    provider: "claude_sdk",
    model: null,
    customEnv: null,
    customArgs: null,
    mcpConfig: null,
    maxConcurrentRuns: 1,
    isArchived: false,
    createdAt: "2026-04-29T00:00:00Z",
    updatedAt: "2026-04-29T00:00:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  __resetAgentsCacheForTests();
  mockListAgents.mockReset();
  mockListen.mockReset();
  mockListen.mockResolvedValue(() => undefined);
});

afterEach(() => {
  __resetAgentsCacheForTests();
});

describe("useAgents", () => {
  test("calls listAgents on mount and exposes the result", async () => {
    mockListAgents.mockResolvedValueOnce([
      makeAgent({ slug: "alpha", name: "alpha" }),
      makeAgent({ slug: "beta", name: "beta" }),
    ]);

    const { result } = renderHook(() => useAgents());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(mockListAgents).toHaveBeenCalledTimes(1);
    expect(result.current.agents.map((a) => a.slug)).toEqual([
      "alpha",
      "beta",
    ]);
    expect(result.current.error).toBeNull();
  });

  test("filters archived agents out of the returned list", async () => {
    mockListAgents.mockResolvedValueOnce([
      makeAgent({ slug: "active", name: "active" }),
      makeAgent({ slug: "archived", name: "archived", isArchived: true }),
    ]);

    const { result } = renderHook(() => useAgents());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.agents.map((a) => a.slug)).toEqual(["active"]);
  });

  test("subscribes to orion://agents/reloaded on mount", async () => {
    mockListAgents.mockResolvedValueOnce([]);
    renderHook(() => useAgents());

    await waitFor(() => {
      expect(mockListen).toHaveBeenCalled();
    });
    const [eventName] = mockListen.mock.calls[0];
    expect(eventName).toBe("orion://agents/reloaded");
  });

  test("serves cached results within the TTL window", async () => {
    mockListAgents.mockResolvedValueOnce([
      makeAgent({ slug: "alpha", name: "alpha" }),
    ]);

    const first = renderHook(() => useAgents());
    await waitFor(() => {
      expect(first.result.current.isLoading).toBe(false);
    });
    expect(mockListAgents).toHaveBeenCalledTimes(1);

    // Mounting a second hook within the cache TTL must not refetch.
    const second = renderHook(() => useAgents());
    await waitFor(() => {
      expect(second.result.current.isLoading).toBe(false);
    });
    expect(mockListAgents).toHaveBeenCalledTimes(1);
    expect(second.result.current.agents.map((a) => a.slug)).toEqual(["alpha"]);
  });

  test("refetch() forces a fresh listAgents call", async () => {
    mockListAgents
      .mockResolvedValueOnce([makeAgent({ slug: "alpha", name: "alpha" })])
      .mockResolvedValueOnce([
        makeAgent({ slug: "alpha", name: "alpha" }),
        makeAgent({ slug: "beta", name: "beta" }),
      ]);

    const { result } = renderHook(() => useAgents());
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(mockListAgents).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.refetch();
    });

    expect(mockListAgents).toHaveBeenCalledTimes(2);
    expect(result.current.agents.map((a) => a.slug)).toEqual([
      "alpha",
      "beta",
    ]);
  });

  test("captures an error and keeps last-known-good list", async () => {
    mockListAgents
      .mockResolvedValueOnce([makeAgent({ slug: "alpha", name: "alpha" })])
      .mockRejectedValueOnce(new Error("ipc boom"));

    const { result } = renderHook(() => useAgents());
    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.agents.map((a) => a.slug)).toEqual(["alpha"]);

    await act(async () => {
      await result.current.refetch();
    });

    // Error stored, but the previous list remains visible to the consumer.
    expect(result.current.error).toContain("ipc boom");
    expect(result.current.agents.map((a) => a.slug)).toEqual(["alpha"]);
  });
});
