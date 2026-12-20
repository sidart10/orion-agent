/**
 * Tests for src/lib/studio/companionSkills.ts — the browser-safe T2 allowlist +
 * the gallery-Add trigger helper (MCP connector epic, Increment D).
 *
 * Locks the three invariants that keep the install-on-Add feature honest:
 *   1. The trigger fires ONLY for vendored slugs (never on companionSkill != null).
 *   2. The frontend allowlist === the sidecar installer's VENDORED_SKILLS keys.
 *   3. Every vendored slug ⊆ the catalog's real `companionSkill` survivors.
 */

import { describe, it, expect, vi } from "vitest";
import {
  VENDORED_COMPANION_SKILLS,
  isVendoredCompanionSkill,
  maybeInstallCompanionSkill,
} from "@/lib/studio/companionSkills";
import catalog from "@/lib/generated/mcp-connectors-catalog.json";
// Sidecar installer's authoritative allowlist — parity must hold.
import { VENDORED_SKILLS } from "../../../src-tauri/sidecar/plugins/companion-skill-installer.mjs";

interface Connector {
  slug: string;
  companionSkill?: string | null;
}
const connectors = (catalog as { connectors: Connector[] }).connectors;

describe("companionSkills — VENDORED_COMPANION_SKILLS (T2 allowlist)", () => {
  it("is exactly {shopify-dev, shopify-storefront-graphql}", () => {
    expect([...VENDORED_COMPANION_SKILLS].sort()).toEqual([
      "shopify-dev",
      "shopify-storefront-graphql",
    ]);
  });

  it("isVendoredCompanionSkill admits only allowlisted slugs", () => {
    expect(isVendoredCompanionSkill("shopify-dev")).toBe(true);
    expect(isVendoredCompanionSkill("shopify-storefront-graphql")).toBe(true);
    // composio is a real catalog companionSkill but a DEV workspace skill — NOT installable.
    expect(isVendoredCompanionSkill("composio")).toBe(false);
    expect(isVendoredCompanionSkill("stripe-ops")).toBe(false);
    expect(isVendoredCompanionSkill(null)).toBe(false);
    expect(isVendoredCompanionSkill(undefined)).toBe(false);
  });

  it("matches the sidecar installer's VENDORED_SKILLS keys (parity)", () => {
    const sidecarKeys = Object.keys(VENDORED_SKILLS as Record<string, unknown>).sort();
    expect([...VENDORED_COMPANION_SKILLS].sort()).toEqual(sidecarKeys);
  });

  it("every vendored slug ⊆ the catalog's real companionSkill survivors", () => {
    const survivors = new Set(
      connectors.map((c) => c.companionSkill).filter((s): s is string => typeof s === "string"),
    );
    const orphans = [...VENDORED_COMPANION_SKILLS].filter((slug) => !survivors.has(slug));
    expect(
      orphans,
      `\nvendored skill(s) with no connector carrying that companionSkill:\n  ${orphans.join("\n  ")}\n` +
        `Either a connector must carry the companionSkill or the slug must leave the allowlist.\n`,
    ).toEqual([]);
  });
});

describe("companionSkills — maybeInstallCompanionSkill (gallery-Add trigger)", () => {
  it("installs + reports for an allowlisted companion skill", async () => {
    const install = vi.fn().mockResolvedValue({ files: 3 });
    const onResult = vi.fn();
    const onError = vi.fn();
    await maybeInstallCompanionSkill({ companionSkill: "shopify-dev" }, { install, onResult, onError });
    expect(install).toHaveBeenCalledExactlyOnceWith("shopify-dev");
    expect(onResult).toHaveBeenCalledWith("shopify-dev", 3);
    expect(onError).not.toHaveBeenCalled();
  });

  it("does NOT install for a non-allowlisted companionSkill (e.g. composio)", async () => {
    const install = vi.fn();
    const onResult = vi.fn();
    const onError = vi.fn();
    await maybeInstallCompanionSkill({ companionSkill: "composio" }, { install, onResult, onError });
    expect(install).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it("does NOT install when companionSkill is null", async () => {
    const install = vi.fn();
    await maybeInstallCompanionSkill(
      { companionSkill: null },
      { install, onResult: vi.fn(), onError: vi.fn() },
    );
    expect(install).not.toHaveBeenCalled();
  });

  it("surfaces a failure via onError (non-fatal — the connector is already added)", async () => {
    const install = vi.fn().mockRejectedValue(new Error("network down"));
    const onResult = vi.fn();
    const onError = vi.fn();
    await maybeInstallCompanionSkill(
      { companionSkill: "shopify-storefront-graphql" },
      { install, onResult, onError },
    );
    expect(onError).toHaveBeenCalledWith("shopify-storefront-graphql", "network down");
    expect(onResult).not.toHaveBeenCalled();
  });
});
