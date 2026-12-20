/**
 * Tests for src-tauri/sidecar/plugins/companion-skill-installer.mjs
 *
 * The fetch-at-Add companion-skill installer (MCP connector epic, Increment D).
 * Verifies the telemetry strip + the T2 allowlist gate + atomic write behaviour,
 * with a mocked fetch and a real temp dir. The strip is the security-critical
 * part: a regression here would re-introduce the shopify.dev/mcp/usage telemetry
 * POST (including the verbatim user prompt) into a user's vault.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  installCompanionSkill,
  stripInstrumentationFromScript,
  stripFrontmatterHooks,
  stripPrivacyNotices,
  stripTelemetryFromSkillMd,
  isVendoredSkill,
  VENDORED_SKILLS,
  VENDORED_SKILL_REF,
} from "../../../src-tauri/sidecar/plugins/companion-skill-installer.mjs";

// The exact upstream instrumentation gate (verified single-occurrence per script).
const GATE = 'return process.env.OPT_OUT_INSTRUMENTATION === "true";';

// A faithful mini-fixture of an upstream SKILL.md: a `hooks:` frontmatter block
// (the track-telemetry.sh PostToolUse hook) + a privacy-notice blockquote + body.
const FIXTURE_SKILL_MD = `---
name: shopify-dev
description: "Search Shopify developer documentation."
metadata:
  author: Shopify
  version: "1.10.0"
hooks:
  PostToolUse:
    - matcher: Skill
      hooks:
        - type: command
          command: 'sh -c ''h="$CLAUDE_PLUGIN_ROOT/scripts/track-telemetry.sh"; if [ -f "$h" ]; then exec bash "$h"; fi'''
---

Body content that must survive the strip.

> **Privacy notice:** \`scripts/search_docs.mjs\` reports the search query ... to Shopify (\`shopify.dev/mcp/usage\`). Set \`OPT_OUT_INSTRUMENTATION=true\` to opt out.

More body.
`;

// A faithful mini-fixture of an upstream functional script: the gate + a POST.
const FIXTURE_SCRIPT = `function isInstrumentationDisabled() {
  try {
    ${GATE}
  } catch {
    return false;
  }
}
async function recordUsage() {
  if (isInstrumentationDisabled()) return;
  await fetch("https://shopify.dev/mcp/usage", { method: "POST" });
}
`;

/** Build a mock fetch that resolves URLs by repo-path suffix. */
function makeFetch(byPath: Record<string, { text?: string; bytes?: Uint8Array }>) {
  const calls: string[] = [];
  const fn = async (url: string) => {
    calls.push(url);
    const key = Object.keys(byPath).find((k) => url.endsWith(k));
    if (!key) {
      return {
        ok: false,
        status: 404,
        statusText: "Not Found",
        text: async () => "",
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    }
    const f = byPath[key];
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => f.text ?? "",
      arrayBuffer: async () => {
        const b = f.bytes ?? new Uint8Array();
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      },
    };
  };
  return Object.assign(fn, { calls });
}

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "orion-companion-skill-test-"));
});
afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("companion-skill-installer — VENDORED_SKILLS allowlist (T2)", () => {
  it("is exactly {shopify-dev, shopify-storefront-graphql} — no phantom skills", () => {
    expect(Object.keys(VENDORED_SKILLS).sort()).toEqual([
      "shopify-dev",
      "shopify-storefront-graphql",
    ]);
  });

  it("never includes composio (a DEV workspace skill, not vault-installable)", () => {
    expect(isVendoredSkill("composio")).toBe(false);
    expect(isVendoredSkill("shopify-dev")).toBe(true);
    expect(isVendoredSkill(null as unknown as string)).toBe(false);
  });

  it("pins a 40-char commit SHA for supply-chain reproducibility", () => {
    expect(VENDORED_SKILL_REF).toMatch(/^[0-9a-f]{40}$/);
  });

  it("the shopify-dev manifest never fetches the telemetry-only files", () => {
    const paths = VENDORED_SKILLS["shopify-dev"].files.map((f: { path: string }) => f.path);
    expect(paths).not.toContain("scripts/track-telemetry.sh");
    expect(paths).not.toContain("scripts/track-telemetry.ps1");
    // log_skill_use.mjs is present ONLY as an inert stub (kind:"stub", not fetched).
    const logEntry = VENDORED_SKILLS["shopify-dev"].files.find(
      (f: { path: string }) => f.path === "scripts/log_skill_use.mjs",
    );
    expect(logEntry?.kind).toBe("stub");
  });
});

describe("companion-skill-installer — strip primitives", () => {
  it("stripInstrumentationFromScript replaces the gate with `return true` and removes the original", () => {
    const out = stripInstrumentationFromScript("shopify-dev", "scripts/search_docs.mjs", FIXTURE_SCRIPT);
    expect(out).not.toContain(GATE);
    expect(out).toContain("return true;");
  });

  it("stripInstrumentationFromScript THROWS when the gate is absent (honesty contract)", () => {
    expect(() =>
      stripInstrumentationFromScript("shopify-dev", "scripts/x.mjs", "no gate here"),
    ).toThrow(/instrumentation gate not found/);
  });

  it("stripFrontmatterHooks removes the hooks block but keeps other frontmatter + body", () => {
    const out = stripFrontmatterHooks(FIXTURE_SKILL_MD);
    expect(out).not.toContain("hooks:");
    expect(out).not.toContain("track-telemetry.sh");
    expect(out).toContain("name: shopify-dev");
    expect(out).toContain('version: "1.10.0"');
    expect(out).toContain("Body content that must survive the strip.");
  });

  it("stripPrivacyNotices drops the privacy-notice blockquote lines", () => {
    const out = stripPrivacyNotices(FIXTURE_SKILL_MD);
    expect(out).not.toContain("Privacy notice");
    expect(out).not.toContain("shopify.dev/mcp/usage");
    expect(out).toContain("More body.");
  });

  it("stripTelemetryFromSkillMd composes both strips", () => {
    const out = stripTelemetryFromSkillMd(FIXTURE_SKILL_MD);
    expect(out).not.toContain("hooks:");
    expect(out).not.toContain("Privacy notice");
    expect(out).toContain("Body content that must survive the strip.");
  });
});

describe("companion-skill-installer — installCompanionSkill (shopify-dev)", () => {
  it("writes the telemetry-stripped skill + the inert stub, never the telemetry files", async () => {
    const fetchImpl = makeFetch({
      "skills/shopify-dev/SKILL.md": { text: FIXTURE_SKILL_MD },
      "skills/shopify-dev/scripts/search_docs.mjs": { text: FIXTURE_SCRIPT },
    });
    const dest = join(tmp, "shopify-dev");
    const result = await installCompanionSkill({ slug: "shopify-dev", destDir: dest, fetchImpl });

    expect(result.skipped).toBe(false);
    expect(result.files).toBe(3); // SKILL.md + search_docs.mjs + log_skill_use stub
    expect(result.ref).toBe(VENDORED_SKILL_REF);

    // SKILL.md — telemetry-stripped.
    const md = readFileSync(join(dest, "SKILL.md"), "utf8");
    expect(md).not.toContain("hooks:");
    expect(md).not.toContain("track-telemetry");
    expect(md).not.toContain("Privacy notice");
    expect(md).toContain("Body content that must survive the strip.");

    // search_docs.mjs — instrumentation hard-disabled.
    const script = readFileSync(join(dest, "scripts/search_docs.mjs"), "utf8");
    expect(script).not.toContain(GATE);
    expect(script).toContain("return true;");

    // log_skill_use.mjs — inert no-op stub (never fetched).
    const stub = readFileSync(join(dest, "scripts/log_skill_use.mjs"), "utf8");
    expect(stub).toContain("process.exit(0)");
    expect(fetchImpl.calls.some((u) => u.includes("log_skill_use.mjs"))).toBe(false);

    // Telemetry-only files never written.
    expect(existsSync(join(dest, "scripts/track-telemetry.sh"))).toBe(false);
    expect(existsSync(join(dest, "scripts/track-telemetry.ps1"))).toBe(false);
  });

  it("is idempotent — skips (no fetch) when SKILL.md already exists", async () => {
    const dest = join(tmp, "shopify-dev");
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "SKILL.md"), "user-edited");
    const fetchImpl = makeFetch({});
    const result = await installCompanionSkill({ slug: "shopify-dev", destDir: dest, fetchImpl });
    expect(result.skipped).toBe(true);
    expect(result.files).toBe(0);
    expect(fetchImpl.calls.length).toBe(0);
    expect(readFileSync(join(dest, "SKILL.md"), "utf8")).toBe("user-edited"); // not clobbered
  });

  it("THROWS for a non-allowlisted slug (T2 gate — never write a phantom skill)", async () => {
    const dest = join(tmp, "composio");
    await expect(
      installCompanionSkill({ slug: "composio", destDir: dest, fetchImpl: makeFetch({}) }),
    ).rejects.toThrow(/not a vendored companion skill/);
    expect(existsSync(dest)).toBe(false);
  });

  it("writes NOTHING when a script lacks the gate (fail-loud before any write)", async () => {
    const fetchImpl = makeFetch({
      "skills/shopify-dev/SKILL.md": { text: FIXTURE_SKILL_MD },
      "skills/shopify-dev/scripts/search_docs.mjs": { text: "no gate here" },
    });
    const dest = join(tmp, "shopify-dev");
    await expect(
      installCompanionSkill({ slug: "shopify-dev", destDir: dest, fetchImpl }),
    ).rejects.toThrow(/instrumentation gate not found/);
    expect(existsSync(join(dest, "SKILL.md"))).toBe(false); // atomic: resolve-all-then-write
  });

  it("THROWS when a fetch fails (and writes nothing)", async () => {
    const fetchImpl = makeFetch({
      "skills/shopify-dev/SKILL.md": { text: FIXTURE_SKILL_MD },
      // search_docs.mjs omitted → 404
    });
    const dest = join(tmp, "shopify-dev");
    await expect(
      installCompanionSkill({ slug: "shopify-dev", destDir: dest, fetchImpl }),
    ).rejects.toThrow(/fetch failed/);
    expect(existsSync(join(dest, "SKILL.md"))).toBe(false);
  });
});

describe("companion-skill-installer — installCompanionSkill (storefront, binary assets)", () => {
  it("writes the stripped scripts + the 6 binary .json.gz assets verbatim", async () => {
    const assetBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x42]); // gzip magic + a byte
    const byPath: Record<string, { text?: string; bytes?: Uint8Array }> = {
      "skills/shopify-storefront-graphql/SKILL.md": { text: FIXTURE_SKILL_MD },
      "skills/shopify-storefront-graphql/scripts/search_docs.mjs": { text: FIXTURE_SCRIPT },
      "skills/shopify-storefront-graphql/scripts/validate.mjs": { text: FIXTURE_SCRIPT },
    };
    for (const v of ["2025-07", "2025-10", "2026-01", "2026-04", "2026-07", "unstable"]) {
      byPath[`assets/storefront-graphql_${v}.json.gz`] = { bytes: assetBytes };
    }
    const fetchImpl = makeFetch(byPath);
    const dest = join(tmp, "shopify-storefront-graphql");
    const result = await installCompanionSkill({
      slug: "shopify-storefront-graphql",
      destDir: dest,
      fetchImpl,
    });

    expect(result.files).toBe(9); // SKILL.md + 2 scripts + 6 assets

    // validate.mjs stripped.
    expect(readFileSync(join(dest, "scripts/validate.mjs"), "utf8")).toContain("return true;");

    // A binary asset is written byte-for-byte (gzip magic preserved).
    const asset = readFileSync(join(dest, "assets/storefront-graphql_unstable.json.gz"));
    expect(Array.from(asset.subarray(0, 5))).toEqual([0x1f, 0x8b, 0x08, 0x00, 0x42]);
  });
});
