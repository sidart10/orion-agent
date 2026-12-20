/**
 * Tests for ByokFailureBanner (VAL-031)
 *
 * The banner appears when the sidecar emits a `byokCredentialFailure` event,
 * and offers a one-click "use Orion Credits for now" action that calls
 * `credentialsSessionFallback`.
 *
 * Contract under test:
 *   - no event  -> nothing renders
 *   - on event  -> a banner renders naming the provider + reason
 *   - clicking "Use Orion Credits for now" calls credentialsSessionFallback
 *     with the failing provider, then dismisses the banner
 *   - clicking "Dismiss" hides the banner without calling the fallback IPC
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// =============================================================================
// Mocks
// =============================================================================

// `subscribeToByokCredentialFailure` is mocked to synchronously capture the
// handler so the test can drive the IPC event directly.
let capturedHandler:
  | ((payload: { provider: string; reason: "auth" | "quota" }) => void)
  | null = null;
const unlisten = vi.fn();

vi.mock("@/lib/ipc/credentials", () => ({
  subscribeToByokCredentialFailure: vi.fn(
    async (handler: (p: { provider: string; reason: "auth" | "quota" }) => void) => {
      capturedHandler = handler;
      return unlisten;
    },
  ),
  credentialsSessionFallback: vi.fn(async () => {}),
}));

import {
  subscribeToByokCredentialFailure,
  credentialsSessionFallback,
} from "@/lib/ipc/credentials";
import { ByokFailureBanner } from "@/components/credentials/ByokFailureBanner";

// =============================================================================
// Helpers
// =============================================================================

/** Render the banner and wait for the IPC subscription to be registered. */
async function renderBanner() {
  render(<ByokFailureBanner />);
  await waitFor(() => {
    expect(subscribeToByokCredentialFailure).toHaveBeenCalled();
    expect(capturedHandler).not.toBeNull();
  });
}

/** Drive a `byokCredentialFailure` event into the captured handler. */
function fireFailure(provider: string, reason: "auth" | "quota") {
  capturedHandler?.({ provider, reason });
}

// =============================================================================
// Tests
// =============================================================================

describe("ByokFailureBanner (VAL-031)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capturedHandler = null;
  });

  it("renders nothing before any credential-failure event", async () => {
    await renderBanner();
    expect(screen.queryByTestId("byok-failure-banner")).not.toBeInTheDocument();
  });

  it("renders a banner naming the provider when a failure event arrives", async () => {
    await renderBanner();
    fireFailure("anthropic", "auth");

    const banner = await screen.findByTestId("byok-failure-banner");
    expect(banner).toBeInTheDocument();
    expect(banner.textContent).toMatch(/Anthropic/);
    expect(banner.textContent).toMatch(/rejected your API key/i);
    expect(banner.textContent).toMatch(/Orion Credits/i);
  });

  it("shows the quota wording for a quota-reason failure", async () => {
    await renderBanner();
    fireFailure("openai", "quota");

    const banner = await screen.findByTestId("byok-failure-banner");
    expect(banner.textContent).toMatch(/OpenAI/);
    expect(banner.textContent).toMatch(/quota or rate limit/i);
  });

  it("calls credentialsSessionFallback with the failing provider on the action click", async () => {
    const user = userEvent.setup();
    await renderBanner();
    fireFailure("openrouter", "auth");

    const button = await screen.findByTestId("byok-failure-fallback-button");
    await user.click(button);

    await waitFor(() => {
      expect(credentialsSessionFallback).toHaveBeenCalledTimes(1);
      expect(credentialsSessionFallback).toHaveBeenCalledWith("openrouter");
    });
    // The banner dismisses itself once the fallback IPC resolves.
    await waitFor(() => {
      expect(
        screen.queryByTestId("byok-failure-banner"),
      ).not.toBeInTheDocument();
    });
  });

  it("dismisses without calling the fallback IPC when Dismiss is clicked", async () => {
    const user = userEvent.setup();
    await renderBanner();
    fireFailure("anthropic", "auth");

    await screen.findByTestId("byok-failure-banner");
    await user.click(screen.getByTestId("byok-failure-dismiss-button"));

    await waitFor(() => {
      expect(
        screen.queryByTestId("byok-failure-banner"),
      ).not.toBeInTheDocument();
    });
    expect(credentialsSessionFallback).not.toHaveBeenCalled();
  });

  it("dismisses the banner even when the fallback IPC rejects", async () => {
    vi.mocked(credentialsSessionFallback).mockRejectedValueOnce(
      new Error("ipc down"),
    );
    const user = userEvent.setup();
    await renderBanner();
    fireFailure("xai", "auth");

    const button = await screen.findByTestId("byok-failure-fallback-button");
    await user.click(button);

    await waitFor(() => {
      expect(
        screen.queryByTestId("byok-failure-banner"),
      ).not.toBeInTheDocument();
    });
  });
});
