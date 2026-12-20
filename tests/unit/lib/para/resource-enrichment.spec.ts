/**
 * ParaResource Enrichment Tests (Phase 3)
 *
 * Verifies that the ParaResource manual interface includes the 4 new
 * enrichment columns (description, tags, type, source_url).
 *
 * Since ParaResource is a manual interface (not Drizzle-inferred),
 * these tests ensure it stays in sync with the DB schema.
 */

import { describe, it, expect } from 'vitest';
import type { ParaResource } from '@/lib/para/queries/resources';

describe('ParaResource interface (Phase 3 enrichment)', () => {
  // Build a mock object that satisfies the full ParaResource shape.
  // If any field is missing from the interface, TypeScript compilation fails.
  const mockResource: ParaResource = {
    id: 'res_test123',
    name: 'Test Resource',
    status: 'active',
    category: 'reference',
    path: '/Users/test/Orion/Resources/test',
    metadata: null,
    // Phase 3 enrichment fields
    description: 'A test resource description',
    tags: '["tag1","tag2"]',
    type: 'article',
    source_url: 'https://example.com/article',
    created_at: '2026-02-25T00:00:00Z',
    updated_at: '2026-02-25T00:00:00Z',
    file_mtime: 1740441600000,
    synced_at: '2026-02-25T00:00:00Z',
  };

  it('has description field (nullable text)', () => {
    expect(mockResource.description).toBe('A test resource description');

    // Verify null is assignable
    const withNull: ParaResource = { ...mockResource, description: null };
    expect(withNull.description).toBeNull();
  });

  it('has tags field (nullable JSON string)', () => {
    expect(mockResource.tags).toBe('["tag1","tag2"]');

    const withNull: ParaResource = { ...mockResource, tags: null };
    expect(withNull.tags).toBeNull();
  });

  it('has type field (nullable text)', () => {
    expect(mockResource.type).toBe('article');

    const withNull: ParaResource = { ...mockResource, type: null };
    expect(withNull.type).toBeNull();
  });

  it('has source_url field (nullable text)', () => {
    expect(mockResource.source_url).toBe('https://example.com/article');

    const withNull: ParaResource = { ...mockResource, source_url: null };
    expect(withNull.source_url).toBeNull();
  });

  it('preserves all original fields', () => {
    expect(mockResource.id).toBe('res_test123');
    expect(mockResource.name).toBe('Test Resource');
    expect(mockResource.status).toBe('active');
    expect(mockResource.category).toBe('reference');
    expect(mockResource.path).toBe('/Users/test/Orion/Resources/test');
    expect(mockResource.metadata).toBeNull();
    expect(mockResource.created_at).toBeDefined();
    expect(mockResource.updated_at).toBeDefined();
    expect(mockResource.file_mtime).toBe(1740441600000);
    expect(mockResource.synced_at).toBeDefined();
  });
});
