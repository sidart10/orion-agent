/**
 * memory-para adapter — registers every `orion` memory/PARA proxy tool.
 *
 * Delegates to the host `services.mcp` surface (engine/pi-mcp-services.mjs
 * bound over the neutral catalog); invocation reaches
 * `services.mcp.callTool("orion", name, args)`. Never reimplements memory or
 * PARA logic.
 */

import { createMcpProxyTool, normalizeToolDefList } from './adapter-registry.mjs';

const SERVER = 'orion';

export const memoryParaAdapter = {
  id: 'memory-para',
  requiredServices: ['mcp.listTools', 'mcp.callTool'],
  async register({ pi, services }) {
    const defs = normalizeToolDefList(await services.mcp.listTools(SERVER));
    for (const def of defs) {
      pi.registerTool(createMcpProxyTool(SERVER, def, services));
    }
    // Spec 6: proxy-mode / restricted contexts legitimately expose an EMPTY
    // orion view (the compact `mcp` proxy stays host-registered). The view
    // itself is the capability — never an ORION_PI_EMPTY_REGISTRATION.
    if (defs.length === 0) {
      return { capabilities: ['memory-para:mcp-view'] };
    }
  },
};
