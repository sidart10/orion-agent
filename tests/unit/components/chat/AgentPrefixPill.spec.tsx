/**
 * AgentPrefixPill Tests — VAL-010
 *
 * Verifies the picker-visibility filter + the §5.1a paper-tiger fix:
 *   (a) opening the pill's dropdown EXCLUDES a `subagent`-only agent and
 *       INCLUDES `chat` / `both` agents (filtered RENDERED options).
 *   (c) PINNED-HELPER label resolution: when the bound slug belongs to a
 *       now-`subagent` agent, the pill still shows the agent's NAME (not the
 *       slug, not "Orion") because label resolution uses the UNFILTERED list.
 *
 * The pill delegates its dropdown rendering to <MentionAutocomplete>, which
 * reads useAgents itself; the pill's own useAgents call feeds resolveDisplayName.
 * Both must reflect the dropdown-vs-label split.
 */

import { describe, test, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

import type { Agent } from "@/lib/ipc/agents";
import type { UseAgentsReturn } from "@/hooks/useAgents";

// Hook mock — declared BEFORE the component import so the SUT picks up the
// mocked module. Default: no runtime agents.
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

// chatSettingsStore — selector-based zustand mock. `selectedAgentSlug` is set
// per-test via setMockSelectedSlug.
let mockSelectedAgentSlug: string | undefined = undefined;
const mockSetSelectedAgentSlug = vi.fn();
vi.mock("@/stores/chatSettingsStore", () => {
  const getState = () => ({
    selectedAgentSlug: mockSelectedAgentSlug,
    setSelectedAgentSlug: mockSetSelectedAgentSlug,
  });
  return {
    useChatSettingsStore: (selector?: (s: unknown) => unknown) => {
      const state = getState();
      return typeof selector === "function" ? selector(state) : state;
    },
  };
});

import { AgentPrefixPill } from "@/components/chat/AgentPrefixPill";

function makeAgent(overrides: Partial<Agent> = {}): Agent {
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

beforeEach(() => {
  mockSelectedAgentSlug = undefined;
  mockSetSelectedAgentSlug.mockReset();
  mockUseAgents.mockReturnValue({
    agents: [] as Agent[],
    isLoading: false,
    error: null,
    refetch: async () => undefined,
  });
});

describe("AgentPrefixPill dropdown visibility filter (VAL-010a)", () => {
  test("dropdown EXCLUDES subagent-only agents and INCLUDES chat/both", async () => {
    mockUseAgents.mockReturnValue({
      agents: [
        makeAgent({ slug: "chatty", name: "Chatty", visibility: "chat" }),
        makeAgent({ slug: "dual", name: "Dual", visibility: "both" }),
        makeAgent({
          slug: "code-developer",
          name: "Code Developer",
          visibility: "subagent",
        }),
      ],
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<AgentPrefixPill />);
    // Open the picker.
    fireEvent.click(screen.getByTestId("agent-prefix-pill"));

    await waitFor(() => {
      expect(screen.getByTestId("mention-row-chatty")).toBeInTheDocument();
    });
    expect(screen.getByTestId("mention-row-dual")).toBeInTheDocument();
    // subagent-only helper must NOT be pickable in the dropdown.
    expect(
      screen.queryByTestId("mention-row-code-developer"),
    ).not.toBeInTheDocument();
  });
});

describe("AgentPrefixPill Orion default row + picker UX (PLAN-agent-picker-selection-fix Stage A)", () => {
  const catalogAgents = [
    makeAgent({ slug: "user-fox", name: "user-fox", description: "Research helper" }),
    makeAgent({ slug: "user-cat", name: "user-cat", description: "Automation helper" }),
  ];

  test("Orion default row is pinned first and clears the binding on select", async () => {
    mockSelectedAgentSlug = "user-fox";
    mockUseAgents.mockReturnValue({
      agents: catalogAgents,
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<AgentPrefixPill />);
    fireEvent.click(screen.getByTestId("agent-prefix-pill"));

    await waitFor(() => {
      expect(
        screen.getByTestId("mention-row-__orion-default__"),
      ).toBeInTheDocument();
    });
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveTextContent("Orion");

    fireEvent.click(screen.getByTestId("mention-row-__orion-default__"));
    // Sentinel guard: the store receives undefined, never the sentinel slug.
    expect(mockSetSelectedAgentSlug).toHaveBeenCalledWith(undefined);
  });

  test("distinguishes the bundled general persona from the Orion default", async () => {
    render(<AgentPrefixPill />);
    fireEvent.click(screen.getByTestId("agent-prefix-pill"));

    const defaultRow = await screen.findByTestId(
      "mention-row-__orion-default__",
    );
    const generalRow = screen.getByTestId("mention-row-general");

    // Both identities remain selectable, but only the unbound default is named
    // "Orion". The focused `general` persona is labeled by its distinct role.
    expect(defaultRow.querySelector(".name")).toHaveTextContent("Orion");
    expect(generalRow.querySelector(".name")).toHaveTextContent(
      "Chief of Staff",
    );
    expect(screen.getAllByText("Orion", { selector: ".name" })).toHaveLength(1);
  });

  test("the legacy '×' clear button is gone (Orion row is the unbind affordance)", () => {
    mockSelectedAgentSlug = "user-fox";
    mockUseAgents.mockReturnValue({
      agents: catalogAgents,
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });
    render(<AgentPrefixPill />);
    expect(screen.queryByTestId("agent-prefix-clear")).not.toBeInTheDocument();
  });

  test("search input filters the list (and drops the pinned row when it doesn't match)", async () => {
    mockUseAgents.mockReturnValue({
      agents: catalogAgents,
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<AgentPrefixPill />);
    fireEvent.click(screen.getByTestId("agent-prefix-pill"));

    const input = await screen.findByTestId("agent-picker-search");
    fireEvent.change(input, { target: { value: "fox" } });

    expect(screen.getByTestId("mention-row-user-fox")).toBeInTheDocument();
    expect(
      screen.queryByTestId("mention-row-user-cat"),
    ).not.toBeInTheDocument();
    // "fox" doesn't match the Orion sentinel — pinned row filtered out too.
    expect(
      screen.queryByTestId("mention-row-__orion-default__"),
    ).not.toBeInTheDocument();
  });

  test("ArrowDown + Enter selects the highlighted row (keyboard contract)", async () => {
    mockUseAgents.mockReturnValue({
      agents: catalogAgents,
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<AgentPrefixPill />);
    fireEvent.click(screen.getByTestId("agent-prefix-pill"));
    await screen.findByTestId("mention-row-__orion-default__");

    // Index 0 = pinned Orion row; ArrowDown moves to the first catalog agent.
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter" });

    expect(mockSetSelectedAgentSlug).toHaveBeenCalledWith("user-fox");
  });

  test("more than 8 agents are all rendered (8-row cap lifted)", async () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      makeAgent({
        slug: `agent-${String(i).padStart(2, "0")}`,
        name: `Agent ${String(i).padStart(2, "0")}`,
      }),
    );
    mockUseAgents.mockReturnValue({
      agents: many,
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<AgentPrefixPill />);
    fireEvent.click(screen.getByTestId("agent-prefix-pill"));

    await waitFor(() => {
      expect(screen.getByTestId("mention-row-agent-11")).toBeInTheDocument();
    });
    // 12 catalog agents + the pinned Orion row.
    expect(screen.getAllByRole("option")).toHaveLength(13);
  });
});

describe("AgentPrefixPill pinned-helper label resolution (VAL-010c paper-tiger)", () => {
  test("label resolves the NAME of a pinned now-subagent agent (not slug/Orion)", () => {
    mockSelectedAgentSlug = "code-developer";
    mockUseAgents.mockReturnValue({
      agents: [
        makeAgent({
          slug: "code-developer",
          name: "Code Developer",
          // Now a pure subagent — would drop out of a fully-filtered list.
          visibility: "subagent",
        }),
      ],
      isLoading: false,
      error: null,
      refetch: async () => undefined,
    });

    render(<AgentPrefixPill />);

    // The pill label must still resolve the agent's display name from the
    // UNFILTERED list — dispatch still applies its prompt.
    const pill = screen.getByTestId("agent-prefix-pill");
    expect(pill).toHaveTextContent("Code Developer");
    expect(pill).not.toHaveTextContent("code-developer"); // not the raw slug
    expect(pill).not.toHaveTextContent("Orion"); // not the default fallback
  });

  test("label falls back to 'Orion' when no slug is bound", () => {
    mockSelectedAgentSlug = undefined;
    render(<AgentPrefixPill />);
    expect(screen.getByTestId("agent-prefix-pill")).toHaveTextContent("Orion");
  });
});
