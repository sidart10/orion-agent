/**
 * CCW Flow Executor Tests
 *
 * Tests DAG building, topological sort, variable interpolation,
 * node execution via injected executeQuery callback, and state management.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';

// ── Test helpers ─────────────────────────────────────────────────────────

function makeTmpDir(): string {
  const dir = join(tmpdir(), `ccw-flow-exec-test-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

let mod: any;
let tmpVault: string;

beforeEach(async () => {
  vi.resetModules();
  tmpVault = makeTmpDir();
  process.env.ORION_VAULT_ROOT = tmpVault;
  mod = await import('../../../../src-tauri/sidecar/ccw/services/flow-executor.mjs');
});

afterEach(() => {
  delete process.env.ORION_VAULT_ROOT;
});

// ── interpolate ─────────────────────────────────────────────────────────

describe('interpolate', () => {
  it('replaces {{variable}} placeholders with values', () => {
    const result = mod.interpolate('Hello {{name}}, you are {{age}}', { name: 'Alice', age: 30 });
    expect(result).toBe('Hello Alice, you are 30');
  });

  it('supports nested dot notation', () => {
    const result = mod.interpolate('Result: {{prev.output}}', {
      prev: { output: 'success' },
    });
    expect(result).toBe('Result: success');
  });

  it('preserves unresolved placeholders', () => {
    const result = mod.interpolate('Hello {{missing}}', {});
    expect(result).toBe('Hello {{missing}}');
  });

  it('handles null and undefined variables gracefully', () => {
    const result = mod.interpolate('Value: {{x}}', { x: null });
    expect(result).toBe('Value: {{x}}');
  });

  it('JSON-stringifies object values', () => {
    const result = mod.interpolate('Data: {{obj}}', { obj: { a: 1 } });
    expect(result).toBe('Data: {"a":1}');
  });

  it('returns the template unchanged for non-string input', () => {
    expect(mod.interpolate(null, {})).toBeNull();
    expect(mod.interpolate(undefined, {})).toBeUndefined();
    expect(mod.interpolate('', {})).toBe('');
  });
});

// ── interpolateObject ───────────────────────────────────────────────────

describe('interpolateObject', () => {
  it('recursively interpolates string values in an object', () => {
    const result = mod.interpolateObject(
      { greeting: 'Hello {{name}}', nested: { msg: '{{name}} says hi' } },
      { name: 'Bob' }
    );
    expect(result.greeting).toBe('Hello Bob');
    expect(result.nested.msg).toBe('Bob says hi');
  });

  it('handles arrays', () => {
    const result = mod.interpolateObject(['{{a}}', '{{b}}'], { a: '1', b: '2' });
    expect(result).toEqual(['1', '2']);
  });

  it('passes through non-string/non-object values', () => {
    expect(mod.interpolateObject(42, {})).toBe(42);
    expect(mod.interpolateObject(true, {})).toBe(true);
  });
});

// ── FlowExecutor ────────────────────────────────────────────────────────

describe('FlowExecutor', () => {
  function makeFlow(nodes: Array<{ id: string; type: string; position: { x: number; y: number }; data: Record<string, unknown> }>, edges: Array<{ id: string; source: string; target: string }>, variables: Record<string, unknown> = {}) {
    return {
      id: 'flow-test-001',
      name: 'Test Flow',
      version: '1.0.0',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      nodes,
      edges,
      variables,
      metadata: { source: 'local' },
    };
  }

  function makeNode(id: string, instruction: string, opts: Record<string, unknown> = {}) {
    return {
      id,
      type: 'prompt-template',
      position: { x: 0, y: 0 },
      data: {
        label: id,
        instruction,
        ...opts,
      },
    };
  }

  function makeEdge(source: string, target: string) {
    return { id: `${source}->${target}`, source, target };
  }

  describe('constructor and DAG building', () => {
    it('builds a DAG from flow nodes and edges', () => {
      const n1 = makeNode('n1', 'Step 1');
      const n2 = makeNode('n2', 'Step 2');
      const flow = makeFlow([n1, n2], [makeEdge('n1', 'n2')]);

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery: vi.fn(),
        log: vi.fn(),
      });

      const dag = executor.buildDAG(flow);
      expect(dag.size).toBe(2);
      expect(dag.get('n1').outgoing).toContain('n2');
      expect(dag.get('n2').incoming).toContain('n1');
    });
  });

  describe('topologicalSort', () => {
    it('returns nodes in dependency order', () => {
      const n1 = makeNode('n1', 'First');
      const n2 = makeNode('n2', 'Second');
      const n3 = makeNode('n3', 'Third');
      const flow = makeFlow(
        [n1, n2, n3],
        [makeEdge('n1', 'n2'), makeEdge('n2', 'n3')]
      );

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery: vi.fn(),
        log: vi.fn(),
      });

      const sorted = executor.topologicalSort(flow);
      const ids = sorted.map((n: any) => n.id);
      expect(ids.indexOf('n1')).toBeLessThan(ids.indexOf('n2'));
      expect(ids.indexOf('n2')).toBeLessThan(ids.indexOf('n3'));
    });

    it('throws on cyclic graphs', () => {
      const n1 = makeNode('n1', 'A');
      const n2 = makeNode('n2', 'B');
      const flow = makeFlow(
        [n1, n2],
        [makeEdge('n1', 'n2'), makeEdge('n2', 'n1')]
      );

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery: vi.fn(),
        log: vi.fn(),
      });

      expect(() => executor.topologicalSort(flow)).toThrow(/cycle/i);
    });

    it('handles single-node flows', () => {
      const n1 = makeNode('n1', 'Only');
      const flow = makeFlow([n1], []);

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery: vi.fn(),
        log: vi.fn(),
      });

      const sorted = executor.topologicalSort(flow);
      expect(sorted).toHaveLength(1);
      expect(sorted[0].id).toBe('n1');
    });
  });

  describe('execute', () => {
    it('executes a linear flow calling executeQuery for each node', async () => {
      const n1 = makeNode('n1', 'Do step 1');
      const n2 = makeNode('n2', 'Do step 2 using {{n1_result}}');
      const flow = makeFlow([n1, n2], [makeEdge('n1', 'n2')]);

      const executeQuery = vi.fn()
        .mockResolvedValueOnce({ success: true, output: 'step1-result' })
        .mockResolvedValueOnce({ success: true, output: 'step2-result' });

      const emitFn = vi.fn();

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: emitFn,
        executeQuery,
        log: vi.fn(),
      });

      const state = await executor.execute(flow, 'exec-001');
      expect(state.status).toBe('completed');
      expect(executeQuery).toHaveBeenCalledTimes(2);

      // First call should have the raw instruction
      expect(executeQuery.mock.calls[0][0]).toContain('Do step 1');
    });

    it('emits orionFlowUpdate events during execution', async () => {
      const n1 = makeNode('n1', 'Step');
      const flow = makeFlow([n1], []);

      const executeQuery = vi.fn().mockResolvedValue({ success: true, output: 'done' });
      const emitFn = vi.fn();

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: emitFn,
        executeQuery,
        log: vi.fn(),
      });

      await executor.execute(flow, 'exec-002');

      // Should have emitted state updates (started, node running, node completed, flow completed)
      // emit() is called with a single object: { type: 'orionFlowUpdate', id, ... }
      const updateCalls = emitFn.mock.calls.filter((c: any) => c[0]?.type === 'orionFlowUpdate');
      expect(updateCalls.length).toBeGreaterThanOrEqual(2);
    });

    it('marks flow as failed when a node fails with onError=fail', async () => {
      const n1 = makeNode('n1', 'Fail here', { onError: 'fail' });
      const n2 = makeNode('n2', 'Should not run');
      const flow = makeFlow([n1, n2], [makeEdge('n1', 'n2')]);

      const executeQuery = vi.fn().mockResolvedValue({ success: false, error: 'boom' });

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery,
        log: vi.fn(),
      });

      const state = await executor.execute(flow, 'exec-003');
      expect(state.status).toBe('failed');
      expect(state.nodeStates.n1.status).toBe('failed');
      expect(state.nodeStates.n2.status).toBe('pending');
    });

    it('continues past failed nodes when onError=continue', async () => {
      const n1 = makeNode('n1', 'Fail softly', { onError: 'continue' });
      const n2 = makeNode('n2', 'Run anyway');
      const flow = makeFlow([n1, n2], [makeEdge('n1', 'n2')]);

      const executeQuery = vi.fn()
        .mockResolvedValueOnce({ success: false, error: 'soft fail' })
        .mockResolvedValueOnce({ success: true, output: 'ok' });

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery,
        log: vi.fn(),
      });

      const state = await executor.execute(flow, 'exec-004');
      // Flow itself may show failed because a node failed, but n2 should have run
      expect(state.nodeStates.n1.status).toBe('failed');
      expect(state.nodeStates.n2.status).toBe('completed');
    });

    it('passes flow variables and node results to subsequent nodes', async () => {
      const n1 = makeNode('n1', 'Step 1', { outputName: 'analysis' });
      const n2 = makeNode('n2', 'Use {{analysis}}');
      const flow = makeFlow([n1, n2], [makeEdge('n1', 'n2')], { projectName: 'Orion' });

      const executeQuery = vi.fn()
        .mockResolvedValueOnce({ success: true, output: 'analysis-data' })
        .mockResolvedValueOnce({ success: true, output: 'final' });

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery,
        log: vi.fn(),
      });

      const state = await executor.execute(flow, 'exec-005');

      // Second call should have the interpolated instruction
      const secondPrompt = executeQuery.mock.calls[1][0];
      expect(secondPrompt).toContain('analysis-data');
    });

    it('handles empty flow (no nodes)', async () => {
      const flow = makeFlow([], []);

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery: vi.fn(),
        log: vi.fn(),
      });

      const state = await executor.execute(flow, 'exec-006');
      expect(state.status).toBe('completed');
    });
  });

  describe('pause and stop', () => {
    it('stops execution when stop is requested', async () => {
      const n1 = makeNode('n1', 'Step 1');
      const n2 = makeNode('n2', 'Step 2');
      const flow = makeFlow([n1, n2], [makeEdge('n1', 'n2')]);

      const executeQuery = vi.fn().mockImplementation(async () => {
        // Request stop after first node
        executor.stop();
        return { success: true, output: 'done' };
      });

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery,
        log: vi.fn(),
      });

      const state = await executor.execute(flow, 'exec-007');
      expect(state.status).toBe('failed'); // stopped = failed status
      expect(executeQuery).toHaveBeenCalledTimes(1);
    });

    it('pauses execution when pause is requested', async () => {
      const n1 = makeNode('n1', 'Step 1');
      const n2 = makeNode('n2', 'Step 2');
      const flow = makeFlow([n1, n2], [makeEdge('n1', 'n2')]);

      const executeQuery = vi.fn().mockImplementation(async () => {
        executor.pause();
        return { success: true, output: 'done' };
      });

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery,
        log: vi.fn(),
      });

      const state = await executor.execute(flow, 'exec-008');
      expect(state.status).toBe('paused');
    });
  });

  describe('getState', () => {
    it('returns a copy of the current execution state', async () => {
      const n1 = makeNode('n1', 'Step');
      const flow = makeFlow([n1], []);

      const executor = new mod.FlowExecutor({
        projectPath: '/test',
        emit: vi.fn(),
        executeQuery: vi.fn().mockResolvedValue({ success: true, output: 'x' }),
        log: vi.fn(),
      });

      await executor.execute(flow, 'exec-009');
      const state = executor.getState();
      expect(state.id).toBe('exec-009');
      expect(state.flowId).toBe('flow-test-001');
      expect(state.status).toBe('completed');
    });
  });
});

// ── executeFlow convenience function ────────────────────────────────────

describe('executeFlow', () => {
  it('creates an executor and runs the flow', async () => {
    const flow = {
      id: 'flow-conv-001',
      name: 'Convenience Test',
      version: '1.0.0',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      nodes: [{ id: 'n1', type: 'prompt-template', position: { x: 0, y: 0 }, data: { label: 'N1', instruction: 'Do it' } }],
      edges: [],
      variables: {},
      metadata: { source: 'local' },
    };

    const state = await mod.executeFlow(flow, 'exec-conv-001', {
      projectPath: '/test',
      emit: vi.fn(),
      executeQuery: vi.fn().mockResolvedValue({ success: true, output: 'done' }),
      log: vi.fn(),
    });

    expect(state.status).toBe('completed');
  });
});
