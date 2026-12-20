/**
 * MentionAutocomplete Tests — IMPL-W2-07
 * IMPL-011 (WFS-agent-folder-unification): adds runtime-IPC mocking to assert
 * vault-agent visibility + archive filtering once useAgents() is wired.
 *
 * Covers render, filter, keyboard-contract props, click selection, and the
 * pure `detectMentionTrigger` helper.
 */

import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";

// Hook mock — must be declared BEFORE the component import so the component's
// `import { useAgents }` picks up the mocked module. We default to "no runtime
// agents" so existing tests fall through to AGENT_REGISTRY (preserving prior
// expectations); IMPL-011 tests below override per-test with `setMockAgents`.
import type { Agent } from "@/lib/ipc/agents";
import type { UseAgentsReturn } from "@/hooks/useAgents";

const mockUseAgents: ReturnType<typeof vi.fn<() => UseAgentsReturn>> = vi.fn(
  () => ({
    agents: [] as Agent[],
    isLoading: false,
    error: null,
    refetch: async () => undefined,
  }),
);
vi.mock("@/hooks/useAgents", () => ({
  useAgents: () => mockUseAgents(),
}));

import {
  MentionAutocomplete,
  filterAgents,
  mergeAgentsForMention,
  buildPickerItems,
  detectMentionTrigger,
  type AgentMention,
} from "@/components/chat/MentionAutocomplete";
import {
  ORION_DEFAULT_MENTION,
  ORION_DEFAULT_SLUG,
} from "@/lib/agents/orion-default";

beforeEach(() => {
  // Reset to "no runtime agents" before each test — keeps the existing
  // `AGENT_REGISTRY`-driven expectations green.
  mockUseAgents.mockReturnValue({
    agents: [] as Agent[],
    isLoading: false,
    error: null,
    refetch: async () => undefined,
  });
});

function makeRuntimeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: `agent_${overrides.slug ?? "test"}`,
    name: "test",
    slug: "test",
    description: "Test agent",
    avatarEmoji: null,
    sourcePath: "/tmp/test",
    provider: "claude_sdk",
    model: null,
    customEnv: null,
    customArgs: null,
    mcpConfig: null,
    maxConcurrentRuns: 1,
    isArchived: false,
    visibility: "both",
    createdAt: "2026-04-29T00:00:00Z",
    updatedAt: "2026-04-29T00:00:00Z",
    ...overrides,
  };
}

const FIXTURE_REGISTRY = [
  {
    slug: "architect",
    name: "architect",
    description: "Design and evolve the PARA vault.",
  },
  {
    slug: "scout",
    name: "scout",
    description: "Codebase exploration and pattern finding.",
  },
  {
    slug: "oracle",
    name: "oracle",
    description: "External research via web, docs, APIs.",
  },
] as const;

describe("filterAgents", () => {
  test("empty query returns all agents", () => {
    const all = filterAgents("", FIXTURE_REGISTRY);
    expect(all).toHaveLength(3);
  });

  test("case-insensitive name match", () => {
    const hits = filterAgents("ITEC", FIXTURE_REGISTRY);
    expect(hits.map((h) => h.slug)).toEqual(["architect"]);
  });

  test("matches description substring", () => {
    const hits = filterAgents("research", FIXTURE_REGISTRY);
    expect(hits.map((h) => h.slug)).toContain("oracle");
  });

  test("returns empty when nothing matches", () => {
    expect(filterAgents("zzzzz", FIXTURE_REGISTRY)).toHaveLength(0);
  });
});

describe("detectMentionTrigger", () => {
  test("returns inactive when caret is out of bounds", () => {
    expect(detectMentionTrigger("hi", -1).active).toBe(false);
    expect(detectMentionTrigger("hi", 99).active).toBe(false);
  });

  test("activates when @ is at buffer start", () => {
    const t = detectMentionTrigger("@arch", 5);
    expect(t).toMatchObject({ active: true, query: "arch", start: 0, end: 5 });
  });

  test("activates after whitespace", () => {
    const t = detectMentionTrigger("hello @sc", 9);
    expect(t).toMatchObject({ active: true, query: "sc", start: 6, end: 9 });
  });

  test("rejects @ after non-whitespace (email-style)", () => {
    const t = detectMentionTrigger("sid@example", 11);
    expect(t.active).toBe(false);
  });

  test("closes trigger when whitespace is typed after query", () => {
    const t = detectMentionTrigger("@scout done", 11);
    expect(t.active).toBe(false);
  });

  test("returns zero-length query right after @", () => {
    const t = detectMentionTrigger("write @", 7);
    expect(t).toMatchObject({ active: true, query: "", start: 6, end: 7 });
  });
});

describe("MentionAutocomplete rendering", () => {
  const baseProps = {
    isOpen: true,
    query: "",
    selectedIndex: 0,
    onSelect: () => undefined,
    onClose: () => undefined,
  };

  test("does not render when isOpen is false", () => {
    render(<MentionAutocomplete {...baseProps} isOpen={false} />);
    expect(
      screen.queryByTestId("mention-autocomplete"),
    ).not.toBeInTheDocument();
  });

  test("renders the flat agent list with no header chrome", () => {
    render(<MentionAutocomplete {...baseProps} />);
    expect(screen.getByTestId("mention-autocomplete")).toBeInTheDocument();
    // The "Agents" label + ↑/↓/↵ keyboard-hint header was removed — the picker
    // is just the flat list now. Assert the header chrome is gone.
    expect(screen.queryByText("Agents")).not.toBeInTheDocument();
    expect(screen.queryByText(/to move/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
  });

  test("marks only the selected row with aria-selected=true", () => {
    render(<MentionAutocomplete {...baseProps} selectedIndex={0} />);
    const options = screen.getAllByRole("option");
    expect(options.length).toBeGreaterThan(0);
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    if (options.length > 1) {
      expect(options[1]).toHaveAttribute("aria-selected", "false");
    }
  });

  test("shows a friendly no-match state", () => {
    render(<MentionAutocomplete {...baseProps} query="zzzzz_no_match" />);
    expect(screen.getByText(/no agents match/i)).toBeInTheDocument();
  });

  test("click on a row invokes onSelect with the agent", () => {
    const onSelect = vi.fn<(agent: AgentMention) => void>();
    render(<MentionAutocomplete {...baseProps} onSelect={onSelect} />);
    const firstOption = screen.getAllByRole("option")[0];
    fireEvent.click(firstOption);
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect.mock.calls[0][0]).toHaveProperty("slug");
    expect(onSelect.mock.calls[0][0]).toHaveProperty("name");
  });

  test("mouse-enter calls onHoverIndex with row index", () => {
    const onHoverIndex = vi.fn();
    render(<MentionAutocomplete {...baseProps} onHoverIndex={onHoverIndex} />);
    const options = screen.getAllByRole("option");
    fireEvent.mouseEnter(options[0]);
    expect(onHoverIndex).toHaveBeenCalledWith(0);
  });

  test("enter hint is visible only on the selected row", () => {
    render(<MentionAutocomplete {...baseProps} selectedIndex={0} />);
    const options = screen.getAllByRole("option");
    expect(within(options[0]).queryByText("↵")).toBeInTheDocument();
    if (options.length > 1) {
      expect(within(options[1]).queryByText("↵")).not.toBeInTheDocument();
    }
  });
});

// ---------------------------------------------------------------------------
// IMPL-011: mergeAgentsForMention + runtime IPC visibility
// ---------------------------------------------------------------------------

describe("mergeAgentsForMention", () => {
  test("filters out archived agents", () => {
    const merged = mergeAgentsForMention([
      makeRuntimeAgent({ slug: "alpha", name: "alpha", description: "kept" }),
      makeRuntimeAgent({
        slug: "beta",
        name: "beta",
        description: "hidden",
        isArchived: true,
      }),
    ]);
    expect(merged.map((a) => a.slug)).toEqual(["alpha"]);
  });

  test("includes vault agents that are not in the build-time registry", () => {
    const merged = mergeAgentsForMention([
      makeRuntimeAgent({
        slug: "user-fox",
        name: "user-fox",
        description: "Custom vault-local agent",
      }),
    ]);
    expect(merged.map((a) => a.slug)).toContain("user-fox");
    expect(merged[0].description).toBe("Custom vault-local agent");
  });

  test("DB-derived name/description override build-time fallbacks", () => {
    const merged = mergeAgentsForMention(
      [
        makeRuntimeAgent({
          slug: "architect",
          name: "architect",
          description: "EDITED via vault override",
        }),
      ],
      [
        {
          slug: "architect",
          name: "architect",
          description: "BUILD-TIME description",
        },
      ],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].description).toBe("EDITED via vault override");
  });
});

// ---------------------------------------------------------------------------
// PLAN-agent-picker-selection-fix Stage A: buildPickerItems + pinned row
// ---------------------------------------------------------------------------

describe("buildPickerItems", () => {
  test("pins the sentinel first on empty query, catalog rows after", () => {
    const items = buildPickerItems(
      "",
      [makeRuntimeAgent({ slug: "alpha", name: "alpha" })],
      { pinnedFirst: ORION_DEFAULT_MENTION, maxItems: 50 },
    );
    expect(items[0].slug).toBe(ORION_DEFAULT_SLUG);
    expect(items.map((i) => i.slug)).toContain("alpha");
  });

  test("pinned row respects the query filter (dropped on non-match)", () => {
    const items = buildPickerItems(
      "alp",
      [makeRuntimeAgent({ slug: "alpha", name: "alpha" })],
      { pinnedFirst: ORION_DEFAULT_MENTION },
    );
    expect(items.map((i) => i.slug)).toEqual(["alpha"]);
  });

  test("pinned row matches an 'ori' query by name", () => {
    const items = buildPickerItems(
      "ori",
      [makeRuntimeAgent({ slug: "alpha", name: "alpha" })],
      { pinnedFirst: ORION_DEFAULT_MENTION },
    );
    expect(items.map((i) => i.slug)).toEqual([ORION_DEFAULT_SLUG]);
  });

  test("maxItems slices AFTER pinning (pinned row survives the cap)", () => {
    const many = Array.from({ length: 10 }, (_, i) =>
      makeRuntimeAgent({ slug: `a-${i}`, name: `a-${i}` }),
    );
    const items = buildPickerItems("", many, {
      pinnedFirst: ORION_DEFAULT_MENTION,
      maxItems: 5,
    });
    expect(items).toHaveLength(5);
    expect(items[0].slug).toBe(ORION_DEFAULT_SLUG);
  });

  test("applies visibility + archive filters via mergeAgentsForMention", () => {
    const items = buildPickerItems(
      "",
      [
        makeRuntimeAgent({ slug: "ok", name: "ok" }),
        makeRuntimeAgent({ slug: "helper", name: "helper", visibility: "subagent" }),
        makeRuntimeAgent({ slug: "gone", name: "gone", isArchived: true }),
      ],
      { maxItems: 50 },
    );
    expect(items.map((i) => i.slug)).toEqual(["ok"]);
  });
});

describe("MentionAutocomplete items prop (parent-built list)", () => {
  test("items prop bypasses the internal list build", () => {
    mockUseAgents.mockReturnValue({
      agents: [makeRuntimeAgent({ slug: "ignored", name: "ignored" })],
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(
      <MentionAutocomplete
        isOpen
        query=""
        selectedIndex={0}
        onSelect={() => undefined}
        onClose={() => undefined}
        items={[{ slug: "custom", name: "Custom", description: "Parent-built" }]}
      />,
    );

    expect(screen.getByTestId("mention-row-custom")).toBeInTheDocument();
    expect(screen.queryByTestId("mention-row-ignored")).not.toBeInTheDocument();
  });
});

describe("MentionAutocomplete + useAgents (runtime IPC)", () => {
  const baseProps = {
    isOpen: true,
    query: "",
    selectedIndex: 0,
    onSelect: () => undefined,
    onClose: () => undefined,
  };

  test("vault-only agent (not in build-time registry) appears in suggestions", async () => {
    mockUseAgents.mockReturnValue({
      agents: [
        makeRuntimeAgent({
          slug: "user-fox",
          name: "user-fox",
          description: "Custom vault-local research agent",
        }),
      ],
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<MentionAutocomplete {...baseProps} />);
    await waitFor(() => {
      expect(screen.getByTestId("mention-row-user-fox")).toBeInTheDocument();
    });
  });

  test("archived agent is filtered out of suggestions", async () => {
    mockUseAgents.mockReturnValue({
      agents: [
        makeRuntimeAgent({
          slug: "active-one",
          name: "active-one",
          description: "Visible",
        }),
        makeRuntimeAgent({
          slug: "archived-one",
          name: "archived-one",
          description: "Should be hidden",
          isArchived: true,
        }),
      ],
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<MentionAutocomplete {...baseProps} />);
    await waitFor(() => {
      expect(screen.getByTestId("mention-row-active-one")).toBeInTheDocument();
    });
    expect(
      screen.queryByTestId("mention-row-archived-one"),
    ).not.toBeInTheDocument();
  });

  test("falls back to AGENT_REGISTRY (pickable-only) when runtime list is empty", () => {
    // mockUseAgents already returns an empty list by default (beforeEach),
    // with isLoading: false — i.e. a genuine empty catalog, not cold mount.
    render(<MentionAutocomplete {...baseProps} maxItems={50} />);
    expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
    // Stage B: the fallback is FILTERED to chat-pickable entries — internal
    // subagent helpers from the build-time registry must never render.
    expect(
      screen.queryByTestId("mention-row-action-planning-agent"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByTestId("mention-row-code-developer"),
    ).not.toBeInTheDocument();
    // A persona built-in (visibility 'both') IS rendered.
    expect(screen.getByTestId("mention-row-zoe")).toBeInTheDocument();
  });

  test("shows a loading row (not the registry) while the first fetch is in flight", () => {
    mockUseAgents.mockReturnValue({
      agents: [] as Agent[],
      isLoading: true,
      error: null,
      refetch: async () => undefined,
    });

    render(<MentionAutocomplete {...baseProps} />);
    expect(screen.getByTestId("mention-loading")).toBeInTheDocument();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  test("query filters across the merged runtime list", () => {
    mockUseAgents.mockReturnValue({
      agents: [
        makeRuntimeAgent({
          slug: "user-fox",
          name: "user-fox",
          description: "Custom research helper",
        }),
        makeRuntimeAgent({
          slug: "user-cat",
          name: "user-cat",
          description: "Unrelated automation",
        }),
      ],
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<MentionAutocomplete {...baseProps} query="fox" />);
    expect(screen.getByTestId("mention-row-user-fox")).toBeInTheDocument();
    expect(
      screen.queryByTestId("mention-row-user-cat"),
    ).not.toBeInTheDocument();
  });
});

describe("MentionAutocomplete picker visibility filter (VAL-010)", () => {
  const baseProps = {
    isOpen: true,
    query: "",
    selectedIndex: 0,
    onSelect: () => undefined,
    onClose: () => undefined,
  };

  test("excludes subagent-only agents from the rendered options", async () => {
    mockUseAgents.mockReturnValue({
      agents: [
        makeRuntimeAgent({ slug: "chatty", name: "Chatty", visibility: "chat" }),
        makeRuntimeAgent({ slug: "dual", name: "Dual", visibility: "both" }),
        makeRuntimeAgent({
          slug: "code-developer",
          name: "Code Developer",
          visibility: "subagent",
        }),
      ],
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<MentionAutocomplete {...baseProps} />);
    await waitFor(() => {
      expect(screen.getByTestId("mention-row-chatty")).toBeInTheDocument();
    });
    expect(screen.getByTestId("mention-row-dual")).toBeInTheDocument();
    expect(
      screen.queryByTestId("mention-row-code-developer"),
    ).not.toBeInTheDocument();
  });

  test("includes 'chat' and 'both' agents in the rendered options", async () => {
    mockUseAgents.mockReturnValue({
      agents: [
        makeRuntimeAgent({ slug: "only-chat", name: "Only Chat", visibility: "chat" }),
        makeRuntimeAgent({ slug: "both-vis", name: "Both Vis", visibility: "both" }),
      ],
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<MentionAutocomplete {...baseProps} />);
    await waitFor(() => {
      expect(screen.getByTestId("mention-row-only-chat")).toBeInTheDocument();
    });
    expect(screen.getByTestId("mention-row-both-vis")).toBeInTheDocument();
  });
});
