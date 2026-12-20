export const ALLOWED_PI_MCP_COLLISIONS = new Set(["knowledge_search"]);

function baseName(name) {
  if (!name || !String(name).includes("__")) return String(name || "");
  return String(name).split("__").pop();
}

/**
 * @param {{ piToolNames: Iterable<string>, internalServers: Array<{key:string,tools:Array<{name:string}>}> }} params
 * @returns {Array<{name:string, server:string}>}
 */
export function derivePiMcpCollisions({ piToolNames, internalServers }) {
  const piNames = new Set([...piToolNames].map(baseName).filter(Boolean));
  const collisions = [];

  for (const server of internalServers || []) {
    for (const tool of server.tools || []) {
      const name = baseName(tool?.name);
      if (!name || !piNames.has(name)) continue;
      collisions.push({ name, server: server.key });
    }
  }

  return collisions.sort((a, b) =>
    a.name === b.name
      ? a.server.localeCompare(b.server)
      : a.name.localeCompare(b.name),
  );
}

export function assertNoUnexpectedPiMcpCollisions(
  collisions,
  allowed = ALLOWED_PI_MCP_COLLISIONS,
) {
  const unexpected = collisions.filter(({ name }) => !allowed.has(name));
  if (unexpected.length === 0) return;
  const names = unexpected
    .map(({ name, server }) => `${server}/${name}`)
    .join(", ");
  throw new Error(
    `Unexpected Pi-core/MCP tool collision(s): ${names}. Add an explicit allow entry only after confirming Pi keeps the bare direct tool and prompt lint rejects the prefixed form.`,
  );
}
