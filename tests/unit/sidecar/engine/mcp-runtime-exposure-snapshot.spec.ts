import { describe, expect, it } from "vitest";

import {
  buildMcpRuntimeParitySnapshot,
  buildPiMcpExposureSnapshot,
  namespacedMcpToolName,
} from "../../../../src-tauri/sidecar/engine/mcp-runtime-exposure-snapshot.mjs";

describe("mcp runtime exposure snapshots", () => {
  it("namespaces MCP tool names with the engine-facing convention", () => {
    expect(namespacedMcpToolName("google-drive", "search")).toBe(
      "mcp__google-drive__search",
    );
  });

  it("classifies Pi flattened, proxy-equivalent, deferred, and engine-limit exposure", () => {
    const exposure = buildPiMcpExposureSnapshot({
      serverNames: ["exa", "todoist", "notion", "calendar", "exa"],
      tools: [{ name: "mcp" }, { name: "mcp__exa__search" }],
      externalMcpToolDefs: [
        {
          serverName: "exa",
          tools: [{ name: "search" }, { name: "crawl" }],
        },
      ],
      deferredOAuthServers: ["notion"],
      engineLimitServers: ["calendar"],
      externalProxyFallback: true,
      externalFlattenMax: 60,
      proxyInternalMcp: false,
    });

    expect(exposure.serverCount).toBe(4);
    expect(exposure.flattenedToolCount).toBe(2);
    expect(exposure.byServer.exa).toMatchObject({
      exposure: "flattened_named_tools",
      parityLabel: "pass",
      visibleTools: ["mcp__exa__search", "mcp__exa__crawl"],
    });
    expect(exposure.byServer.todoist).toMatchObject({
      exposure: "equivalent_via_proxy",
      parityLabel: "equivalent_via_proxy",
      visibleTools: ["mcp"],
      reason: "external_flatten_threshold_exceeded",
    });
    expect(exposure.byServer.notion).toMatchObject({
      exposure: "deferred",
      parityLabel: "deferred",
      visibleTools: [],
    });
    expect(exposure.byServer.calendar).toMatchObject({
      exposure: "engine_limit",
      parityLabel: "engine_limit",
      visibleTools: [],
    });
  });

  it("treats an omitted proxyInternalMcp flag as proxy-capable for legacy callers", () => {
    const exposure = buildPiMcpExposureSnapshot({
      serverNames: ["drive"],
      tools: [{ name: "mcp" }],
    });

    expect(exposure.byServer.drive).toMatchObject({
      exposure: "equivalent_via_proxy",
      parityLabel: "equivalent_via_proxy",
      reason: "pi_proxy_mode",
    });
  });

  it("builds a Claude-native vs Pi exposure parity table with explicit exception labels", () => {
    const piExposure = {
      byServer: {
        exa: {
          exposure: "flattened_named_tools",
          visibleTools: ["mcp__exa__search"],
          parityLabel: "pass",
        },
        todoist: {
          exposure: "equivalent_via_proxy",
          visibleTools: ["mcp"],
          parityLabel: "equivalent_via_proxy",
        },
        notion: {
          exposure: "deferred",
          visibleTools: [],
          parityLabel: "deferred",
        },
        calendar: {
          exposure: "engine_limit",
          visibleTools: [],
          parityLabel: "engine_limit",
        },
        pi_only: {
          exposure: "flattened_named_tools",
          visibleTools: ["mcp__pi_only__read"],
          parityLabel: "pass",
        },
      },
    };

    const snapshot = buildMcpRuntimeParitySnapshot({
      serverNames: ["exa", "todoist", "notion", "calendar", "missing", "pi_only"],
      claudeServers: {
        exa: {},
        todoist: {},
        notion: {},
        calendar: {},
        missing: {},
      },
      piExposure,
      skipReasons: {
        calendar: "engine_limit:max_named_tools",
      },
    });

    expect(snapshot.generatedAt).toEqual(expect.any(String));
    expect(snapshot.counts).toEqual({
      total: 6,
      pass: 1,
      equivalentViaProxy: 1,
      deferred: 1,
      engineLimit: 1,
      mismatch: 2,
    });
    expect(snapshot.servers.find((row: any) => row.server === "calendar")).toMatchObject({
      skipReason: "engine_limit:max_named_tools",
      parity: "engine_limit",
      claude: { exposure: "native_mcp", visibleTools: ["mcp__calendar__*"] },
      pi: { exposure: "engine_limit" },
    });
    expect(snapshot.servers.find((row: any) => row.server === "missing")).toMatchObject({
      parity: "mismatch",
      claude: { exposure: "native_mcp" },
      pi: { exposure: "excluded" },
    });
    expect(snapshot.servers.find((row: any) => row.server === "pi_only")).toMatchObject({
      parity: "mismatch",
      claude: { exposure: "excluded" },
      pi: { exposure: "flattened_named_tools" },
    });
  });
});
