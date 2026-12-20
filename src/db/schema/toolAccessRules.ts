import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export type ToolAccessDecision = 'allow' | 'block';
export type ToolAccessScopeKind = 'project' | 'global';
export type ToolAccessRuleState = 'pending' | 'active' | 'disabled';

export const toolAccessRules = sqliteTable(
  'tool_access_rules',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    toolKey: text('tool_key').notNull(),
    decision: text('decision', { enum: ['allow', 'block'] }).notNull(),
    scopeKind: text('scope_kind', { enum: ['project', 'global'] }).notNull(),
    projectPath: text('project_path').notNull(),
    state: text('state', { enum: ['pending', 'active', 'disabled'] }).notNull().default('active'),
    requestId: text('request_id'),
    source: text('source', { enum: ['migrated', 'prompt', 'settings'] }).notNull().default('migrated'),
    createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
  },
  (table) => [
    uniqueIndex('unique_tool_access_rule').on(table.toolKey, table.projectPath),
    uniqueIndex('unique_tool_access_request').on(table.requestId),
    index('idx_tool_access_lookup').on(table.toolKey, table.projectPath, table.state),
    index('idx_tool_access_scope').on(table.scopeKind, table.projectPath, table.state),
    index('idx_tool_access_effective_snapshot').on(table.projectPath, table.state, table.toolKey),
  ],
);

export type ToolAccessRule = typeof toolAccessRules.$inferSelect;
export type NewToolAccessRule = typeof toolAccessRules.$inferInsert;
