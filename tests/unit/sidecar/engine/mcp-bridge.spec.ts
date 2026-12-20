import { describe, it, expect } from 'vitest';

// McpToolError + classifyMcpError are JS-side exports from a .mjs module.
// Their default-arg shapes (code = null, source = null, cause = null) cause
// TS to infer the option types as `null | undefined`, which would reject
// string code/source values in tests. Casting the import to `any` widens
// the call signatures back to the actual runtime contract:
//   new McpToolError(message: string, opts: {
//     code?: string|null, retryable?: boolean,
//     source?: string|null, cause?: Error|null
//   })
// All assertions still validate real runtime behavior of the lifted code.
import * as mcpBridge from '../../../../src-tauri/sidecar/engine/mcp-bridge.mjs';
const { McpToolError, classifyMcpError } = mcpBridge as any;

describe('mcp-bridge: McpToolError', () => {
  it('constructor sets all fields and name === "McpToolError"', () => {
    const orig = new Error('original');
    const err = new McpToolError('msg', {
      code: 'X',
      retryable: true,
      source: 'composio',
      cause: orig,
    });
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(McpToolError);
    expect(err.name).toBe('McpToolError');
    expect(err.message).toBe('msg');
    expect(err.code).toBe('X');
    expect(err.retryable).toBe(true);
    expect(err.source).toBe('composio');
  });

  it('preserves cause on the instance', () => {
    const orig = new Error('original cause');
    const err = new McpToolError('wrapped', { cause: orig });
    // ES2022 Error.cause is exposed via the .cause property
    expect(err.cause).toBe(orig);
  });
});

describe('mcp-bridge: classifyMcpError', () => {
  it('returns {retryable, code} from a McpToolError instance', () => {
    const err = new McpToolError('rate limited', {
      code: 'RATE_LIMIT',
      retryable: true,
    });
    expect(classifyMcpError(err)).toEqual({
      retryable: true,
      code: 'RATE_LIMIT',
    });
  });

  it('classifies raw {code: "RATE_LIMIT"} as retryable=true via code heuristic', () => {
    const result = classifyMcpError({ code: 'RATE_LIMIT' });
    expect(result.retryable).toBe(true);
    expect(result.code).toBe('RATE_LIMIT');
  });

  it('matches retryable=true via message regex when code is missing', () => {
    const result = classifyMcpError({ message: 'rate limit exceeded' });
    expect(result.retryable).toBe(true);
  });

  it('classifies raw {code: "BAD_REQUEST"} as retryable=false (permanent)', () => {
    const result = classifyMcpError({ code: 'BAD_REQUEST' });
    expect(result.retryable).toBe(false);
    expect(result.code).toBe('BAD_REQUEST');
  });
});

describe('mcp-bridge: extractMcpToolDefs consumes the raw-defs builders (Spec 2)', () => {
  it('produces raw defs for all 4 internal servers via buildXToolDefs — no SDK objects, handlers callable', async () => {
    const { extractMcpToolDefs } = mcpBridge as {
      extractMcpToolDefs: (
        deps: Record<string, unknown>,
      ) => Promise<Array<{ serverName: string; tools: Array<Record<string, unknown>> }>>;
    };
    const results = await extractMcpToolDefs({
      log: () => {},
      invoke: null, // cron shape — safeInvoke fallback must hold
      cwd: process.cwd(),
    });
    const serverNames = results.map((r) => r.serverName);
    expect(serverNames).toEqual(['orion', 'canvas', 'orion-tools']);
    for (const { tools } of results) {
      expect(tools.length).toBeGreaterThan(0);
      for (const def of tools) {
        expect(typeof def.name).toBe('string');
        expect(typeof def.handler).toBe('function');
        expect(def.schema).toBeTruthy();
      }
    }
    // Pi never sees spawn_session via extraction (fail-safe factory defaults).
    const orion = results.find((r) => r.serverName === 'orion')!;
    expect(orion.tools.map((t) => t.name)).not.toContain('spawn_session');
  }, 30_000);
});
