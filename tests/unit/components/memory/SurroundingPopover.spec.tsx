/**
 * <SurroundingPopover /> unit tests (ISS-20260419-021 / S-6).
 *
 * Pure presentational — no Tauri, no LLM. Covers:
 *   - render states: loading / ready / error
 *   - prose **strong** token rendering
 *   - pin toast cycle (Pin → Pinned → disabled → Pin)
 *   - provenance caption chunk count
 *   - onOpen / onRegenerate handlers
 *   - NO italics anywhere in the rendered tree (BRAND rule_no_italics)
 *   - anchorRect null → no render
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  act,
  cleanup,
} from "@testing-library/react";

import { SurroundingPopover } from "@/components/memory/SurroundingPopover";
import type { NeighborhoodProseResult } from "@/lib/memory/neighborhoodProse";

function fakeRect(): DOMRect {
  return {
    top: 200,
    bottom: 220,
    left: 300,
    right: 400,
    width: 100,
    height: 20,
    x: 300,
    y: 200,
    toJSON: () => ({}),
  };
}

function fakeResult(
  overrides: Partial<NeighborhoodProseResult> = {},
): NeighborhoodProseResult {
  return {
    prose:
      "This decision sits at the center of your **Butler launch** work and connects to **seven** chunks across **three** projects. Closest sibling is the engine-routing decision.",
    citedChunkIds: ["c1", "c2", "c3"],
    neighborhoodContentHash: "deadbeef",
    generatedAt: "2026-04-19T19:00:00Z",
    fromCache: false,
    ...overrides,
  };
}

describe("<SurroundingPopover />", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    cleanup();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const baseProps = {
    entityId: "decision:sams-proposal",
    entityName: "Sam's proposal",
    entityKind: "decision",
    anchorRect: fakeRect(),
    onOpen: vi.fn(),
    onPin: vi.fn(),
    onRegenerate: vi.fn(),
  };

  it("returns null when anchorRect is null", () => {
    const { container } = render(
      <SurroundingPopover
        {...baseProps}
        anchorRect={null}
        state={{ kind: "loading" }}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the loading state with archive-reading label", () => {
    render(<SurroundingPopover {...baseProps} state={{ kind: "loading" }} />);
    expect(screen.getByTestId("popover-loading")).toBeInTheDocument();
    expect(screen.getByTestId("popover-loading")).toHaveTextContent(
      /Reading your archive/i,
    );
  });

  it("renders the error state with Retry link", () => {
    render(
      <SurroundingPopover
        {...baseProps}
        state={{ kind: "error", message: "boom" }}
      />,
    );
    const err = screen.getByTestId("popover-error");
    expect(err).toHaveTextContent(/unavailable right now/i);
    const retry = err.querySelector("button");
    expect(retry).not.toBeNull();
    fireEvent.click(retry!);
    expect(baseProps.onRegenerate).toHaveBeenCalled();
  });

  it("renders ready state with the entity name and kind chip", () => {
    render(
      <SurroundingPopover
        {...baseProps}
        state={{ kind: "ready", result: fakeResult() }}
      />,
    );
    const name = screen.getByTestId("popover-name");
    expect(name).toHaveTextContent("Sam's proposal");
    expect(name).toHaveTextContent(/decision/i);
  });

  it("renders **strong** tokens from the prose as <strong> elements", () => {
    render(
      <SurroundingPopover
        {...baseProps}
        state={{ kind: "ready", result: fakeResult() }}
      />,
    );
    const body = screen.getByTestId("popover-body");
    const strongs = body.querySelectorAll("strong");
    // "Butler launch", "seven", "three" — three strong tokens
    expect(strongs.length).toBe(3);
    expect(strongs[0].textContent).toBe("Butler launch");
    expect(strongs[1].textContent).toBe("seven");
    expect(strongs[2].textContent).toBe("three");
  });

  it("shows provenance caption with cited chunk count", () => {
    render(
      <SurroundingPopover
        {...baseProps}
        state={{ kind: "ready", result: fakeResult() }}
      />,
    );
    expect(screen.getByTestId("popover-provenance")).toHaveTextContent(
      /generated from 3 chunks · 2 hops/i,
    );
  });

  it("fires onOpen when the Open link is clicked", () => {
    render(
      <SurroundingPopover
        {...baseProps}
        state={{ kind: "ready", result: fakeResult() }}
      />,
    );
    fireEvent.click(screen.getByTestId("popover-open"));
    expect(baseProps.onOpen).toHaveBeenCalled();
  });

  it("cycles Pin → Pinned → disabled cooling → Pin", async () => {
    const onPin = vi.fn();
    render(
      <SurroundingPopover
        {...baseProps}
        onPin={onPin}
        state={{ kind: "ready", result: fakeResult() }}
      />,
    );
    const pinBtn = screen.getByTestId("popover-pin") as HTMLButtonElement;
    expect(pinBtn).toHaveTextContent(/^Pin$/);
    expect(pinBtn.disabled).toBe(false);

    fireEvent.click(pinBtn);
    expect(onPin).toHaveBeenCalledTimes(1);
    // Immediately after: label is Pinned + button disabled
    expect(pinBtn).toHaveTextContent(/Pinned/);
    expect(pinBtn.disabled).toBe(true);

    // After 1500ms: toast gone, still cooling → label flips back to "Pin" but disabled
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(pinBtn.disabled).toBe(true);

    // After another 1500ms (total 3000+): fully re-enabled
    await act(async () => {
      vi.advanceTimersByTime(1600);
    });
    expect(pinBtn.disabled).toBe(false);
  });

  it("fires onRegenerate when Regenerate clicked", () => {
    render(
      <SurroundingPopover
        {...baseProps}
        state={{ kind: "ready", result: fakeResult() }}
      />,
    );
    fireEvent.click(screen.getByTestId("popover-regenerate"));
    expect(baseProps.onRegenerate).toHaveBeenCalled();
  });

  it("applies no italic font-style to any element in the tree (BRAND rule)", () => {
    render(
      <SurroundingPopover
        {...baseProps}
        state={{ kind: "ready", result: fakeResult() }}
      />,
    );
    const root = screen.getByTestId("surrounding-popover");
    const nodes = root.querySelectorAll("*");
    for (const n of Array.from(nodes)) {
      const style = (n as HTMLElement).style;
      // We never inline-set italic; this guards against accidental future regressions.
      expect(style.fontStyle).not.toBe("italic");
    }
  });

  it("forwards onMouseEnter / onMouseLeave to the root popover container", () => {
    const onEnter = vi.fn();
    const onLeave = vi.fn();
    render(
      <SurroundingPopover
        {...baseProps}
        state={{ kind: "ready", result: fakeResult() }}
        onMouseEnter={onEnter}
        onMouseLeave={onLeave}
      />,
    );
    const root = screen.getByTestId("surrounding-popover");
    fireEvent.mouseEnter(root);
    expect(onEnter).toHaveBeenCalled();
    fireEvent.mouseLeave(root);
    expect(onLeave).toHaveBeenCalled();
  });
});
