/**
 * Orion Pi adapter registry (Spec 4 / mega-plan Task 6 Step 2).
 *
 * Owns the fixed adapter list for the @orion/pi-runtime package extension,
 * validates every adapter's required service methods BEFORE registering
 * anything, tracks each concrete tool/event/command name, rejects duplicate
 * names with ORION_PI_DUPLICATE_REGISTRATION, rejects empty/no-op
 * registrations, and appends a provenance receipt entry per adapter.
 *
 * Every adapter delegates to an existing Orion service passed through the
 * frozen runtime context — none reimplements memory, PARA, canvas,
 * permissions, billing, model switching, MCP, agent loading, sub-agent
 * coordination, or IPC emission. Host-side code may provide the service
 * implementations but may not register the same tools/hooks directly.
 *
 * Tool staging: pi.registerTool calls are BUFFERED until every adapter has
 * run, then each staged tool is wrapped by the permissions adapter's tool
 * guard (services.permissions.authorize — the per-query boundCanUseTool
 * closure) and registered on the real Pi extension API. This makes the
 * permissions wrap-every-tool contract order-independent: tools registered
 * by adapters after `permissions` in the list are wrapped too.
 */

import { memoryParaAdapter } from './memory-para.mjs';
import { canvasMcpAdapter } from './canvas-mcp.mjs';
import { mcpSurfaceAdapter } from './mcp-surface.mjs';
import { permissionsAdapter } from './permissions.mjs';
import { billingModelsAdapter } from './billing-models.mjs';
import { askUserQuestionAdapter } from './ask-user-question.mjs';
import { agentsSubagentsAdapter } from './agents-subagents.mjs';
import { lifecycleIpcAdapter } from './lifecycle-ipc.mjs';

export const SOURCE_PACKAGE = '@orion/pi-runtime';

const adapters = [
  memoryParaAdapter,
  canvasMcpAdapter,
  mcpSurfaceAdapter,
  permissionsAdapter,
  billingModelsAdapter,
  askUserQuestionAdapter,
  agentsSubagentsAdapter,
  lifecycleIpcAdapter,
];

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Resolve a dotted service method path (e.g. "mcp.callTool") to a function.
 * @returns {Function|null}
 */
function lookupServiceMethod(services, path) {
  let current = services;
  for (const segment of path.split('.')) {
    if (current == null) return null;
    current = current[segment];
  }
  return typeof current === 'function' ? current : null;
}

/**
 * Validate every adapter's required service methods up front so a missing
 * service fails the package load BEFORE any partial registration happens.
 */
function assertRequiredServices(services, adapterList = adapters) {
  for (const adapter of adapterList) {
    for (const path of adapter.requiredServices) {
      if (!lookupServiceMethod(services, path)) {
        throw codedError(
          'ORION_PI_ADAPTER_SERVICE_MISSING',
          `Adapter "${adapter.id}" requires service method "${path}" — the host must pass it through the runtime context`,
        );
      }
    }
  }
}

/**
 * Exact port of engine/mcp-bridge.mjs::ensureObjectRoot — object roots stay
 * as-is, oneOf/anyOf roots are HOISTED to `{type:'object', oneOf}`, and any
 * other root passes through UNCHANGED (never wrapped in a synthetic
 * envelope the serving MCP would reject).
 */
function ensureObjectRootSchema(schema) {
  if (schema.type === 'object') return schema;
  if (schema.oneOf || schema.anyOf) {
    return { type: 'object', oneOf: schema.oneOf || schema.anyOf };
  }
  return schema;
}

/**
 * Shared MCP proxy-tool factory. Matches the bridged route
 * (engine/mcp-bridge.mjs::bridgeExternalMcpTools) exactly:
 * `mcp__<server>__<name>` naming, ensureObjectRoot schema coercion,
 * promptSnippet, and the same error-envelope split — typed (McpToolError-
 * shaped, duck-typed on `code`) errors keep the raw message + code/
 * retryable/source details; generic errors get the `Error: ` prefix and
 * bare `{error: true}` details. Parity locked by
 * tests/unit/sidecar/engine/orion-runtime-package.spec.ts against
 * bridgeExternalMcpTools output for the same def.
 *
 * The service boundary (Spec 5 host wiring over engine/pi-mcp-services.mjs)
 * owns def normalization — defs reaching this factory must expose
 * `{ name, description?, inputSchema? }` with inputSchema already JSON
 * Schema. Internal raw defs carry a Zod `schema` instead: that is an
 * ENFORCED precondition, not a comment — an unnormalized def fails the
 * package load with ORION_PI_UNNORMALIZED_TOOL_DEF rather than silently
 * registering an empty parameter schema.
 *
 * @param {string} server
 * @param {{ name: string, description?: string, inputSchema?: object|null, schema?: unknown }} def
 * @param {{ mcp: { callTool: Function } }} services
 */
export function createMcpProxyTool(server, def, services) {
  const toolName = `mcp__${server}__${def.name}`;
  if (def.schema != null && def.inputSchema == null) {
    throw codedError(
      'ORION_PI_UNNORMALIZED_TOOL_DEF',
      `Tool def "${toolName}" carries a raw (Zod) schema without a normalized JSON-Schema inputSchema — the host service must normalize internal defs before they reach the package adapters`,
    );
  }
  let parameters = { type: 'object', properties: {} };
  if (def.inputSchema && typeof def.inputSchema === 'object') {
    const raw = { ...def.inputSchema };
    delete raw['$schema'];
    parameters = ensureObjectRootSchema(raw);
  }
  return {
    name: toolName,
    label: def.name.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    description: def.description || '',
    promptSnippet: `${toolName}: ${(def.description || '').slice(0, 120)}`,
    parameters,
    async execute(_toolCallId, params) {
      try {
        // Return the actual service result unchanged — the service surface
        // (pi-mcp-services.callTool) already produces normalized
        // success/denial envelopes that byte-match the bridged route.
        return await services.mcp.callTool(server, def.name, params || {});
      } catch (err) {
        if (err && err.code !== undefined) {
          // McpToolError-shaped (duck-typed on `code`, like the bridged
          // route's instanceof branch): raw message, typed details.
          return {
            content: [{ type: 'text', text: err.message }],
            details: {
              error: true,
              code: err.code,
              retryable: err.retryable,
              source: err.source,
            },
          };
        }
        return {
          content: [
            { type: 'text', text: `Error: ${err?.message ?? String(err)}` },
          ],
          details: { error: true },
        };
      }
    },
  };
}

/** @returns {Array<{name:string, description?:string, inputSchema?:object|null}>} */
export function normalizeToolDefList(defs) {
  if (!Array.isArray(defs)) return [];
  return defs.filter((def) => def && typeof def.name === 'string' && def.name.length > 0);
}

/**
 * Register every product adapter on the Pi extension API.
 *
 * @param {object} args
 * @param {object} args.pi - Pi ExtensionAPI (registerTool/on/...)
 * @param {object} args.services - frozen host service surface
 * @param {Array} args.registrationReceipt - receipt array (appended in place)
 * @param {Array} [args.registeredToolSink] - Spec 6 (A5 assert input):
 *   when provided, every GUARD-WRAPPED tool definition registered on the
 *   real Pi API is also pushed here — the exact objects the session will
 *   retain, so assertPiToolRegistration can check definition identity for
 *   package tools (brief M4 leg 4). Optional: the canary and older callers
 *   are untouched.
 */
export async function registerOrionAdapters({
  pi,
  services,
  registrationReceipt,
  registeredToolSink = null,
  // Test-only DI seam (the mcp-bridge `_extractMcpToolDefs` pattern): the
  // production adapter list is fixed above; specs probe registry guards
  // (empty registration, duplicate names) with synthetic adapters here.
  _adapters = adapters,
}) {
  if (!Array.isArray(registrationReceipt)) {
    throw codedError(
      'ORION_PI_ADAPTER_SERVICE_MISSING',
      'registerOrionAdapters requires a registrationReceipt array on the runtime context',
    );
  }
  assertRequiredServices(services, _adapters);

  const trackedNames = new Set();
  const stagedTools = [];
  let toolGuard = null;

  const track = (adapterId, kind, name) => {
    const key = `${kind}:${name}`;
    if (trackedNames.has(key)) {
      throw codedError(
        'ORION_PI_DUPLICATE_REGISTRATION',
        `Adapter "${adapterId}" attempted a duplicate ${kind} registration: "${name}"`,
      );
    }
    trackedNames.add(key);
  };

  for (const adapter of _adapters) {
    const capabilities = [];
    const trackedPi = {
      ...pi,
      registerTool(tool) {
        track(adapter.id, 'tool', tool.name);
        capabilities.push(`tool:${tool.name}`);
        stagedTools.push(tool);
      },
      on(event, handler) {
        track(adapter.id, 'event', `${adapter.id}:${event}`);
        capabilities.push(`event:${event}`);
        pi.on(event, handler);
      },
      registerCommand(name, options) {
        track(adapter.id, 'command', name);
        capabilities.push(`command:${name}`);
        pi.registerCommand(name, options);
      },
    };

    const result = (await adapter.register({ pi: trackedPi, services })) || {};
    if (Array.isArray(result.capabilities)) {
      for (const name of result.capabilities) {
        track(adapter.id, 'service', name);
        capabilities.push(name);
      }
    }
    if (typeof result.toolGuard === 'function') {
      toolGuard = result.toolGuard;
    }

    if (capabilities.length === 0) {
      throw codedError(
        'ORION_PI_EMPTY_REGISTRATION',
        `Adapter "${adapter.id}" registered no capabilities — empty/no-op registrations are rejected`,
      );
    }

    registrationReceipt.push({
      adapter: adapter.id,
      sourcePackage: SOURCE_PACKAGE,
      capabilities,
      ...(result.receiptExtras || {}),
    });
  }

  // Fail closed: every staged tool MUST pass through the permissions guard.
  if (typeof toolGuard !== 'function') {
    throw codedError(
      'ORION_PI_ADAPTER_SERVICE_MISSING',
      'permissions adapter did not install a tool guard — refusing to register unguarded tools',
    );
  }
  for (const tool of stagedTools) {
    const guarded = toolGuard(tool);
    pi.registerTool(guarded);
    if (Array.isArray(registeredToolSink)) registeredToolSink.push(guarded);
  }
}
