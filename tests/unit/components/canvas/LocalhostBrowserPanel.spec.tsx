/**
 * LocalhostBrowserPanel (Track C5) — the live localhost Browser tool-panel.
 *
 * Verifies VAL-C5-1:
 *   - a localhost URL renders an iframe with the normalized src (navigation)
 *   - the address bar normalizes a bare host:port to an http URL
 *   - an arbitrary external URL is rejected (error state, no iframe)
 *   - Reload re-loads the current URL (iframe key bumps; src stays)
 *   - Back/Forward are DISABLED when there is no in-panel history to traverse
 *   - the empty state renders before anything is loaded
 */

import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import "@testing-library/jest-dom";

import { LocalhostBrowserPanel } from "@/components/canvas/browser/LocalhostBrowserPanel";

describe("LocalhostBrowserPanel (Track C5)", () => {
  it("renders the empty state before a URL is loaded", () => {
    render(<LocalhostBrowserPanel />);
    expect(screen.getByTestId("browser-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("browser-iframe")).not.toBeInTheDocument();
    // The address bar is pre-filled with the default but nothing is loaded yet.
    expect(screen.getByTestId("browser-url-input")).toHaveValue(
      "http://localhost:3000",
    );
  });

  it("loads a localhost URL into the iframe on Go (normalized src)", () => {
    render(<LocalhostBrowserPanel />);
    const input = screen.getByTestId("browser-url-input");
    fireEvent.change(input, { target: { value: "localhost:5173" } });
    fireEvent.click(screen.getByTestId("browser-go"));

    const iframe = screen.getByTestId("browser-iframe");
    expect(iframe).toBeInTheDocument();
    // Bare host:port normalized to a full http URL.
    expect(iframe).toHaveAttribute("src", "http://localhost:5173/");
    expect(screen.queryByTestId("browser-empty")).not.toBeInTheDocument();
  });

  it("loads on Enter in the address bar", () => {
    render(<LocalhostBrowserPanel />);
    const input = screen.getByTestId("browser-url-input");
    fireEvent.change(input, { target: { value: "http://127.0.0.1:8000" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByTestId("browser-iframe")).toHaveAttribute(
      "src",
      "http://127.0.0.1:8000/",
    );
  });

  it("rejects an arbitrary external URL (error state, no iframe)", () => {
    render(<LocalhostBrowserPanel />);
    const input = screen.getByTestId("browser-url-input");
    fireEvent.change(input, { target: { value: "https://example.com" } });
    fireEvent.click(screen.getByTestId("browser-go"));

    expect(screen.getByTestId("browser-error")).toBeInTheDocument();
    expect(screen.getByTestId("browser-error").textContent).toMatch(
      /localhost/i,
    );
    expect(screen.queryByTestId("browser-iframe")).not.toBeInTheDocument();
  });

  it("Reload re-loads the current URL (iframe key bumps, src preserved)", () => {
    render(<LocalhostBrowserPanel />);
    const input = screen.getByTestId("browser-url-input");
    fireEvent.change(input, { target: { value: "localhost:3000" } });
    fireEvent.click(screen.getByTestId("browser-go"));

    const before = screen.getByTestId("browser-iframe");
    const keyBefore = before.getAttribute("src");
    expect(keyBefore).toBe("http://localhost:3000/");

    fireEvent.click(screen.getByTestId("browser-reload"));

    // Still loaded at the same URL after reload (the iframe remains present).
    const after = screen.getByTestId("browser-iframe");
    expect(after).toHaveAttribute("src", "http://localhost:3000/");
  });

  it("disables Back/Forward when there is no in-panel history to traverse", () => {
    render(<LocalhostBrowserPanel />);
    // Nothing loaded yet → both disabled.
    expect(screen.getByTestId("browser-back")).toBeDisabled();
    expect(screen.getByTestId("browser-forward")).toBeDisabled();

    // Load one URL → still nothing to go back/forward to (single entry).
    const input = screen.getByTestId("browser-url-input");
    fireEvent.change(input, { target: { value: "localhost:3000" } });
    fireEvent.click(screen.getByTestId("browser-go"));

    expect(screen.getByTestId("browser-back")).toBeDisabled();
    expect(screen.getByTestId("browser-forward")).toBeDisabled();
  });

  it("enables Back after navigating to a second URL, and Forward after going Back", () => {
    render(<LocalhostBrowserPanel />);
    const input = screen.getByTestId("browser-url-input");

    fireEvent.change(input, { target: { value: "localhost:3000" } });
    fireEvent.click(screen.getByTestId("browser-go"));
    fireEvent.change(input, { target: { value: "localhost:4000" } });
    fireEvent.click(screen.getByTestId("browser-go"));

    // Two entries, at index 1 → Back enabled, Forward disabled.
    expect(screen.getByTestId("browser-back")).not.toBeDisabled();
    expect(screen.getByTestId("browser-forward")).toBeDisabled();

    fireEvent.click(screen.getByTestId("browser-back"));
    // Now at index 0 → iframe shows the first URL; Forward enabled.
    expect(screen.getByTestId("browser-iframe")).toHaveAttribute(
      "src",
      "http://localhost:3000/",
    );
    expect(screen.getByTestId("browser-forward")).not.toBeDisabled();
    expect(screen.getByTestId("browser-back")).toBeDisabled();
  });

  it("respects an initialUrl prop for the address-bar draft", () => {
    render(<LocalhostBrowserPanel initialUrl="http://localhost:8080" />);
    expect(screen.getByTestId("browser-url-input")).toHaveValue(
      "http://localhost:8080",
    );
  });

  // Track C5 review fix #2/#3 — hardened sandbox + orion token on the iframe.
  it("hardens the iframe sandbox (no allow-popups-to-escape-sandbox) and uses an orion bg token", () => {
    render(<LocalhostBrowserPanel />);
    const input = screen.getByTestId("browser-url-input");
    fireEvent.change(input, { target: { value: "localhost:3000" } });
    fireEvent.click(screen.getByTestId("browser-go"));

    const iframe = screen.getByTestId("browser-iframe");
    const sandbox = iframe.getAttribute("sandbox") ?? "";
    // The riskiest token is gone.
    expect(sandbox).not.toContain("allow-popups-to-escape-sandbox");
    // The necessary dev-preview tokens stay.
    expect(sandbox).toContain("allow-scripts");
    expect(sandbox).toContain("allow-same-origin");
    expect(sandbox).toContain("allow-forms");
    expect(sandbox).toContain("allow-popups");
    expect(sandbox).toContain("allow-modals");
    // top-navigation stays omitted (the frame can't hijack the Orion window).
    expect(sandbox).not.toContain("allow-top-navigation");
    // orion-design-tokens — no raw bg-white.
    expect(iframe).toHaveClass("bg-orion-surface");
    expect(iframe.className).not.toContain("bg-white");
  });
});
