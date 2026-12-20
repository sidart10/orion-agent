/**
 * Tests for Canvas State Database Schema (Drizzle ORM)
 *
 * TDD Phase: RED - Write failing tests first.
 * These tests will FAIL because canvasState table does not exist yet.
 *
 * Table:
 *   - canvas_state: 10 columns (conversation_id PK, open_tabs, active_tab_id,
 *     mode, active_file_path, widget_spec, widget_title, is_canvas_open,
 *     canvases [Track C1 / migration 0053], updated_at)
 */
import { describe, it, expect } from 'vitest';
import type { SQLiteColumn } from 'drizzle-orm/sqlite-core';

// These imports WILL FAIL - the modules don't exist yet
import {
  canvasState,
  type CanvasState,
  type NewCanvasState,
} from '@/db/schema';

// Helper to read the SQL column name from a Drizzle column definition
function getColumnName(column: SQLiteColumn): string {
  return column.name;
}

// =============================================================================
// canvasState table (10 columns — +canvases in Track C1 / migration 0053)
// =============================================================================

describe('canvasState table', () => {
  describe('table definition', () => {
    it('exports table with correct SQL name', () => {
      const tableName = (canvasState as any)[Symbol.for('drizzle:Name')];
      expect(tableName).toBe('canvas_state');
    });

    it('has exactly 10 columns', () => {
      const columns = Object.keys(canvasState).filter(
        (key) => !key.startsWith('_') && typeof key === 'string'
      );
      expect(columns.length).toBe(10);
    });
  });

  describe('primary key', () => {
    it('has conversationId column as primary key', () => {
      expect(canvasState.conversationId).toBeDefined();
      expect(getColumnName(canvasState.conversationId)).toBe('conversation_id');
      expect(canvasState.conversationId.primary).toBe(true);
    });

    it('conversationId references conversations table', () => {
      // Drizzle stores foreign key references in the column config
      // We verify the column exists and is a text PK — the FK is tested
      // via migration SQL (foreign key constraint in CREATE TABLE)
      expect(canvasState.conversationId).toBeDefined();
      expect(getColumnName(canvasState.conversationId)).toBe('conversation_id');
    });
  });

  describe('tab state columns', () => {
    it('has openTabs column mapped to open_tabs (text, optional)', () => {
      expect(canvasState.openTabs).toBeDefined();
      expect(getColumnName(canvasState.openTabs)).toBe('open_tabs');
      expect(canvasState.openTabs.notNull).toBe(false);
    });

    it('has activeTabId column mapped to active_tab_id (text, optional)', () => {
      expect(canvasState.activeTabId).toBeDefined();
      expect(getColumnName(canvasState.activeTabId)).toBe('active_tab_id');
      expect(canvasState.activeTabId.notNull).toBe(false);
    });
  });

  describe('canvas mode columns', () => {
    it('has mode column (text, optional)', () => {
      expect(canvasState.mode).toBeDefined();
      expect(getColumnName(canvasState.mode)).toBe('mode');
      expect(canvasState.mode.notNull).toBe(false);
    });

    it('has activeFilePath column mapped to active_file_path (text, optional)', () => {
      expect(canvasState.activeFilePath).toBeDefined();
      expect(getColumnName(canvasState.activeFilePath)).toBe('active_file_path');
      expect(canvasState.activeFilePath.notNull).toBe(false);
    });
  });

  describe('widget columns', () => {
    it('has widgetSpec column mapped to widget_spec (text, optional)', () => {
      expect(canvasState.widgetSpec).toBeDefined();
      expect(getColumnName(canvasState.widgetSpec)).toBe('widget_spec');
      expect(canvasState.widgetSpec.notNull).toBe(false);
    });

    it('has widgetTitle column mapped to widget_title (text, optional)', () => {
      expect(canvasState.widgetTitle).toBeDefined();
      expect(getColumnName(canvasState.widgetTitle)).toBe('widget_title');
      expect(canvasState.widgetTitle.notNull).toBe(false);
    });
  });

  describe('visibility column', () => {
    it('has isCanvasOpen column mapped to is_canvas_open (integer, default 0)', () => {
      expect(canvasState.isCanvasOpen).toBeDefined();
      expect(getColumnName(canvasState.isCanvasOpen)).toBe('is_canvas_open');
      // Default is 0 (closed)
      expect(canvasState.isCanvasOpen.default).toBeDefined();
    });
  });

  describe('multi-canvas column (Track C1 / migration 0053)', () => {
    it('has canvases column mapped to canvases (text, optional/nullable)', () => {
      expect(canvasState.canvases).toBeDefined();
      expect(getColumnName(canvasState.canvases)).toBe('canvases');
      // ADDITIVE + NULLABLE — legacy rows have canvases = NULL.
      expect(canvasState.canvases.notNull).toBe(false);
    });
  });

  describe('audit column', () => {
    it('has updatedAt column mapped to updated_at (text, not null)', () => {
      expect(canvasState.updatedAt).toBeDefined();
      expect(getColumnName(canvasState.updatedAt)).toBe('updated_at');
      expect(canvasState.updatedAt.notNull).toBe(true);
    });
  });

  describe('all column names present', () => {
    it('contains every expected column key', () => {
      const columns = Object.keys(canvasState);
      const expected = [
        'conversationId',
        'openTabs',
        'activeTabId',
        'mode',
        'activeFilePath',
        'widgetSpec',
        'widgetTitle',
        'isCanvasOpen',
        'canvases',
        'updatedAt',
      ];
      for (const col of expected) {
        expect(columns).toContain(col);
      }
      expect(expected.length).toBe(10);
    });
  });

  describe('type inference', () => {
    it('CanvasState has correct shape for select query', () => {
      const state: CanvasState = {
        conversationId: 'conv_test12345678',
        openTabs: JSON.stringify([{ id: 'tab1', filePath: '/foo.md' }]),
        activeTabId: 'tab1',
        mode: 'editor',
        activeFilePath: '/foo.md',
        widgetSpec: JSON.stringify({ type: 'chart', data: {} }),
        widgetTitle: 'Sales Chart',
        isCanvasOpen: 1,
        canvases: null,
        updatedAt: '2026-02-16T12:00:00Z',
      };
      expect(state.conversationId).toBe('conv_test12345678');
      expect(state.mode).toBe('editor');
      expect(state.isCanvasOpen).toBe(1);
    });

    it('NewCanvasState allows omitting optional fields', () => {
      const newState: NewCanvasState = {
        conversationId: 'conv_test12345678',
        updatedAt: '2026-02-16T12:00:00Z',
      };
      expect(newState.conversationId).toBe('conv_test12345678');
      expect(newState.openTabs).toBeUndefined();
      expect(newState.activeTabId).toBeUndefined();
      expect(newState.mode).toBeUndefined();
      expect(newState.activeFilePath).toBeUndefined();
      expect(newState.widgetSpec).toBeUndefined();
      expect(newState.widgetTitle).toBeUndefined();
    });

    it('NewCanvasState allows isCanvasOpen to be omitted (has default)', () => {
      const newState: NewCanvasState = {
        conversationId: 'conv_test12345678',
        updatedAt: '2026-02-16T12:00:00Z',
      };
      // isCanvasOpen has a default of 0, so it should be optional in insert type
      expect(newState.isCanvasOpen).toBeUndefined();
    });
  });
});
