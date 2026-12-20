/**
 * permissions adapter — wraps EVERY registered package tool before
 * execution with the host authorization service.
 *
 * `services.permissions.authorize(toolName, input)` is the per-query
 * boundCanUseTool closure (query/build-permission-context.mjs — C1/C2/C3
 * invariants: per-query isolation, internalServers auto-trust, shared
 * deny-first resolver). Its decision envelope is
 * `{ behavior: 'allow', updatedInput } | { behavior: 'deny', message }`.
 * Recording is a SIDE EFFECT of authorize (resolveAndRecordToolAccess is
 * fused inside the closure) — there is deliberately NO standalone
 * `permissions.record` service (brief M8; the mega-plan's `record` row does
 * not exist in the real permission surface).
 *
 * SINGLE GATE (brief M8): in package mode this wrapper is the single
 * permission gate for package-registered tools; engine/pi-host-services.mjs
 * binds authorize to the per-query canUseTool closure (the two trusted
 * control-plane tools, spawn_subagent and ask_user_question, resolve
 * host-side there instead). Pi's built-in coding tools and host-registered
 * custom tools keep the composePiToolMiddleware chain (applied in
 * engine/pi-session.mjs).
 *
 * The registry applies `toolGuard` to every staged tool AFTER all adapters
 * have run, so tools registered by later adapters are wrapped too.
 */

export const permissionsAdapter = {
  id: 'permissions',
  requiredServices: ['permissions.authorize'],
  async register({ services }) {
    const authorize = services.permissions.authorize;
    const toolGuard = (tool) => {
      const originalExecute = tool.execute;
      return {
        ...tool,
        async execute(toolCallId, params, signal, onUpdate, ctx) {
          // B5 (#587): forward the tool-call id so a prompt raised here names
          // the transcript card it blocks.
          const decision = await authorize(tool.name, params, { toolCallId });
          if (!decision || decision.behavior !== 'allow') {
            return {
              content: [
                {
                  type: 'text',
                  text:
                    decision?.message ||
                    `Permission denied for tool "${tool.name}"`,
                },
              ],
              details: { permissionDenied: true, behavior: 'deny' },
            };
          }
          const effectiveParams =
            decision.updatedInput !== undefined ? decision.updatedInput : params;
          return originalExecute.call(
            this,
            toolCallId,
            effectiveParams,
            signal,
            onUpdate,
            ctx,
          );
        },
      };
    };
    return {
      capabilities: ['permissions:tool-guard'],
      toolGuard,
    };
  },
};
