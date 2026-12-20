#!/usr/bin/env node
/**
 * Deterministic MCP release gates.
 *
 * This script is intentionally no-network by default. It checks the generated
 * connector catalog and read-only audit output so the removed registryCandidates
 * discovery lane cannot silently reappear (removed 2026-07-12 — the catalog
 * carries only curated connectors) and dev-only config cannot load as product
 * runtime config.
 *
 * Optional live canaries are separate proof: run `orion mcp probe --all` and
 * attach that output separately instead of mixing external availability into CI.
 */

import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { auditMcp } from "../src-tauri/sidecar/config/mcp-audit.mjs";

const DEFAULT_CATALOG = "src/lib/generated/mcp-connectors-catalog.json";

export function checkCatalogReleaseGates(catalog) {
  const errors = [];
  const connectors = Array.isArray(catalog?.connectors) ? catalog.connectors : [];
  const candidates = Array.isArray(catalog?.registryCandidates)
    ? catalog.registryCandidates
    : [];

  if (connectors.length === 0) errors.push("catalog.connectors must be non-empty");
  if (candidates.length > 0) {
    errors.push(
      `catalog.registryCandidates must be absent or empty (lane removed 2026-07-12), found ${candidates.length}`,
    );
  }

  for (const c of connectors) {
    const label = c?.slug || "<missing-slug>";
    const serialized = JSON.stringify(c);
    if (/\bsk-[A-Za-z0-9_-]{8,}/.test(serialized)) {
      errors.push(`${label}: connector contains a key-shaped plaintext secret`);
    }
    if (/\b(asdk_app|connector_|acct_)[A-Za-z0-9_-]+/.test(serialized)) {
      errors.push(`${label}: connector contains an account-id-shaped value`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      connectors: connectors.length,
      registryCandidates: candidates.length,
    },
  };
}

export function checkAuditReleaseGates(report) {
  const errors = [];
  const devSource = report.sources?.find((s) => s.source === "app-root-dev");
  if (devSource && devSource.loadedAtRuntime === true) {
    errors.push(".claude/mcp_config.json must remain dev-only unless devMode is explicit");
  }
  const devLoaded = (report.installed || []).filter((s) => s.source === "app-root-dev");
  if (devLoaded.length > 0) {
    errors.push(`dev-only MCP servers loaded into runtime: ${devLoaded.map((s) => s.name).join(", ")}`);
  }

  const registryTotal = report.catalog?.registryCandidates?.total ?? 0;
  if (registryTotal > 0) {
    errors.push(
      `audited catalog carries ${registryTotal} registry candidate(s); the lane was removed 2026-07-12 and must stay empty`,
    );
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      devConfigLoadedAtRuntime: devSource?.loadedAtRuntime === true,
      installedRuntimeServers: report.installed?.length ?? 0,
      registryCandidates: registryTotal,
    },
  };
}

export function runMcpReleaseGates({
  appRoot = process.cwd(),
  vaultRoot = null,
  catalogPath = resolve(appRoot, DEFAULT_CATALOG),
  env = process.env,
  liveCanaries = false,
} = {}) {
  if (!existsSync(catalogPath)) {
    return {
      ok: false,
      errors: [`catalog not found: ${catalogPath}`],
      catalog: null,
      audit: null,
      liveCanaries: liveCanaryStatus(liveCanaries),
    };
  }

  const catalog = JSON.parse(readFileSync(catalogPath, "utf-8"));
  const catalogGate = checkCatalogReleaseGates(catalog);
  const report = auditMcp({
    appRoot,
    vaultRoot,
    env,
    catalogPath,
    devMode: false,
  });
  const auditGate = checkAuditReleaseGates(report);
  const errors = [...catalogGate.errors, ...auditGate.errors];

  return {
    ok: errors.length === 0,
    errors,
    catalog: catalogGate.summary,
    audit: auditGate.summary,
    liveCanaries: liveCanaryStatus(liveCanaries),
  };
}

function liveCanaryStatus(requested) {
  return {
    status: requested ? "separate_external_proof_required" : "skipped",
    command: "node src-tauri/sidecar/cli/orion-cli.mjs mcp probe --all",
    note: requested
      ? "Live canaries are not part of deterministic CI; attach probe output separately."
      : "No network canaries run in the release gate.",
  };
}

function parseArgs(argv) {
  const out = {
    appRoot: process.cwd(),
    vaultRoot: null,
    catalogPath: resolve(process.cwd(), DEFAULT_CATALOG),
    json: false,
    liveCanaries: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") out.json = true;
    else if (arg === "--live-canaries") out.liveCanaries = true;
    else if (arg === "--app-root") out.appRoot = resolve(argv[++i]);
    else if (arg === "--vault-root") out.vaultRoot = resolve(argv[++i]);
    else if (arg === "--catalog") out.catalogPath = resolve(argv[++i]);
    else if (arg === "-h" || arg === "--help") {
      printUsage();
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return out;
}

function printUsage() {
  console.log(`Usage: node scripts/check-mcp-release-gates.mjs [--json] [--catalog PATH] [--app-root PATH] [--vault-root PATH] [--live-canaries]`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const result = runMcpReleaseGates(args);
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`MCP release gates: ${result.ok ? "PASS" : "FAIL"}`);
      console.log(`Catalog: ${result.catalog?.connectors ?? 0} curated, ${result.catalog?.registryCandidates ?? 0} registry candidates`);
      console.log(`Audit: ${result.audit?.installedRuntimeServers ?? 0} runtime servers, ${result.audit?.registryCandidates ?? 0} audited candidates`);
      console.log(`Live canaries: ${result.liveCanaries.status} (${result.liveCanaries.command})`);
      for (const err of result.errors) console.log(`  - ${err}`);
    }
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
