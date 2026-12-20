import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import {
  autoLinkReferencedEntities,
  createAutoLinkedPairKey,
} from '../../../../src-tauri/sidecar/hooks/para-context-hook.mjs';

function entity(id: string) {
  return { id };
}

type AutoLinkArgs = {
  referencedEntities: Array<{ id: string }>;
  conversationId: string;
  mcpInvokeFn: ReturnType<typeof vi.fn>;
  cacheDir: string;
  logger: (message: string) => void;
};

async function runAutoLink(args: AutoLinkArgs) {
  const invoke = autoLinkReferencedEntities as unknown as (value: AutoLinkArgs) => Promise<{
    attempted: number;
    linked: number;
    totalPairCount: number;
    capped: boolean;
  }>;
  return invoke(args);
}

describe('para-context-hook auto-edge emission (IMPL-W2-D)', () => {
  let cacheDir: string;
  let logger: (message: string) => void;
  let loggerMessages: string[];

  beforeEach(() => {
    cacheDir = mkdtempSync(join(tmpdir(), 'para-auto-edges-'));
    loggerMessages = [];
    logger = (message: string) => {
      loggerMessages.push(message);
    };
  });

  afterEach(() => {
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it('test_single_entity_session_emits_zero_edges', async () => {
    const mcpInvoke = vi.fn().mockResolvedValue({ created: true });

    const result = await runAutoLink({
      referencedEntities: [entity('proj_alpha')],
      conversationId: 'conv_single',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      attempted: 0,
      linked: 0,
      totalPairCount: 0,
      capped: false,
    });
  });

  it('test_two_entity_session_emits_one_related_to_edge', async () => {
    const mcpInvoke = vi.fn().mockResolvedValue({ created: true });

    await runAutoLink({
      referencedEntities: [entity('res_handbook'), entity('proj_alpha')],
      conversationId: 'conv_two',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).toHaveBeenCalledTimes(1);
    expect(mcpInvoke).toHaveBeenCalledWith('knowledge_graph', {
      op: 'link',
      from_id: 'proj_alpha',
      to_id: 'res_handbook',
      edge_type: 'related_to',
      strength: 0.4,
      source: 'inferred',
      conversation_id: 'conv_two',
    });
    expect(createAutoLinkedPairKey('res_handbook', 'proj_alpha')).toBe('proj_alpha|res_handbook');
  });

  it('test_three_entity_session_emits_three_pair_edges', async () => {
    const mcpInvoke = vi.fn().mockResolvedValue({ created: true });

    const result = await runAutoLink({
      referencedEntities: [
        entity('proj_alpha'),
        entity('area_ops'),
        entity('res_handbook'),
      ],
      conversationId: 'conv_three',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).toHaveBeenCalledTimes(3);
    expect(mcpInvoke.mock.calls.map((call) => call[1])).toEqual([
      {
        op: 'link',
        from_id: 'area_ops',
        to_id: 'proj_alpha',
        edge_type: 'related_to',
        strength: 0.4,
        source: 'inferred',
        conversation_id: 'conv_three',
      },
      {
        op: 'link',
        from_id: 'proj_alpha',
        to_id: 'res_handbook',
        edge_type: 'related_to',
        strength: 0.4,
        source: 'inferred',
        conversation_id: 'conv_three',
      },
      {
        op: 'link',
        from_id: 'area_ops',
        to_id: 'res_handbook',
        edge_type: 'related_to',
        strength: 0.4,
        source: 'inferred',
        conversation_id: 'conv_three',
      },
    ]);
    expect(result.totalPairCount).toBe(3);
  });

  it('test_duplicate_pair_same_session_suppressed', async () => {
    const mcpInvoke = vi.fn().mockResolvedValue({ created: true });

    await runAutoLink({
      referencedEntities: [entity('proj_alpha'), entity('res_handbook')],
      conversationId: 'conv_dup',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    const second = await runAutoLink({
      referencedEntities: [entity('proj_alpha'), entity('res_handbook')],
      conversationId: 'conv_dup',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({
      attempted: 1,
      linked: 0,
      totalPairCount: 1,
    });
  });

  it('test_distinct_conversations_independent_dedup_sets', async () => {
    const mcpInvoke = vi.fn().mockResolvedValue({ created: true });
    const referencedEntities = [entity('proj_alpha'), entity('res_handbook')];

    await runAutoLink({
      referencedEntities,
      conversationId: 'conv_one',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    await runAutoLink({
      referencedEntities,
      conversationId: 'conv_two',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).toHaveBeenCalledTimes(2);
  });

  it('test_rate_cap_10_pairs_per_turn', async () => {
    const mcpInvoke = vi.fn().mockResolvedValue({ created: true });

    const referencedEntities = [
      entity('proj_a'),
      entity('proj_b'),
      entity('proj_c'),
      entity('proj_d'),
      entity('proj_e'),
      entity('proj_f'),
    ];

    const result = await runAutoLink({
      referencedEntities,
      conversationId: 'conv_cap',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).toHaveBeenCalledTimes(10);
    expect(loggerMessages).toContain(
      '[para-context-hook] auto-link cap hit: 6 entities -> 10 of 15 pairs linked',
    );
    expect(result).toMatchObject({
      attempted: 10,
      linked: 10,
      totalPairCount: 15,
      capped: true,
    });
  });

  it('test_mcp_invoke_failure_not_dedup_cached', async () => {
    const mcpInvoke = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ created: true });

    const first = await runAutoLink({
      referencedEntities: [entity('proj_alpha'), entity('res_handbook')],
      conversationId: 'conv_retry',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    const second = await runAutoLink({
      referencedEntities: [entity('proj_alpha'), entity('res_handbook')],
      conversationId: 'conv_retry',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).toHaveBeenCalledTimes(2);
    expect(first.linked).toBe(0);
    expect(second.linked).toBe(1);
    expect(loggerMessages).toContain(
      '[para-context-hook] auto-link failed for proj_alpha|res_handbook: boom',
    );
  });

  it('test_canonical_key_ordering_prevents_directional_duplicates', async () => {
    const mcpInvoke = vi.fn().mockResolvedValue({ created: true });

    await runAutoLink({
      referencedEntities: [entity('res_handbook'), entity('proj_alpha')],
      conversationId: 'conv_canonical',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    await runAutoLink({
      referencedEntities: [entity('proj_alpha'), entity('res_handbook')],
      conversationId: 'conv_canonical',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).toHaveBeenCalledTimes(1);
    expect(mcpInvoke).toHaveBeenLastCalledWith('knowledge_graph', {
      op: 'link',
      from_id: 'proj_alpha',
      to_id: 'res_handbook',
      edge_type: 'related_to',
      strength: 0.4,
      source: 'inferred',
      conversation_id: 'conv_canonical',
    });
  });

  it('test_conversation_id_propagated_to_link_call', async () => {
    const mcpInvoke = vi.fn().mockResolvedValue({ created: true });

    await runAutoLink({
      referencedEntities: [entity('area_ops'), entity('proj_alpha')],
      conversationId: 'conv_provenance',
      mcpInvokeFn: mcpInvoke,
      cacheDir,
      logger,
    });

    expect(mcpInvoke).toHaveBeenCalledWith('knowledge_graph', {
      op: 'link',
      from_id: 'area_ops',
      to_id: 'proj_alpha',
      edge_type: 'related_to',
      strength: 0.4,
      source: 'inferred',
      conversation_id: 'conv_provenance',
    });
  });
});
