/**
 * canvas-mcp adapter — registers canvas proxy tools.
 *
 * Delegates to the host `services.mcp` surface and returns the ACTUAL
 * canvas result unchanged (the service produces the normalized envelope).
 */

import { createMcpProxyTool, normalizeToolDefList } from './adapter-registry.mjs';

const SERVER = 'canvas';

export const canvasMcpAdapter = {
  id: 'canvas-mcp',
  requiredServices: ['mcp.listTools', 'mcp.callTool'],
  async register({ pi, services }) {
    const defs = normalizeToolDefList(await services.mcp.listTools(SERVER));
    for (const def of defs) {
      pi.registerTool(createMcpProxyTool(SERVER, def, services));
    }
    // Spec 6: proxy-mode / restricted contexts legitimately expose an EMPTY
    // canvas view (the compact `mcp` proxy stays host-registered). The view
    // itself is the capability — never an ORION_PI_EMPTY_REGISTRATION.
    if (defs.length === 0) {
      return { capabilities: ['canvas-mcp:mcp-view'] };
    }
  },
};
