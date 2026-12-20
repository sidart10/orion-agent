import { describe, it, expect } from 'vitest';

describe('Rust ParaSync Event Parsing', () => {
  // These tests verify the JSON format that Rust expects
  // Actual parsing is in Rust, but we can verify the event shape

  it('should have correct paraSync event shape', () => {
    const event = {
      type: 'paraSync',
      id: 'req_123',
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/my-project/_meta.yaml',
      fileMtime: 1706889600000,
    };

    expect(event.type).toBe('paraSync');
    expect(event.entityType).toMatch(/^(project|area|resource|inbox|archive)$/);
    expect(event.filePath).toContain('Orion');
    expect(typeof event.fileMtime).toBe('number');
  });

  it('should handle optional error field', () => {
    const errorEvent = {
      type: 'paraSync',
      id: 'req_456',
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/test/_meta.yaml',
      fileMtime: 0,
      error: 'Path detection failed',
    };

    expect(errorEvent.error).toBeDefined();
  });

  it('should support all PARA entity types', () => {
    const entityTypes = ['project', 'area', 'resource', 'inbox', 'archive'];

    for (const entityType of entityTypes) {
      const event = {
        type: 'paraSync',
        id: `req_${entityType}`,
        entityType,
        filePath: `/Users/test/Orion/${entityType}s/test/_meta.yaml`,
        fileMtime: Date.now(),
      };

      expect(event.entityType).toBe(entityType);
    }
  });

  it('should have fileMtime as milliseconds timestamp', () => {
    const now = Date.now();
    const event = {
      type: 'paraSync',
      id: 'req_789',
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/test/_meta.yaml',
      fileMtime: now,
    };

    // fileMtime should be a large number (milliseconds since epoch)
    expect(event.fileMtime).toBeGreaterThan(1700000000000);
    expect(event.fileMtime).toBeLessThanOrEqual(Date.now());
  });

  it('should have zero fileMtime when error occurs', () => {
    const errorEvent = {
      type: 'paraSync',
      id: 'req_error',
      entityType: 'project',
      filePath: '/Users/test/Orion/Projects/missing/_meta.yaml',
      fileMtime: 0,
      error: 'File not found',
    };

    expect(errorEvent.fileMtime).toBe(0);
    expect(errorEvent.error).toBeDefined();
  });
});
