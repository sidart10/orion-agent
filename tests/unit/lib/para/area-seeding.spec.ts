/**
 * Phase 0C: Default Area Seeding Tests
 *
 * Tests seedDefaultAreas() from src/lib/para/areas.ts:219-279.
 * Verifies idempotent seeding logic, flag checking, and DB insert ordering.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Tauri filesystem
vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn().mockResolvedValue(false),
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeTextFile: vi.fn().mockResolvedValue(undefined),
  readTextFile: vi.fn().mockResolvedValue(''),
  BaseDirectory: { Home: 'home' },
}));

// Mock Tauri path API
vi.mock('@tauri-apps/api/path', () => ({
  BaseDirectory: { Home: 1 },
  homeDir: vi.fn().mockResolvedValue('/Users/test'),
  join: vi.fn((...parts: string[]) => parts.join('/')),
}));

// Mock yaml
vi.mock('yaml', () => ({
  stringify: vi.fn((obj: unknown) => JSON.stringify(obj)),
  parse: vi.fn((str: string) => JSON.parse(str)),
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

// Mock path-service (vault-aware absolute paths)
vi.mock('@/lib/path-service', () => ({
  getAreasDir: vi.fn(() => '/mock/home/Orion/vaults/test-uid/Areas'),
  getOrionRoot: vi.fn(() => '/mock/home/Orion/vaults/test-uid'),
  getProjectsDir: vi.fn(() => '/mock/home/Orion/vaults/test-uid/Projects'),
  getResourcesDir: vi.fn(() => '/mock/home/Orion/vaults/test-uid/Resources'),
  getInboxDir: vi.fn(() => '/mock/home/Orion/vaults/test-uid/Inbox'),
  getArchiveDir: vi.fn(() => '/mock/home/Orion/vaults/test-uid/Archive'),
  initPathService: vi.fn(),
  isPathServiceReady: vi.fn(() => true),
}));

// Mock getOrionPaths (still imported by some callers)
vi.mock('@/lib/para/paths', () => ({
  getOrionPaths: vi.fn(() => ({
    root: '/mock/home/Orion/vaults/test-uid',
    projects: '/mock/home/Orion/vaults/test-uid/Projects',
    areas: '/mock/home/Orion/vaults/test-uid/Areas',
    resources: '/mock/home/Orion/vaults/test-uid/Resources',
    inbox: '/mock/home/Orion/vaults/test-uid/Inbox',
    archive: '/mock/home/Orion/vaults/test-uid/Archive',
  })),
  AREAS_DIR: 'Areas',
}));

// Track DB calls via mock IDatabase
let selectResponses: Map<string, unknown[]>;
let executeCalls: Array<{ sql: string; params: unknown[] }>;

function createMockDb() {
  return {
    select: vi.fn(async (sql: string) => {
      if (sql.includes('areas_seeded')) return selectResponses.get('seeded') ?? [];
      if (sql.includes('COUNT(*)')) return selectResponses.get('count') ?? [{ count: 0 }];
      return [];
    }),
    execute: vi.fn(async (sql: string, params?: unknown[]) => {
      executeCalls.push({ sql, params: params ?? [] });
    }),
  };
}

import { DEFAULT_AREAS, seedDefaultAreas } from '@/lib/para/areas';
import { exists, mkdir, writeTextFile } from '@tauri-apps/plugin-fs';
import type { IDatabase } from '@/db/types';

describe('Default area seeding (Phase 0C)', () => {
  let mockDb: ReturnType<typeof createMockDb>;

  beforeEach(() => {
    vi.clearAllMocks();
    selectResponses = new Map();
    executeCalls = [];
    mockDb = createMockDb();
  });

  // ---------------------------------------------------------------------------
  // DEFAULT_AREAS constant
  // ---------------------------------------------------------------------------

  describe('DEFAULT_AREAS constant', () => {
    it('exports exactly 8 default areas', () => {
      expect(DEFAULT_AREAS).toHaveLength(8);
    });

    it('each default area has id, name, and slug', () => {
      for (const area of DEFAULT_AREAS) {
        expect(area.id).toMatch(/^area_/);
        expect(area.name).toBeTruthy();
        expect(area.slug).toBeTruthy();
      }
    });

    it('uses stable IDs matching the PARA ID pattern', () => {
      const expectedIds = [
        'area_health_fitness',
        'area_finances',
        'area_relationships',
        'area_career',
        'area_business',
        'area_learning',
        'area_home',
        'area_personal_dev',
      ];
      const actualIds = DEFAULT_AREAS.map(a => a.id);
      expect(actualIds).toEqual(expectedIds);
    });

    it('includes expected human-readable names', () => {
      const names = DEFAULT_AREAS.map(a => a.name);
      expect(names).toContain('Health & Fitness');
      expect(names).toContain('Finances');
      expect(names).toContain('Business');
      expect(names).toContain('Personal Development');
      expect(names).toContain('Career & Professional');
      expect(names).toContain('Relationships');
      expect(names).toContain('Learning & Education');
      expect(names).toContain('Home & Living');
    });

    it('has unique IDs across all default areas', () => {
      const ids = DEFAULT_AREAS.map(a => a.id);
      expect(new Set(ids).size).toBe(ids.length);
    });

    it('has unique slugs across all default areas', () => {
      const slugs = DEFAULT_AREAS.map(a => a.slug);
      expect(new Set(slugs).size).toBe(slugs.length);
    });
  });

  // ---------------------------------------------------------------------------
  // seedDefaultAreas - early exit paths
  // ---------------------------------------------------------------------------

  describe('seedDefaultAreas - early exit', () => {
    it('skips seeding when areas_seeded flag is true', async () => {
      selectResponses.set('seeded', [{ value: 'true' }]);
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // No INSERT calls should have been made
      const inserts = executeCalls.filter(c => c.sql.includes('INSERT'));
      expect(inserts).toHaveLength(0);

      // DB.select was called once (to check flag), never for COUNT
      expect(mockDb.select).toHaveBeenCalledTimes(1);
    });

    it('skips seeding when areas already exist in DB', async () => {
      selectResponses.set('seeded', []);
      selectResponses.set('count', [{ count: 3 }]);
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // Should NOT insert any areas
      const areaInserts = executeCalls.filter(c => c.sql.includes('para_areas'));
      expect(areaInserts).toHaveLength(0);

      // Should set the seeded flag
      const flagInserts = executeCalls.filter(c => c.sql.includes('areas_seeded'));
      expect(flagInserts.length).toBeGreaterThan(0);
    });

    it('checks areas_seeded flag before checking area count', async () => {
      selectResponses.set('seeded', [{ value: 'true' }]);
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // Should have queried for the flag
      expect(mockDb.select).toHaveBeenCalledWith(
        expect.stringContaining('areas_seeded')
      );

      // Should NOT have queried for COUNT
      const countCalls = mockDb.select.mock.calls.filter(
        (call: unknown[]) => typeof call[0] === 'string' && (call[0] as string).includes('COUNT')
      );
      expect(countCalls).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  // seedDefaultAreas - full seeding path
  // ---------------------------------------------------------------------------

  describe('seedDefaultAreas - seeding', () => {
    beforeEach(() => {
      selectResponses.set('seeded', []);
      selectResponses.set('count', [{ count: 0 }]);
    });

    it('seeds 8 areas when DB is empty and flag not set', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // 8 area inserts into para_areas
      const areaInserts = executeCalls.filter(c => c.sql.includes('para_areas'));
      expect(areaInserts).toHaveLength(8);

      // Plus the flag insert
      const flagInserts = executeCalls.filter(c => c.sql.includes('areas_seeded'));
      expect(flagInserts.length).toBeGreaterThan(0);
    });

    it('uses INSERT OR IGNORE for idempotent DB inserts', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      const areaInserts = executeCalls.filter(c => c.sql.includes('para_areas'));
      for (const insert of areaInserts) {
        expect(insert.sql).toContain('INSERT OR IGNORE');
      }
    });

    it('uses stable IDs from DEFAULT_AREAS as first param', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      const areaInserts = executeCalls.filter(c => c.sql.includes('para_areas'));
      const insertedIds = areaInserts.map(c => c.params[0]);
      expect(insertedIds).toContain('area_health_fitness');
      expect(insertedIds).toContain('area_business');
      expect(insertedIds).toContain('area_personal_dev');
      expect(insertedIds).toContain('area_finances');
      expect(insertedIds).toContain('area_career');
    });

    it('inserts area name as second param', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      const areaInserts = executeCalls.filter(c => c.sql.includes('para_areas'));
      const insertedNames = areaInserts.map(c => c.params[1]);
      expect(insertedNames).toContain('Health & Fitness');
      expect(insertedNames).toContain('Finances');
      expect(insertedNames).toContain('Business');
    });

    it('inserts path using areas root + slug as third param', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      const areaInserts = executeCalls.filter(c => c.sql.includes('para_areas'));
      const insertedPaths = areaInserts.map(c => c.params[2]);
      expect(insertedPaths).toContain('/mock/home/Orion/vaults/test-uid/Areas/health-fitness');
      expect(insertedPaths).toContain('/mock/home/Orion/vaults/test-uid/Areas/business');
      expect(insertedPaths).toContain('/mock/home/Orion/vaults/test-uid/Areas/personal-development');
    });

    it('sets areas_seeded flag AFTER inserting all areas', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // Flag insert should be the last execute call
      const lastCall = executeCalls[executeCalls.length - 1];
      expect(lastCall.sql).toContain('areas_seeded');
    });

    it('sets seeded flag using INSERT OR REPLACE', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      const flagInserts = executeCalls.filter(c => c.sql.includes('areas_seeded'));
      for (const insert of flagInserts) {
        expect(insert.sql).toContain('INSERT OR REPLACE');
      }
    });
  });

  // ---------------------------------------------------------------------------
  // seedDefaultAreas - filesystem operations
  // ---------------------------------------------------------------------------

  describe('seedDefaultAreas - filesystem', () => {
    beforeEach(() => {
      selectResponses.set('seeded', []);
      selectResponses.set('count', [{ count: 0 }]);
      // Reset mock implementations (clearAllMocks only clears calls, not implementations)
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockResolvedValue(undefined);
      vi.mocked(writeTextFile).mockResolvedValue(undefined);
    });

    it('creates directory for each area', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // 8 areas, each should attempt mkdir
      expect(mkdir).toHaveBeenCalledTimes(8);
    });

    it('writes a single index.md manifest for each area (VAL-1C — frontmatter fence + body)', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // 8 areas, each writes ONE index.md (no separate CLAUDE.md for areas).
      expect(writeTextFile).toHaveBeenCalledTimes(8);

      for (const call of vi.mocked(writeTextFile).mock.calls) {
        const path = String(call[0]);
        const content = String(call[1]);
        // VAL-1C: the manifest is index.md, NEVER _meta.yaml.
        expect(path.endsWith('/index.md')).toBe(true);
        expect(path.endsWith('/_meta.yaml')).toBe(false);
        // Leading frontmatter fence + a closing fence followed by a markdown
        // heading body. (The yaml package is mocked to JSON.stringify here — no
        // trailing newline — so match the closing fence + heading without
        // depending on the serializer's whitespace; the real index.md
        // round-trip is asserted in the sidecar operations.spec.ts.)
        expect(content.startsWith('---\n')).toBe(true);
        expect(content).toContain('---\n# ');
      }
    });

    it('checks directory existence before creating', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // exists() is called for both directory and meta file per area (2 per area)
      expect(exists).toHaveBeenCalled();
    });

    it('skips mkdir when directory already exists', async () => {
      vi.mocked(exists).mockResolvedValue(true);
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // Should NOT call mkdir when directories exist
      expect(mkdir).not.toHaveBeenCalled();
    });

    it('skips index.md write when manifest already exists', async () => {
      // Both dir and manifest exist
      vi.mocked(exists).mockResolvedValue(true);
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // Should NOT write manifest files when they exist
      expect(writeTextFile).not.toHaveBeenCalled();
    });

    it('continues with DB insert even if filesystem fails', async () => {
      vi.mocked(mkdir).mockRejectedValue(new Error('Permission denied'));
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      // DB inserts should still happen despite fs failure
      const areaInserts = executeCalls.filter(c => c.sql.includes('para_areas'));
      expect(areaInserts).toHaveLength(8);
    });

    it('creates directories with recursive option', async () => {
      await seedDefaultAreas(mockDb as unknown as IDatabase);

      expect(mkdir).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ recursive: true })
      );
    });
  });
});
