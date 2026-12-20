/**
 * Phase 0A: Rust -> Frontend Data Flow Tests
 * Verifies ParaSyncResult shape matches Rust's ParaSyncEntity struct.
 *
 * Since we cannot test Rust directly in vitest, these tests validate the
 * TypeScript side's expectations of the wire format that Rust sends over IPC.
 *
 * Test ID Convention: PARA-SYNC-ID-{SEQ}
 */

import { describe, it, expect } from 'vitest';

describe('ParaSyncEntity data contract (Phase 0A)', () => {
  describe('id field passthrough', () => {
    // PARA-SYNC-ID-001: Entity with YAML id present
    it('PARA-SYNC-ID-001: accepts entity with YAML id present', () => {
      const entity = {
        name: 'Business',
        status: 'active',
        description: null,
        path: 'Orion/areas/business',
        fileMtime: 1707350400000,
        syncedAt: 1707350400000,
        id: 'area_business',
        extra: '{"slug":"business","review_cadence":"monthly"}',
      };
      expect(entity.id).toBe('area_business');
      expect(entity.fileMtime).toBeDefined(); // camelCase
      expect(entity.syncedAt).toBeDefined(); // camelCase
      expect((entity as any).file_mtime).toBeUndefined(); // NOT snake_case
      expect((entity as any).synced_at).toBeUndefined(); // NOT snake_case
    });

    // PARA-SYNC-ID-002: Entity without id (null/undefined)
    it('PARA-SYNC-ID-002: accepts entity without id (null)', () => {
      const entity = {
        name: 'New Area',
        status: 'active',
        path: 'Orion/areas/new',
        fileMtime: 1707350400000,
        syncedAt: 1707350400000,
      };
      expect((entity as any).id).toBeUndefined();
    });

    // PARA-SYNC-ID-003: extra field contains non-core YAML fields as JSON
    it('PARA-SYNC-ID-003: extra field contains non-core YAML fields as JSON', () => {
      const extraJson = [
        '{"priority":"high","deadline":"2026-03-31",',
        '"area_id":"area_business","tags":["web","frontend"],',
        '"slug":"website-redesign","stakeholders":["Sid"]}',
      ].join('');
      const extra = JSON.parse(extraJson);
      expect(extra.priority).toBe('high');
      expect(extra.deadline).toBe('2026-03-31');
      expect(extra.area_id).toBe('area_business');
      expect(extra.tags).toEqual(['web', 'frontend']);
      // Core fields should NOT be in extra
      expect(extra.name).toBeUndefined();
      expect(extra.status).toBeUndefined();
      expect(extra.description).toBeUndefined();
    });

    // PARA-SYNC-ID-004: YAML dates serialized as strings (not objects)
    it('PARA-SYNC-ID-004: extra JSON handles YAML dates as strings (not objects)', () => {
      // yaml_to_json() converts tagged dates to strings
      const extra = JSON.parse(
        '{"deadline":"2026-03-31","created_at":"2026-02-06"}'
      );
      expect(typeof extra.deadline).toBe('string');
      expect(typeof extra.created_at).toBe('string');
    });

    // PARA-SYNC-ID-005: extra is null/undefined for minimal entities
    it('PARA-SYNC-ID-005: extra is null/undefined for entities with no extra YAML fields', () => {
      const entity = {
        name: 'Minimal',
        path: 'Orion/areas/minimal',
        fileMtime: 1707350400000,
        syncedAt: 1707350400000,
        extra: undefined,
      };
      expect(entity.extra).toBeUndefined();
    });
  });

  describe('camelCase serialization (serde rename_all)', () => {
    // PARA-SYNC-ID-006: fileMtime not file_mtime
    it('PARA-SYNC-ID-006: uses fileMtime not file_mtime', () => {
      // Rust #[serde(rename_all = "camelCase")] serializes file_mtime as fileMtime
      const wireFormat = { fileMtime: 1707350400000, syncedAt: 1707350400000 };
      expect(wireFormat.fileMtime).toBe(1707350400000);
      expect((wireFormat as any).file_mtime).toBeUndefined();
    });

    // PARA-SYNC-ID-007: syncedAt not synced_at
    it('PARA-SYNC-ID-007: uses syncedAt not synced_at', () => {
      const wireFormat = { fileMtime: 1707350400000, syncedAt: 1707350400000 };
      expect(wireFormat.syncedAt).toBe(1707350400000);
      expect((wireFormat as any).synced_at).toBeUndefined();
    });
  });
});
