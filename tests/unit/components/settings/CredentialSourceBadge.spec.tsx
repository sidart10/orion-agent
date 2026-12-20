/**
 * Tests for CredentialSourceBadge — per-provider credential-source tag (VAL-024)
 *
 * Covers:
 *   • the badge renders `[Your <Provider>]` for a BYOK provider (gold) and
 *     `[Orion Credits]` for an Orion-Credits provider (faint)
 *   • the badge renders nothing for an unknown (undefined) source
 *   • `modelGroupToCredentialSlug` maps MODEL_REGISTRY group keys to the
 *     `credentials` IPC provider slug (claude→anthropic, openrouter family,
 *     ollama→null)
 */

import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  CredentialSourceBadge,
  modelGroupToCredentialSlug,
} from "@/components/settings/CredentialSourceBadge";

// =============================================================================
// VAL-024 — badge content per credential source
// =============================================================================

describe("CredentialSourceBadge — source rendering (VAL-024)", () => {
  it("renders '[Your <Provider>]' for a BYOK provider", () => {
    render(
      <CredentialSourceBadge source="byok" providerLabel="Anthropic" />,
    );
    const badge = screen.getByTestId("credential-source-badge");
    expect(badge).toHaveTextContent("Your Anthropic");
    expect(badge).toHaveAttribute("data-source", "byok");
  });

  it("renders '[Orion Credits]' for an Orion-Credits provider", () => {
    render(
      <CredentialSourceBadge
        source="orionCredits"
        providerLabel="OpenAI"
      />,
    );
    const badge = screen.getByTestId("credential-source-badge");
    expect(badge).toHaveTextContent("Orion Credits");
    expect(badge).toHaveAttribute("data-source", "orionCredits");
  });

  it("renders nothing when the source is unknown (undefined)", () => {
    render(
      <CredentialSourceBadge source={undefined} providerLabel="Google" />,
    );
    expect(
      screen.queryByTestId("credential-source-badge"),
    ).not.toBeInTheDocument();
  });

  it("uses gold text for a BYOK badge and faint text for Orion Credits", () => {
    const { rerender } = render(
      <CredentialSourceBadge source="byok" providerLabel="xAI" />,
    );
    expect(screen.getByTestId("credential-source-badge").className).toContain(
      "text-orion-gold",
    );

    rerender(
      <CredentialSourceBadge source="orionCredits" providerLabel="xAI" />,
    );
    expect(screen.getByTestId("credential-source-badge").className).toContain(
      "text-orion-fg-faint",
    );
  });
});

// =============================================================================
// VAL-024 — MODEL_REGISTRY group key → credential slug mapping
// =============================================================================

describe("modelGroupToCredentialSlug — group→slug mapping (VAL-024)", () => {
  it("maps the 'claude' group key to the 'anthropic' credential slug", () => {
    expect(modelGroupToCredentialSlug("claude")).toBe("anthropic");
  });

  it("maps OpenRouter-routed groups (zai/qwen/meta) to 'openrouter'", () => {
    expect(modelGroupToCredentialSlug("zai")).toBe("openrouter");
    expect(modelGroupToCredentialSlug("qwen")).toBe("openrouter");
    expect(modelGroupToCredentialSlug("meta")).toBe("openrouter");
  });

  it("maps the local 'ollama' group to null (no credential, no badge)", () => {
    expect(modelGroupToCredentialSlug("ollama")).toBeNull();
  });

  it("passes through a direct-provider group key unchanged", () => {
    expect(modelGroupToCredentialSlug("openai")).toBe("openai");
    expect(modelGroupToCredentialSlug("google")).toBe("google");
    expect(modelGroupToCredentialSlug("groq")).toBe("groq");
    expect(modelGroupToCredentialSlug("mistral")).toBe("mistral");
  });
});
