/**
 * ToolPanelView `preview` case (Track C5) — the canvas `preview` tool-panel
 * renders the LIVE localhost Browser (replacing the C2/C5 placeholder stub).
 *
 * Asserts (VAL-C5-1):
 *   - type="preview" renders the LocalhostBrowserPanel (not the "coming in C5"
 *     stub)
 *   - the browser chrome (address bar) is present and a localhost URL loads
 *     into the iframe through the panel
 *   - non-delivered types still render the typed placeholder stub
 */

import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import "@testing-library/jest-dom";

import { ToolPanelView } from "@/components/canvas/ToolPanelView";

describe("ToolPanelView preview case (Track C5)", () => {
  it('renders the localhost Browser for type="preview" (not the C5 stub)', () => {
    render(<ToolPanelView type="preview" />);

    expect(screen.getByTestId("localhost-browser-panel")).toBeInTheDocument();
    expect(screen.getByTestId("browser-bar")).toBeInTheDocument();
    expect(screen.getByTestId("browser-url-input")).toBeInTheDocument();
    // The placeholder "coming in C5" stub is NOT present.
    expect(screen.queryByText(/coming in C5/i)).not.toBeInTheDocument();
  });

  it("loads a localhost URL through the preview panel (navigation)", () => {
    render(<ToolPanelView type="preview" />);

    const input = screen.getByTestId("browser-url-input");
    fireEvent.change(input, { target: { value: "localhost:3000" } });
    fireEvent.click(screen.getByTestId("browser-go"));

    expect(screen.getByTestId("browser-iframe")).toHaveAttribute(
      "src",
      "http://localhost:3000/",
    );
  });

  it("still renders the typed placeholder for non-delivered panel types", () => {
    render(<ToolPanelView type="terminal" />);
    expect(screen.getByText(/coming in C5/i)).toBeInTheDocument();
    expect(
      screen.queryByTestId("localhost-browser-panel"),
    ).not.toBeInTheDocument();
  });
});
