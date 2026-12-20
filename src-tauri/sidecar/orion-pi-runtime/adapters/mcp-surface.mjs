/**
 * mcp-surface adapter — registers `orion-tools`, plugin script tools,
 * web (exa/firecrawl), and curated external MCP exactly once,
 * and records the catalog surface digest in the registration receipt.
 *
 * Service surface (Spec 2, engine/pi-mcp-services.mjs free functions bound
 * host-side): `mcp.listServers()`, `mcp.listTools(server)`,
 * `mcp.callTool(server, name, args)`, `mcp.surfaceDigest()` (returns the
 * precomputed secret-free STRING on the neutral catalog).
 *
 * SOLE REGISTRAR: in package mode (runPiSession packageProfile `standard`
 * and toolProfile not `none`, engine/pi-session-host.mjs),
 * `buildPiCustomTools` (engine/mcp-bridge.mjs)
 * runs with `packageMode: true` and returns the MCP groups as
 * `packageSurface` instead of registering them; these adapters are the only
 * registrar for those groups. (On proxy routes `packageSurface.internalGroups`
 * is empty: the internal tools stay behind the host `mcp` proxy tool.)
 * Registering them on both sides would
 * double-register every tool: the registry's
 * ORION_PI_DUPLICATE_REGISTRATION detection guards within-package dupes
 * only, so the host-vs-package seam is a wiring invariant.
 *
 * Def normalization (Spec 5 wiring): internal raw defs carry Zod schemas —
 * the host service must normalize them to JSON-Schema `inputSchema` before
 * they reach this adapter (see adapter-registry.mjs::createMcpProxyTool).
 *
 * The surface digest is recorded in the registration receipt. The same
 * catalog digest is also an execution-fingerprint input
 * (`mcpSurfaceDigest` in engine/pi-session-fingerprint.mjs).
 */

import { createMcpProxyTool, normalizeToolDefList } from './adapter-registry.mjs';

/** Servers owned by the dedicated memory-para / canvas-mcp adapters. */
const DEDICATED_SERVERS = new Set(['orion', 'canvas']);

export const mcpSurfaceAdapter = {
  id: 'mcp-surface',
  requiredServices: [
    'mcp.listServers',
    'mcp.listTools',
    'mcp.callTool',
    'mcp.surfaceDigest',
  ],
  async register({ pi, services }) {
    const servers = (await services.mcp.listServers()) || [];
    for (const server of servers) {
      if (DEDICATED_SERVERS.has(server)) continue;
      const defs = normalizeToolDefList(await services.mcp.listTools(server));
      for (const def of defs) {
        pi.registerTool(createMcpProxyTool(server, def, services));
      }
    }
    return {
      // Even with zero remaining servers the adapter's digest capture is a
      // real capability — the receipt carries the catalog identity.
      capabilities: ['mcp-surface:digest'],
      receiptExtras: { surfaceDigest: services.mcp.surfaceDigest() },
    };
  },
};
