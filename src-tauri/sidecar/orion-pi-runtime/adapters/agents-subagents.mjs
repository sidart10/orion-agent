/**
 * agents-subagents adapter — registers the agent catalog and the
 * `spawn_subagent` tool.
 *
 * `services.agents.list()` delegates to loadAgentCatalog
 * (engine/pi-agent-loader.mjs — archive+visibility filtered).
 *
 * Spec 6 (M6 — byte-parity with the live pi-tools contract): the registered
 * tool follows `services.subagents.describeTool()` when the host provides
 * it (the REAL pi-tools describeSpawnSubagentTool output — schema
 * {prompt (req), agentName?, systemPrompt?, mode?, chain?, parallel?,
 * options?}, description with the compact agent catalog embedded), and
 * `execute` passes the raw params through UNCHANGED to
 * `services.subagents.spawn(params, { signal, toolCallId })`, returning the
 * service's full tool-result envelope unchanged. Host-side the service
 * delegates to the real pi-tools spawn_subagent definition (containment
 * pre-checks, chain/parallel executors, result strings — all pi-tools' own
 * code; Contract 3: the branded RunPolicyContext stays inside the host
 * closure, never in the package). Background entrypoints receive the typed
 * unavailable result from the service (OQ3 — the tool is registered, the
 * service refuses; zero name-set delta).
 *
 * The inline fallback below serves contexts without describeTool (canary
 * stub services) and mirrors the pi-tools parameter surface.
 */

export const agentsSubagentsAdapter = {
  id: 'agents-subagents',
  requiredServices: ['agents.list', 'subagents.spawn'],
  async register({ pi, services }) {
    const agents = (await services.agents.list()) || [];
    const catalogLines = agents
      .map((agent) => `- ${agent?.name ?? 'unknown'}: ${agent?.description ?? ''}`)
      .join('\n');
    const described =
      typeof services.subagents.describeTool === 'function'
        ? services.subagents.describeTool()
        : null;
    const fallback = {
      name: 'spawn_subagent',
      label: 'Spawn Subagent',
      description: `Delegate a task to a named Orion agent (single, chain, or parallel mode).\n\nAvailable agents:\n${catalogLines}`,
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'Task prompt for the agent.' },
          agentName: { type: 'string', description: 'Agent to dispatch.' },
          systemPrompt: { type: 'string', description: 'Optional system prompt override.' },
          mode: {
            type: 'string',
            enum: ['single', 'chain', 'parallel'],
            description: 'Execution mode (default single).',
          },
          chain: {
            type: 'array',
            description: 'Chain step list (mode chain).',
            items: { type: 'object' },
          },
          parallel: {
            type: 'array',
            description: 'Parallel task list (mode parallel).',
            items: { type: 'object' },
          },
          options: { type: 'object', description: 'Executor options.' },
        },
        required: ['prompt'],
      },
    };
    pi.registerTool({
      ...(described || fallback),
      name: 'spawn_subagent',
      async execute(toolCallId, params, signal) {
        // M6: raw params through, full envelope back — the host service is
        // the single behavior home (real pi-tools definition).
        return services.subagents.spawn(params, { signal, toolCallId });
      },
    });
    return { receiptExtras: { agentCount: agents.length } };
  },
};
