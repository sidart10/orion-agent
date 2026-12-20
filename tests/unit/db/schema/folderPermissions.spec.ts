/**
 * Tests for folderPermissions schema
 * Smart Permission System - Phase 2: Folder-Level Permissions
 */

import { describe, it, expect } from 'vitest';
import {
  folderPermissions,
  FILE_TOOLS,
  type FolderPermission,
  type NewFolderPermission,
  type FileTool,
} from '@/db/schema/folderPermissions';

describe('folderPermissions schema', () => {
  describe('table definition', () => {
    it('should have correct table name', () => {
      // Drizzle stores table name in a Symbol
      const tableName = (folderPermissions as any)[Symbol.for('drizzle:Name')];
      expect(tableName).toBe('folder_permissions');
    });

    it('should have id column', () => {
      expect(folderPermissions.id).toBeDefined();
      expect(folderPermissions.id.name).toBe('id');
    });

    it('should have folderPath column', () => {
      expect(folderPermissions.folderPath).toBeDefined();
      expect(folderPermissions.folderPath.name).toBe('folder_path');
    });

    it('should have permission column', () => {
      expect(folderPermissions.permission).toBeDefined();
      expect(folderPermissions.permission.name).toBe('permission');
    });

    it('should have scope column', () => {
      expect(folderPermissions.scope).toBeDefined();
      expect(folderPermissions.scope.name).toBe('scope');
    });

    it('should have sessionId column', () => {
      expect(folderPermissions.sessionId).toBeDefined();
      expect(folderPermissions.sessionId.name).toBe('session_id');
    });

    it('should have tools column', () => {
      expect(folderPermissions.tools).toBeDefined();
      expect(folderPermissions.tools.name).toBe('tools');
    });

    it('should have createdAt column', () => {
      expect(folderPermissions.createdAt).toBeDefined();
      expect(folderPermissions.createdAt.name).toBe('created_at');
    });

    it('should have updatedAt column', () => {
      expect(folderPermissions.updatedAt).toBeDefined();
      expect(folderPermissions.updatedAt.name).toBe('updated_at');
    });
  });

  describe('FILE_TOOLS constant', () => {
    it('should include Read tool', () => {
      expect(FILE_TOOLS).toContain('Read');
    });

    it('should include Write tool', () => {
      expect(FILE_TOOLS).toContain('Write');
    });

    it('should include Edit tool', () => {
      expect(FILE_TOOLS).toContain('Edit');
    });

    it('should include Grep tool', () => {
      expect(FILE_TOOLS).toContain('Grep');
    });

    it('should include Glob tool', () => {
      expect(FILE_TOOLS).toContain('Glob');
    });

    it('should have exactly 5 file tools', () => {
      expect(FILE_TOOLS).toHaveLength(5);
    });
  });

  describe('type exports', () => {
    it('should export FolderPermission type', () => {
      // Type check - if this compiles, the type exists
      const permission: FolderPermission = {
        id: 1,
        folderPath: '/Users/test/project',
        permission: 'allow',
        scope: 'session',
        sessionId: 'sess_123',
        tools: '["Read", "Write"]',
        createdAt: '2026-02-05T00:00:00Z',
        updatedAt: '2026-02-05T00:00:00Z',
      };
      expect(permission.folderPath).toBe('/Users/test/project');
    });

    it('should export NewFolderPermission type for inserts', () => {
      // Type check - id and timestamps should be optional
      const newPermission: NewFolderPermission = {
        folderPath: '/Users/test/project',
        permission: 'allow',
        scope: 'permanent',
      };
      expect(newPermission.folderPath).toBe('/Users/test/project');
    });

    it('should export FileTool type', () => {
      // Type check
      const tool: FileTool = 'Read';
      expect(FILE_TOOLS).toContain(tool);
    });
  });

  describe('permission values', () => {
    it('should allow "allow" permission value', () => {
      const permission: NewFolderPermission = {
        folderPath: '/test',
        permission: 'allow',
        scope: 'session',
      };
      expect(permission.permission).toBe('allow');
    });

    it('should allow "deny" permission value', () => {
      const permission: NewFolderPermission = {
        folderPath: '/test',
        permission: 'deny',
        scope: 'session',
      };
      expect(permission.permission).toBe('deny');
    });
  });

  describe('scope values', () => {
    it('should allow "session" scope', () => {
      const permission: NewFolderPermission = {
        folderPath: '/test',
        permission: 'allow',
        scope: 'session',
        sessionId: 'sess_123',
      };
      expect(permission.scope).toBe('session');
    });

    it('should allow "permanent" scope', () => {
      const permission: NewFolderPermission = {
        folderPath: '/test',
        permission: 'allow',
        scope: 'permanent',
      };
      expect(permission.scope).toBe('permanent');
    });
  });

  describe('tools JSON field', () => {
    it('should accept null for all tools', () => {
      const permission: NewFolderPermission = {
        folderPath: '/test',
        permission: 'allow',
        scope: 'session',
        tools: null,
      };
      expect(permission.tools).toBeNull();
    });

    it('should accept JSON array string', () => {
      const tools = JSON.stringify(['Read', 'Write']);
      const permission: NewFolderPermission = {
        folderPath: '/test',
        permission: 'allow',
        scope: 'session',
        tools,
      };
      expect(JSON.parse(permission.tools!)).toEqual(['Read', 'Write']);
    });
  });
});
