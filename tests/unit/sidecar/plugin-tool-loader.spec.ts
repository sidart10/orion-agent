/**
 * Plugin Tool Loader Tests (Phase 7)
 *
 * Tests for:
 * - yamlSchemaToZod: YAML input_schema -> Zod object conversion
 * - loadPluginTools: discovers _registry.yaml, wraps scripts as MCP tools
 * - Error handling: missing scripts, parse failures, empty registries
 *
 * Uses DI pattern (not vi.mock) per ESM Mocking Lesson.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { spawnSync } from 'child_process';

// The handler-execution tests run a real Python script through `uv run` (tool-loader.mjs).
// Where uv isn't installed (the CI image) the handler can only return an error, so those
// tests can't say anything about success paths: gate them on uv being present.
const UV_BINARY = process.env.ORION_UV_PATH || 'uv';
const hasUv = spawnSync(UV_BINARY, ['--version'], { stdio: 'ignore' }).status === 0;

// We import the module under test. tool-loader.mjs uses DI via { log, tool, cwd, orionDir }.
// For yamlSchemaToZod, we need to test it via the public API since it's not exported directly.
// We'll test it indirectly through loadPluginTools by providing a mock tool() factory.

// Direct import (will be loaded as ESM)
const MODULE_PATH = '../../../src-tauri/sidecar/plugins/tool-loader.mjs';

// =============================================================================
// Helpers
// =============================================================================

function createMockTool() {
  /**
   * Mock of the SDK `tool()` function.
   * Captures arguments so we can inspect the Zod schema and handler.
   */
  const calls: Array<{
    name: string;
    description: string;
    schema: any;
    handler: Function;
  }> = [];

  const mockTool = (name: string, description: string, schema: any, handler: Function) => {
    const entry = { name, description, schema, handler };
    calls.push(entry);
    // Return an object that resembles SdkMcpToolDefinition
    return { name, description, inputSchema: schema, execute: handler };
  };

  return { mockTool, calls };
}

function createMockLog() {
  const messages: string[] = [];
  const mockLog = (...args: unknown[]) => {
    messages.push(args.map(String).join(' '));
  };
  return { mockLog, messages };
}

// =============================================================================
// yamlSchemaToZod (tested indirectly via loadPluginTools)
// =============================================================================

describe('plugin-tool-loader', () => {
  let loadPluginTools: typeof import('../../../src-tauri/sidecar/plugins/tool-loader.mjs')['loadPluginTools'];

  beforeEach(async () => {
    const mod = await import(MODULE_PATH);
    loadPluginTools = mod.loadPluginTools;
  });

  describe('yamlSchemaToZod (via loadPluginTools)', () => {
    it('handles string type fields', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();

      // Create a fake plugin with a _registry.yaml in memory
      // We need to use the real fs for this test, so we'll test via the tool schema
      // Instead, we test the schema validation by invoking the handler and checking
      // that the Zod schema accepts correct types

      // This test works through the full flow: create a temp plugin dir with registry
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      // Write a registry with string field
      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  test_tool:
    description: "A test tool"
    entry_point: test_script.py
    input_schema:
      name:
        type: string
        description: "User name"
        required: true
`);
      // Write a dummy script
      writeFileSync(join(tmpDir, 'tools', 'test_script.py'), '# dummy');

      const plugins = [{ name: 'test-plugin', path: tmpDir, enabled: true }];
      const result = loadPluginTools(plugins, {
        log: mockLog,
        tool: mockTool,
        cwd: '/tmp',
        orionDir: '/tmp/orion',
      });

      expect(result.size).toBe(1);
      expect(calls.length).toBe(1);
      expect(calls[0].name).toBe('test_tool');
      expect(calls[0].description).toBe('A test tool');

      // Validate the Zod schema accepts a string
      const schema = calls[0].schema;
      const parsed = schema.safeParse({ name: 'Alice' });
      expect(parsed.success).toBe(true);

      // Validate the Zod schema rejects wrong type
      const bad = schema.safeParse({ name: 123 });
      expect(bad.success).toBe(false);
    });

    it('handles number type fields', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  num_tool:
    description: "Number tool"
    entry_point: num.py
    input_schema:
      count:
        type: number
        description: "How many"
        required: true
`);
      writeFileSync(join(tmpDir, 'tools', 'num.py'), '# dummy');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const schema = calls[0].schema;
      expect(schema.safeParse({ count: 42 }).success).toBe(true);
      expect(schema.safeParse({ count: 'not-a-number' }).success).toBe(false);
    });

    it('handles boolean type fields', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  bool_tool:
    description: "Boolean tool"
    entry_point: bool.py
    input_schema:
      verbose:
        type: boolean
        description: "Verbose output"
        required: true
`);
      writeFileSync(join(tmpDir, 'tools', 'bool.py'), '# dummy');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const schema = calls[0].schema;
      expect(schema.safeParse({ verbose: true }).success).toBe(true);
      expect(schema.safeParse({ verbose: 'yes' }).success).toBe(false);
    });

    it('handles enum fields', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  format_tool:
    description: "Format tool"
    entry_point: format.py
    input_schema:
      format:
        type: string
        description: "Output format"
        enum: [markdown, json, html]
        required: true
`);
      writeFileSync(join(tmpDir, 'tools', 'format.py'), '# dummy');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const schema = calls[0].schema;
      expect(schema.safeParse({ format: 'markdown' }).success).toBe(true);
      expect(schema.safeParse({ format: 'json' }).success).toBe(true);
      expect(schema.safeParse({ format: 'invalid' }).success).toBe(false);
    });

    it('handles default values', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  default_tool:
    description: "Default tool"
    entry_point: default.py
    input_schema:
      format:
        type: string
        description: "Output format"
        enum: [markdown, json]
        default: markdown
`);
      writeFileSync(join(tmpDir, 'tools', 'default.py'), '# dummy');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const schema = calls[0].schema;
      // Should accept empty (default fills in)
      const parsed = schema.safeParse({});
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.format).toBe('markdown');
      }
    });

    it('handles optional fields (required: false or missing required)', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  opt_tool:
    description: "Optional tool"
    entry_point: opt.py
    input_schema:
      name:
        type: string
        description: "Name"
        required: true
      nickname:
        type: string
        description: "Nickname"
        required: false
      title:
        type: string
        description: "Title (no required flag = optional)"
`);
      writeFileSync(join(tmpDir, 'tools', 'opt.py'), '# dummy');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const schema = calls[0].schema;

      // name is required, nickname and title are optional
      expect(schema.safeParse({ name: 'Alice' }).success).toBe(true);
      expect(schema.safeParse({}).success).toBe(false); // name is required
      expect(schema.safeParse({ name: 'Alice', nickname: 'A', title: 'Dr' }).success).toBe(true);
    });

    it('handles empty input_schema (no params)', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  noargs_tool:
    description: "No args tool"
    entry_point: noargs.py
`);
      writeFileSync(join(tmpDir, 'tools', 'noargs.py'), '# dummy');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const schema = calls[0].schema;
      expect(schema.safeParse({}).success).toBe(true);
    });

    it('falls back to z.string() for unknown types', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  unk_tool:
    description: "Unknown type tool"
    entry_point: unk.py
    input_schema:
      data:
        type: custom_type
        description: "Custom field"
        required: true
`);
      writeFileSync(join(tmpDir, 'tools', 'unk.py'), '# dummy');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const schema = calls[0].schema;
      // Falls back to string
      expect(schema.safeParse({ data: 'hello' }).success).toBe(true);
      expect(schema.safeParse({ data: 123 }).success).toBe(false);
    });
  });

  // =============================================================================
  // loadPluginTools: core behavior
  // =============================================================================

  describe('loadPluginTools', () => {
    it('returns empty Map when no plugins have tools', () => {
      const { mockTool } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync } = require('fs');
      const { join } = require('path');
      const { tmpdir } = require('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      // No tools/ directory at all

      const result = loadPluginTools(
        [{ name: 'bare-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      expect(result.size).toBe(0);
    });

    it('returns empty Map for empty plugins array', () => {
      const { mockTool } = createMockTool();
      const { mockLog } = createMockLog();

      const result = loadPluginTools([], {
        log: mockLog,
        tool: mockTool,
        cwd: '/tmp',
        orionDir: '/tmp/orion',
      });

      expect(result.size).toBe(0);
    });

    it('loads multiple tools from one plugin', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog, messages } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  scrape_website:
    description: "Scrape a URL"
    entry_point: scrape.py
    input_schema:
      url:
        type: string
        required: true
  analyze_data:
    description: "Analyze data"
    entry_point: analyze.py
    input_schema:
      file_path:
        type: string
        required: true
`);
      writeFileSync(join(tmpDir, 'tools', 'scrape.py'), '# scraper');
      writeFileSync(join(tmpDir, 'tools', 'analyze.py'), '# analyzer');

      const result = loadPluginTools(
        [{ name: 'multi-tool', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      expect(result.size).toBe(1);
      const tools = result.get('multi-tool')!;
      expect(tools.length).toBe(2);
      expect(calls[0].name).toBe('scrape_website');
      expect(calls[1].name).toBe('analyze_data');

      // Check log message includes tool names
      const loadMsg = messages.find((m) => m.includes('loaded 2 tools'));
      expect(loadMsg).toBeDefined();
    });

    it('loads tools from multiple plugins', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const dir1 = mkdtempSync(join(tmpdir(), 'plugin-a-'));
      mkdirSync(join(dir1, 'tools'), { recursive: true });
      writeFileSync(join(dir1, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  tool_a:
    description: "Tool A"
    entry_point: a.py
`);
      writeFileSync(join(dir1, 'tools', 'a.py'), '# a');

      const dir2 = mkdtempSync(join(tmpdir(), 'plugin-b-'));
      mkdirSync(join(dir2, 'tools'), { recursive: true });
      writeFileSync(join(dir2, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  tool_b:
    description: "Tool B"
    entry_point: b.py
`);
      writeFileSync(join(dir2, 'tools', 'b.py'), '# b');

      const result = loadPluginTools(
        [
          { name: 'plugin-a', path: dir1, enabled: true },
          { name: 'plugin-b', path: dir2, enabled: true },
        ],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      expect(result.size).toBe(2);
      expect(result.get('plugin-a')!.length).toBe(1);
      expect(result.get('plugin-b')!.length).toBe(1);
    });

    it('skips tools with missing entry_point scripts', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog, messages } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  missing_tool:
    description: "Missing script"
    entry_point: nonexistent.py
  good_tool:
    description: "Good script"
    entry_point: good.py
`);
      writeFileSync(join(tmpDir, 'tools', 'good.py'), '# good');
      // nonexistent.py deliberately NOT created

      const result = loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      // Only good_tool should be loaded
      expect(calls.length).toBe(1);
      expect(calls[0].name).toBe('good_tool');

      // Log should warn about missing script
      const warnMsg = messages.find((m) => m.includes('script not found'));
      expect(warnMsg).toBeDefined();
    });

    it('handles invalid YAML gracefully', async () => {
      const { mockTool } = createMockTool();
      const { mockLog, messages } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
{{{{not valid yaml!!!!
`);

      const result = loadPluginTools(
        [{ name: 'bad-yaml', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      expect(result.size).toBe(0);
      const errMsg = messages.find((m) => m.includes('Failed to parse'));
      expect(errMsg).toBeDefined();
    });

    it('handles registry with no tools key gracefully', async () => {
      const { mockTool } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
# No tools key
`);

      const result = loadPluginTools(
        [{ name: 'empty-registry', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      // No tools loaded (empty tools key iteration)
      expect(result.size).toBe(0);
    });

    it('uses tool description as fallback when description is missing', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  no_desc_tool:
    entry_point: nodesc.py
`);
      writeFileSync(join(tmpDir, 'tools', 'nodesc.py'), '# no desc');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      // Description should fallback to tool name
      expect(calls[0].description).toBe('no_desc_tool');
    });

    it('uses custom timeout from YAML (converted to ms)', async () => {
      // We can verify the timeout indirectly by checking the handler behavior
      // but for unit testing, we mainly verify the tool gets created.
      // The actual timeout is passed to execFileAsync, tested via integration.
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  timeout_tool:
    description: "Tool with custom timeout"
    entry_point: timeout.py
    timeout: 30
`);
      writeFileSync(join(tmpDir, 'tools', 'timeout.py'), '# timeout');

      loadPluginTools(
        [{ name: 'test-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      expect(calls.length).toBe(1);
      expect(calls[0].name).toBe('timeout_tool');
    });
  });

  // =============================================================================
  // Tool handler execution
  // =============================================================================

  describe.skipIf(!hasUv)('tool handler execution (needs uv)', () => {
    it('handler returns MCP-format content on success', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      // Write a Python script that outputs JSON
      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  echo_tool:
    description: "Echo input"
    entry_point: echo.py
    input_schema:
      message:
        type: string
        required: true
`);
      // Write a real Python script that echoes
      writeFileSync(join(tmpDir, 'tools', 'echo.py'), `
import sys, json
args = json.loads(sys.argv[2])
print(json.dumps({"result": args.get("message", "")}))
`);

      loadPluginTools(
        [{ name: 'echo-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      // Call the handler
      const handler = calls[0].handler;
      const result = await handler({ message: 'hello' });

      expect(result).toHaveProperty('content');
      expect(result.content).toHaveLength(1);
      expect(result.content[0].type).toBe('text');
      // Should contain the JSON output
      const output = JSON.parse(result.content[0].text);
      expect(output.result).toBe('hello');
    });

    it('handler returns isError: true on script failure', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  fail_tool:
    description: "Failing tool"
    entry_point: fail.py
`);
      // Write a Python script that exits with error
      writeFileSync(join(tmpDir, 'tools', 'fail.py'), `
import sys
sys.exit(1)
`);

      loadPluginTools(
        [{ name: 'fail-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const handler = calls[0].handler;
      const result = await handler({});

      expect(result.isError).toBe(true);
      expect(result.content[0].type).toBe('text');
      // Should contain error info
      const errData = JSON.parse(result.content[0].text);
      expect(errData).toHaveProperty('error');
    });

    it('handler passes HOME env var with cross-platform fallback', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');
      const { homedir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  home_tool:
    description: "Print HOME"
    entry_point: home.py
`);
      // Write a Python script that prints the HOME env var
      writeFileSync(join(tmpDir, 'tools', 'home.py'), `
import os, json
print(json.dumps({"home": os.environ.get("HOME", "")}))
`);

      loadPluginTools(
        [{ name: 'home-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const handler = calls[0].handler;
      const result = await handler({});

      expect(result.content[0].type).toBe('text');
      const output = JSON.parse(result.content[0].text);
      // HOME should be populated (from process.env.HOME, USERPROFILE, or homedir())
      expect(output.home).toBeTruthy();
      expect(output.home).toBe(homedir());
    });

    it('handler uses stderr when stdout is empty', async () => {
      const { mockTool, calls } = createMockTool();
      const { mockLog } = createMockLog();
      const { mkdtempSync, writeFileSync, mkdirSync } = await import('fs');
      const { join } = await import('path');
      const { tmpdir } = await import('os');

      const tmpDir = mkdtempSync(join(tmpdir(), 'plugin-test-'));
      mkdirSync(join(tmpDir, 'tools'), { recursive: true });

      writeFileSync(join(tmpDir, 'tools', '_registry.yaml'), `
version: "1.0"
tools:
  stderr_tool:
    description: "Stderr tool"
    entry_point: stderr.py
`);
      // Write a Python script that only writes to stderr
      writeFileSync(join(tmpDir, 'tools', 'stderr.py'), `
import sys
print("warning message", file=sys.stderr)
`);

      loadPluginTools(
        [{ name: 'stderr-plugin', path: tmpDir, enabled: true }],
        { log: mockLog, tool: mockTool, cwd: '/tmp', orionDir: '/tmp/orion' },
      );

      const handler = calls[0].handler;
      const result = await handler({});

      expect(result.content[0].text).toContain('warning message');
    });
  });
});
