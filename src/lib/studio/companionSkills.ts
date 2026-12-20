/**
 * companionSkills — the browser-safe T2 allowlist + trigger helper for the
 * fetch-at-Add companion-skill installer (MCP connector epic, Increment D).
 *
 * When a user adds a connector from the Studio "Browse connectors" gallery, and
 * that connector's `companionSkill` is a REAL vendored skill, Orion fetches the
 * skill from the pinned Shopify AI-Toolkit repo and writes it into the user's
 * vault (`{vault}/.orion/skills/<slug>/`). This module owns the FRONTEND half of
 * the gate: which `companionSkill` slugs are vault-installable, and the small
 * testable trigger helper `ToolsTab` calls after a successful Add.
 *
 * The actual fetch + telemetry-strip + write happens in the sidecar
 * (`src-tauri/sidecar/plugins/companion-skill-installer.mjs`), reached via the
 * `install_companion_skill` Rust IPC command. That module owns its OWN identical
 * VENDORED_SKILLS allowlist and re-gates the write (defense in depth — the
 * sidecar never trusts the caller). `tests/unit/lib/companion-skills.spec.ts`
 * locks the two allowlists in parity AND asserts this set ⊆ the catalog's real
 * `companionSkill` survivors.
 *
 * T2 invariant (premortem): gate on THIS explicit allowlist — NEVER on
 * `companionSkill != null`. Several catalog `companionSkill` values were
 * fabricated and nulled (see scripts/update-mcp-catalog.mjs). `composio` is a
 * real catalog companionSkill but a DEV workspace skill, NOT vault-installable —
 * so it is deliberately ABSENT here.
 */

import type { ConnectorCatalogEntry } from "./connectorCatalog";

/**
 * The companion-skill slugs Orion will vault-install on connector Add. Mirrors
 * `VENDORED_SKILLS` keys in the sidecar installer (parity locked by test). Both
 * resolve to real, telemetry-stripped Shopify AI-Toolkit skills.
 */
export const VENDORED_COMPANION_SKILLS = new Set<string>([
  "shopify-dev",
  "shopify-storefront-graphql",
]);

/** True iff `slug` is a vault-installable vendored companion skill (T2 gate). */
export function isVendoredCompanionSkill(slug: string | null | undefined): slug is string {
  return typeof slug === "string" && VENDORED_COMPANION_SKILLS.has(slug);
}

/** Side-effect callbacks for {@link maybeInstallCompanionSkill}. */
export interface CompanionSkillInstallDeps {
  /** Invoke the `install_companion_skill` IPC; resolves with the file count. */
  install: (slug: string) => Promise<{ files: number }>;
  /** Surface a successful install (AI-WITH-YOU: visible, never silent). */
  onResult: (slug: string, files: number) => void;
  /** Surface a non-fatal install failure (the connector was still added). */
  onError: (slug: string, message: string) => void;
}

/**
 * After a connector is successfully added, install its companion skill IFF the
 * skill is in the vendored allowlist (T2). A no-op for connectors with no
 * companion skill or a non-vendored one. Install failure is non-fatal — the
 * connector is already added — and is surfaced via `onError`, never thrown.
 *
 * Extracted from `ToolsTab` so the trigger decision is unit-testable without
 * rendering the whole tab.
 */
export async function maybeInstallCompanionSkill(
  entry: Pick<ConnectorCatalogEntry, "companionSkill">,
  deps: CompanionSkillInstallDeps,
): Promise<void> {
  const slug = entry.companionSkill;
  if (!isVendoredCompanionSkill(slug)) return;
  try {
    const { files } = await deps.install(slug);
    deps.onResult(slug, files);
  } catch (err) {
    deps.onError(slug, err instanceof Error ? err.message : String(err));
  }
}
