/**
 * Ask-the-Archive end-to-end integration (ISS-20260419-022 / S-8).
 *
 * Mounts <AskArchive /> with injected `ask` mock. Verifies:
 *
 *   - Question input pre-fills with the canonical example
 *   - Clicking Ask invokes the orchestrator with the trimmed query
 *   - While loading, the loading placeholder renders
 *   - On resolve, the answer prose + numbered footnotes + accept seams appear
 *   - Superscripts in the body map to footnote ids (`fn-{N}`)
 *   - Regenerate re-invokes with forceRefresh=true
 *   - Pin calls `pin` and flips the label to "Pinned"
 *   - Report calls `report`
 *   - LLM failure → readable error message (no crash)
 *   - No italics / bold / bullets rendered in the answer DOM
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@testing-library/react";

import { AskArchive } from "@/components/memory";
import type { AskArchiveResult } from "@/lib/memory/askArchive";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function okResult(): AskArchiveResult {
  return {
    answer: [
      "You spent the first quarter of the year treating Acme as a classic enterprise motion.¹ By April, two of your notes record a clear pivot.",
      "By June the shift had spread past positioning. You cut two features that had been scoped in January.² The argument became obvious.",
      "Between June and September the tone of your writing changes. The September notes are confident and mostly about where the product disappoints.³ You stopped writing about Acme as a launch.",
    ].join("\n\n"),
    citations: [
      {
        marker: "¹",
        index: 1,
        chunkId: "resource:acme-buyer-persona",
        entityName: "Acme — buyer persona revision",
        excerpt: "The interviews kept pointing to the operational user.",
        timestamp: "April 14",
      },
      {
        marker: "²",
        index: 2,
        chunkId: "project:acme-launch",
        entityName: "Scope cut — admin surface & SCIM",
        excerpt: "Reconcile-on-save covers 80% of the admin surface.",
        timestamp: "June 3",
      },
      {
        marker: "³",
        index: 3,
        chunkId: "resource:q3-retro",
        entityName: "Q3 retro — what changed about Acme",
        excerpt: "The product disappoints at the edges we used to ignore.",
        timestamp: "September 28",
      },
    ],
    generatedAt: "2026-04-19T20:00:00.000Z",
    modelUsed: "google/gemini-2.5-flash",
    fromCache: false,
    chunksRetrieved: 14,
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("AskArchive — happy path", () => {
  it("renders H1, caption, input, and example query", () => {
    render(<AskArchive ask={vi.fn()} pin={vi.fn()} report={vi.fn()} />);
    expect(screen.getByTestId("ask-archive-title")).toHaveTextContent(
      "Ask the Archive",
    );
    expect(screen.getByText(/in its own voice/i)).toBeInTheDocument();
    const input = screen.getByTestId("ask-input") as HTMLInputElement;
    expect(input.value).toContain("Acme launch");
  });

  it("shows loading state, then answer + citations + accept seams", async () => {
    const ask = vi.fn().mockResolvedValue(okResult());
    render(<AskArchive ask={ask} pin={vi.fn()} report={vi.fn()} />);

    fireEvent.click(screen.getByTestId("ask-submit"));

    // Loading appears briefly
    await waitFor(() => {
      expect(screen.queryByTestId("ask-loading")).toBeInTheDocument();
    });

    // Resolve → answer block
    await waitFor(() => {
      expect(screen.getByTestId("ask-answer-block")).toBeInTheDocument();
    });

    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toContain("Acme launch");

    // Prose is rendered
    const prose = screen.getByTestId("answer-prose");
    expect(prose).toBeInTheDocument();
    expect(prose.textContent).toContain("first quarter of the year");

    // 3 superscripts rendered as buttons
    expect(screen.getByTestId("citation-marker-1")).toBeInTheDocument();
    expect(screen.getByTestId("citation-marker-2")).toBeInTheDocument();
    expect(screen.getByTestId("citation-marker-3")).toBeInTheDocument();

    // Numbered footnotes with matching ids
    expect(screen.getByTestId("footnote-1")).toHaveAttribute("id", "fn-1");
    expect(screen.getByTestId("footnote-2")).toHaveAttribute("id", "fn-2");
    expect(screen.getByTestId("footnote-3")).toHaveAttribute("id", "fn-3");

    // Accept seams visible
    expect(screen.getByTestId("pin-answer")).toHaveTextContent("Pin answer");
    expect(screen.getByTestId("regenerate-answer")).toHaveTextContent(
      "Regenerate",
    );
    expect(screen.getByTestId("report-answer")).toHaveTextContent(
      "Report as wrong",
    );
    expect(screen.getByTestId("expiry-hint")).toHaveTextContent(/72 hours/i);
  });

  it("provenance row shows citation + chunk counts", async () => {
    const ask = vi.fn().mockResolvedValue(okResult());
    render(<AskArchive ask={ask} pin={vi.fn()} report={vi.fn()} />);
    fireEvent.click(screen.getByTestId("ask-submit"));
    await waitFor(() => {
      expect(screen.getByTestId("answer-provenance")).toBeInTheDocument();
    });
    const prov = screen.getByTestId("answer-provenance");
    expect(prov.textContent).toMatch(/3 citation/);
    expect(prov.textContent).toMatch(/14 chunks/);
  });
});

describe("AskArchive — accept seams", () => {
  it("Regenerate invokes ask with forceRefresh=true", async () => {
    const ask = vi.fn().mockResolvedValue(okResult());
    render(<AskArchive ask={ask} pin={vi.fn()} report={vi.fn()} />);
    fireEvent.click(screen.getByTestId("ask-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("ask-answer-block")).toBeInTheDocument(),
    );
    expect(ask).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("regenerate-answer"));
    await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
    expect(ask.mock.calls[1][1]).toMatchObject({ forceRefresh: true });
  });

  it("Pin invokes pin and flips label to 'Pinned'", async () => {
    const ask = vi.fn().mockResolvedValue(okResult());
    const pin = vi.fn().mockResolvedValue("mem_pinned_1");
    render(<AskArchive ask={ask} pin={pin} report={vi.fn()} />);
    fireEvent.click(screen.getByTestId("ask-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("ask-answer-block")).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("pin-answer"));
    await waitFor(() => expect(pin).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("pin-answer")).toHaveTextContent("Pinned"),
    );
    // Expiry hint flips too
    expect(screen.getByTestId("expiry-hint")).toHaveTextContent(
      /Pinned to memory/i,
    );
  });

  it("Report invokes report callback", async () => {
    const ask = vi.fn().mockResolvedValue(okResult());
    const report = vi.fn().mockResolvedValue("mem_feedback_1");
    render(<AskArchive ask={ask} pin={vi.fn()} report={report} />);
    fireEvent.click(screen.getByTestId("ask-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("ask-answer-block")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByTestId("report-answer"));
    await waitFor(() => expect(report).toHaveBeenCalledTimes(1));
  });
});

describe("AskArchive — error paths", () => {
  it("LLM failure renders a user-friendly error, not a crash", async () => {
    const ask = vi.fn().mockRejectedValue(new Error("network timeout"));
    render(<AskArchive ask={ask} pin={vi.fn()} report={vi.fn()} />);
    fireEvent.click(screen.getByTestId("ask-submit"));
    await waitFor(() => {
      expect(screen.getByTestId("ask-error")).toBeInTheDocument();
    });
    // Error message is human-readable
    expect(screen.getByTestId("ask-error").textContent).toBeTruthy();
  });

  it("empty input disables Ask button", () => {
    render(
      <AskArchive
        initialQuery=""
        ask={vi.fn()}
        pin={vi.fn()}
        report={vi.fn()}
      />,
    );
    const submit = screen.getByTestId("ask-submit") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
  });
});

describe("AskArchive — voice / typography guard", () => {
  it("rendered prose contains no bullet characters or emoji", async () => {
    const ask = vi.fn().mockResolvedValue(okResult());
    render(<AskArchive ask={ask} pin={vi.fn()} report={vi.fn()} />);
    fireEvent.click(screen.getByTestId("ask-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("answer-prose")).toBeInTheDocument(),
    );
    const text = screen.getByTestId("answer-prose").textContent ?? "";
    expect(text).not.toMatch(/^\s*[-•*]\s/m); // bullet-prefixed line
    expect(text).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u); // any emoji
    // straight quotes only
    expect(text).not.toMatch(/[\u2018\u2019\u201C\u201D]/);
  });

  it("answer prose has no <em>, <strong>, <i>, or <b> tags", async () => {
    const ask = vi.fn().mockResolvedValue(okResult());
    render(<AskArchive ask={ask} pin={vi.fn()} report={vi.fn()} />);
    fireEvent.click(screen.getByTestId("ask-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("answer-prose")).toBeInTheDocument(),
    );
    const prose = screen.getByTestId("answer-prose");
    expect(prose.querySelector("em")).toBeNull();
    expect(prose.querySelector("strong")).toBeNull();
    expect(prose.querySelector("i")).toBeNull();
    expect(prose.querySelector("b")).toBeNull();
  });
});
