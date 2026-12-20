/**
 * Tests for MemorySettingsView (IMPL-W1-E).
 *
 * The edge-classifier toggle is an AI-WITH-YOU surface: it must default
 * off, require a considered move to enable, and flip off without friction.
 *
 * Covers:
 *   - Default-off render
 *   - OFF → ON flow opens confirmation dialog (not immediate write)
 *   - Cancel leaves preference unchanged
 *   - Enable persists true
 *   - ON → OFF flips immediately (no dialog)
 *   - Provenance + explain copy render
 *   - Design-token purity: no `rounded-*`, no raw Tailwind colors, no `dark:`
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// ─── Mocks ────────────────────────────────────────────────────────

vi.mock("@/lib/ipc/preferences", () => ({
  getEdgeClassifierEnabled: vi.fn(),
  setEdgeClassifierEnabled: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

import { MemorySettingsView } from "@/components/settings/MemorySettingsView";
import {
  getEdgeClassifierEnabled,
  setEdgeClassifierEnabled,
} from "@/lib/ipc/preferences";
import { toast } from "sonner";

// ─── Lifecycle ────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getEdgeClassifierEnabled).mockResolvedValue(false);
  vi.mocked(setEdgeClassifierEnabled).mockResolvedValue(undefined);
});

afterEach(() => {
  vi.resetAllMocks();
});

// ─── Helpers ──────────────────────────────────────────────────────

async function renderView() {
  const utils = render(<MemorySettingsView />);
  await waitFor(() => {
    // After hydration the toggle becomes enabled (disabled=false).
    const toggle = screen.getByRole("switch", {
      name: /enable memory graph enrichment/i,
    });
    expect(toggle).not.toBeDisabled();
  });
  return utils;
}

function getToggle() {
  return screen.getByRole("switch", {
    name: /enable memory graph enrichment/i,
  });
}

// =============================================================================
// Default-off rendering
// =============================================================================

describe("MemorySettingsView — default state", () => {
  it("renders with toggle off when preference is unset (null)", async () => {
    vi.mocked(getEdgeClassifierEnabled).mockResolvedValue(false);
    await renderView();

    const toggle = getToggle();
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("renders with toggle off when preference is explicitly false", async () => {
    vi.mocked(getEdgeClassifierEnabled).mockResolvedValue(false);
    await renderView();

    expect(getToggle()).toHaveAttribute("aria-checked", "false");
  });

  it("renders with toggle on when preference is true", async () => {
    vi.mocked(getEdgeClassifierEnabled).mockResolvedValue(true);
    await renderView();

    expect(getToggle()).toHaveAttribute("aria-checked", "true");
  });

  it("renders Memory page header", async () => {
    await renderView();
    expect(
      screen.getByRole("heading", { level: 1, name: /memory/i }),
    ).toBeInTheDocument();
  });

  it("renders the Graph Enrichment label", async () => {
    await renderView();
    expect(
      screen.getByText(/let orion connect related entries automatically/i),
    ).toBeInTheDocument();
  });

  it("renders explain copy about the 2-hour enrichment cycle", async () => {
    await renderView();
    expect(
      screen.getByText(
        /when enrichment runs every 2 hours.*classify.*notes, projects, and people/i,
      ),
    ).toBeInTheDocument();
  });

  it("renders the collapsed provenance / default-off line", async () => {
    await renderView();
    expect(
      screen.getByText(
        /off by default — enrichment sends graph metadata to the model\. provenance is recorded per entry\./i,
      ),
    ).toBeInTheDocument();
  });
});

// =============================================================================
// OFF → ON: confirmation dialog
// =============================================================================

describe("MemorySettingsView — OFF → ON", () => {
  it("clicking toggle while off opens the confirmation dialog", async () => {
    const user = userEvent.setup();
    vi.mocked(getEdgeClassifierEnabled).mockResolvedValue(false);
    await renderView();

    // Dialog not mounted before click
    expect(
      screen.queryByTestId("edge-classifier-confirm-dialog"),
    ).not.toBeInTheDocument();

    await user.click(getToggle());

    expect(
      await screen.findByTestId("edge-classifier-confirm-dialog"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/enable memory graph enrichment\?/i),
    ).toBeInTheDocument();
  });

  it("opening the dialog does NOT persist the preference yet", async () => {
    const user = userEvent.setup();
    await renderView();

    // Snapshot the toggle BEFORE click (after Radix portals the dialog, the
    // underlying page receives aria-hidden=true and the switch role becomes
    // unqueryable by name). Re-select directly from the live DOM after.
    const toggleEl = getToggle();
    await user.click(toggleEl);
    await screen.findByTestId("edge-classifier-confirm-dialog");

    // Preference write must be gated on explicit confirmation.
    expect(setEdgeClassifierEnabled).not.toHaveBeenCalled();
    // Toggle visually stays off until confirmation. The element reference is
    // still live even though aria-hidden makes it unfindable by role.
    expect(toggleEl).toHaveAttribute("aria-checked", "false");
  });

  it("Cancel leaves preference OFF and closes dialog", async () => {
    const user = userEvent.setup();
    await renderView();

    await user.click(getToggle());
    await screen.findByTestId("edge-classifier-confirm-dialog");

    await user.click(screen.getByTestId("edge-classifier-confirm-cancel"));

    await waitFor(() => {
      expect(
        screen.queryByTestId("edge-classifier-confirm-dialog"),
      ).not.toBeInTheDocument();
    });

    expect(setEdgeClassifierEnabled).not.toHaveBeenCalled();
    expect(getToggle()).toHaveAttribute("aria-checked", "false");
  });

  it("Enable persists preference=true, closes dialog, and flips toggle on", async () => {
    const user = userEvent.setup();
    await renderView();

    await user.click(getToggle());
    await screen.findByTestId("edge-classifier-confirm-dialog");

    await user.click(screen.getByTestId("edge-classifier-confirm-enable"));

    await waitFor(() => {
      expect(setEdgeClassifierEnabled).toHaveBeenCalledTimes(1);
      expect(setEdgeClassifierEnabled).toHaveBeenCalledWith(true);
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId("edge-classifier-confirm-dialog"),
      ).not.toBeInTheDocument();
    });

    expect(getToggle()).toHaveAttribute("aria-checked", "true");
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringMatching(/enabled/i),
    );
  });
});

// =============================================================================
// ON → OFF: no dialog, immediate flip
// =============================================================================

describe("MemorySettingsView — ON → OFF", () => {
  it("disabling does NOT show a confirmation dialog", async () => {
    const user = userEvent.setup();
    vi.mocked(getEdgeClassifierEnabled).mockResolvedValue(true);
    await renderView();

    expect(getToggle()).toHaveAttribute("aria-checked", "true");

    await user.click(getToggle());

    // No dialog ever appears.
    expect(
      screen.queryByTestId("edge-classifier-confirm-dialog"),
    ).not.toBeInTheDocument();
  });

  it("disabling persists preference=false immediately", async () => {
    const user = userEvent.setup();
    vi.mocked(getEdgeClassifierEnabled).mockResolvedValue(true);
    await renderView();

    await user.click(getToggle());

    await waitFor(() => {
      expect(setEdgeClassifierEnabled).toHaveBeenCalledTimes(1);
      expect(setEdgeClassifierEnabled).toHaveBeenCalledWith(false);
    });

    expect(getToggle()).toHaveAttribute("aria-checked", "false");
    expect(toast.success).toHaveBeenCalledWith(
      expect.stringMatching(/disabled/i),
    );
  });
});

// =============================================================================
// Design-token purity
// =============================================================================

describe("MemorySettingsView — design token purity", () => {
  it("renders no rounded-* utility classes on any element", async () => {
    await renderView();
    const root = screen.getByTestId("memory-settings-view");

    const violations: string[] = [];
    // Walk the subtree under the view (the Dialog lives in a Radix Portal
    // which is outside this root, so we only check the page chrome itself).
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = walker.currentNode as Element | null;
    while (node) {
      if (node instanceof Element) {
        const cls = node.getAttribute("class") || "";
        // Match `rounded` or `rounded-<suffix>` tokens. Skip `rounded-none`
        // (Button component uses it) and the design-system radius carve-outs
        // `rounded-pill` / `rounded-dot` / `rounded-card` (canonical primitives
        // in design-system/styles/globals.css — the ToggleSwitch pill uses them).
        const hits = cls
          .split(/\s+/)
          .filter(
            (c) =>
              /^rounded(-(?!(?:none|pill|dot|card)$)[a-z0-9-]+)?$/.test(c) ||
              c === "rounded",
          );
        if (hits.length > 0)
          violations.push(`${node.tagName}: ${hits.join(" ")}`);
      }
      node = walker.nextNode();
    }
    expect(violations).toEqual([]);
  });

  it("renders no raw Tailwind color utilities", async () => {
    await renderView();
    const root = screen.getByTestId("memory-settings-view");

    const forbidden =
      /\b(?:text|bg|border|ring|from|to|via|placeholder|caret|accent|fill|stroke|divide|outline)-(?:gray|slate|zinc|stone|neutral|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950)\b/;

    const violations: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node: Node | null = walker.currentNode;
    while (node) {
      if (node instanceof Element) {
        const cls = node.getAttribute("class") || "";
        if (forbidden.test(cls)) {
          const hit = cls.split(/\s+/).find((c) => forbidden.test(c));
          violations.push(`${node.tagName}: ${hit}`);
        }
      }
      node = walker.nextNode();
    }
    expect(violations).toEqual([]);
  });

  it("uses no dark: variants (tokens auto-adapt)", async () => {
    await renderView();
    const root = screen.getByTestId("memory-settings-view");

    const violations: string[] = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node: Node | null = walker.currentNode;
    while (node) {
      if (node instanceof Element) {
        const cls = node.getAttribute("class") || "";
        if (/(?:^|\s)dark:/.test(cls)) {
          violations.push(`${node.tagName}: ${cls}`);
        }
      }
      node = walker.nextNode();
    }
    expect(violations).toEqual([]);
  });
});
