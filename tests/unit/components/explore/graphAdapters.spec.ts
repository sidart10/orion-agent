/**
 * Unit tests for graphAdapters — the MemoryGraphSnapshot → react-force-graph
 * translation seam + degree/room/color/dash helpers
 * (memory-graph-consolidation, Task 2).
 */

import { describe, it, expect } from 'vitest';

import type { MemoryGraphSnapshot } from '@/lib/memory/graph';
import {
  snapshotToForceGraph,
  nodeRadius,
  edgeDash,
  roomAnchor,
  roomColor,
  NODE_RADIUS_CAP,
  NODE_RADIUS_BASE,
  isOpenableProjectEntityId,
} from '@/components/explore/graphAdapters';

function snap(
  nodes: MemoryGraphSnapshot['nodes'],
  edges: MemoryGraphSnapshot['edges'],
): MemoryGraphSnapshot {
  return {
    nodes,
    edges,
    truncated: false,
    totalNodes: nodes.length,
    totalEdges: edges.length,
  };
}

describe('snapshotToForceGraph', () => {
  it('maps entityId→id and fromId/toId→source/target', () => {
    const input = snap(
      [
        {
          entityId: 'project:a',
          entityName: 'A',
          entityType: 'project',
          paraCategory: 'Projects',
          chunkCount: 3,
          degree: 2,
        },
        {
          entityId: 'area:b',
          entityName: 'B',
          entityType: 'area',
          paraCategory: 'Areas',
          chunkCount: 1,
          degree: 1,
        },
        {
          entityId: 'resource:c',
          entityName: 'C',
          entityType: 'resource',
          paraCategory: 'Resources',
          chunkCount: 5,
          degree: 1,
        },
      ],
      [
        {
          fromId: 'project:a',
          toId: 'area:b',
          edgeType: 'related_to',
          strength: 0.5,
          source: 'inferred',
        },
        {
          fromId: 'project:a',
          toId: 'resource:c',
          edgeType: 'related_to',
          strength: 0.9,
          source: 'user',
        },
      ],
    );

    const out = snapshotToForceGraph(input);

    expect(out.nodes).toHaveLength(3);
    expect(out.nodes[0]).toMatchObject({ id: 'project:a', name: 'A', degree: 2, chunkCount: 3 });
    expect(out.nodes[0].room).toBe('projects');
    expect(out.nodes[1].room).toBe('areas');

    expect(out.links).toHaveLength(2);
    expect(out.links[0]).toMatchObject({
      source: 'project:a',
      target: 'area:b',
      edgeType: 'related_to',
      strength: 0.5,
      provenance: 'inferred',
    });
    expect(out.links[1]).toMatchObject({
      source: 'project:a',
      target: 'resource:c',
      provenance: 'user',
    });
  });

  it('returns {nodes:[],links:[]} for an empty snapshot without throwing', () => {
    const out = snapshotToForceGraph(snap([], []));
    expect(out).toEqual({ nodes: [], links: [] });
  });

  it('returns fresh node objects each call (library mutates them in place)', () => {
    const input = snap(
      [
        {
          entityId: 'project:a',
          entityName: 'A',
          entityType: 'project',
          paraCategory: 'Projects',
          chunkCount: 1,
          degree: 0,
        },
      ],
      [],
    );
    const a = snapshotToForceGraph(input);
    const b = snapshotToForceGraph(input);
    expect(a.nodes[0]).not.toBe(b.nodes[0]);
  });

  it('classifies a paraCategory:null concept slug into the concepts room', () => {
    const out = snapshotToForceGraph(
      snap(
        [
          {
            entityId: 'chatbots',
            entityName: 'chatbots',
            entityType: 'concept',
            paraCategory: null,
            chunkCount: 1,
            degree: 4,
          },
        ],
        [],
      ),
    );
    expect(out.nodes[0].room).toBe('concepts');
  });
});

describe('nodeRadius', () => {
  it('caps a huge hub at the cap, never ballooning', () => {
    expect(nodeRadius(40)).toBe(NODE_RADIUS_CAP);
    expect(nodeRadius(1000)).toBe(NODE_RADIUS_CAP);
    expect(nodeRadius(40)).toBeLessThanOrEqual(NODE_RADIUS_CAP);
  });

  it('scales linearly below the cap', () => {
    expect(nodeRadius(0)).toBe(NODE_RADIUS_BASE);
    expect(nodeRadius(2)).toBeCloseTo(NODE_RADIUS_BASE + 2 * 1.4, 5);
  });

  it('floors negative / non-finite degree to the base radius', () => {
    expect(nodeRadius(-5)).toBe(NODE_RADIUS_BASE);
    expect(nodeRadius(Number.NaN)).toBe(NODE_RADIUS_BASE);
  });
});

describe('edgeDash', () => {
  it('solid for user (and unknown) provenance', () => {
    expect(edgeDash('user')).toEqual([]);
    expect(edgeDash('manual')).toEqual([]);
  });
  it('dashed for inferred', () => {
    expect(edgeDash('inferred')).toEqual([6, 4]);
  });
  it('dotted for agent / yaml provenance', () => {
    expect(edgeDash('agent')).toEqual([2, 3]);
    expect(edgeDash('yaml')).toEqual([2, 3]);
    expect(edgeDash('yaml_sync')).toEqual([2, 3]);
  });
});

describe('isOpenableProjectEntityId', () => {
  it('only treats project ids as app-openable destinations', () => {
    expect(isOpenableProjectEntityId('proj_orion_launch')).toBe(true);
    expect(isOpenableProjectEntityId('project:orion-launch')).toBe(true);
    expect(isOpenableProjectEntityId('area:marketing')).toBe(false);
    expect(isOpenableProjectEntityId('res_notes')).toBe(false);
    expect(isOpenableProjectEntityId('competitive analysis composio')).toBe(false);
  });
});

describe('roomAnchor / roomColor', () => {
  it('gives every room a distinct anchor in [-1,1]²', () => {
    const rooms = [
      'projects',
      'areas',
      'resources',
      'archive',
      'inbox',
      'concepts',
      'misc',
    ] as const;
    const seen = new Set<string>();
    for (const r of rooms) {
      const a = roomAnchor(r);
      expect(Math.abs(a.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(a.y)).toBeLessThanOrEqual(1);
      seen.add(`${a.x},${a.y}`);
    }
    expect(seen.size).toBe(rooms.length);
  });

  it('gives every room a hex color', () => {
    for (const r of [
      'projects',
      'areas',
      'resources',
      'archive',
      'inbox',
      'concepts',
      'misc',
    ] as const) {
      expect(roomColor(r)).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});
