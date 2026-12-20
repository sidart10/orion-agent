// Auto-generated from Drizzle schema - do not edit manually
// Updated: 2026-02-13 to include migration 0017 (content_blocks column)
// Source: Combined from 0000_mysterious_crystal.sql + 0001_omniscient_kitty_pryde.sql

export const initialSchema = `
CREATE TABLE \`conversations\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`title\` text,
	\`sdk_session_id\` text,
	\`type\` text NOT NULL,
	\`project_id\` text,
	\`started_at\` text NOT NULL,
	\`last_message_at\` text,
	\`message_count\` integer DEFAULT 0,
	\`context_summary\` text,
	\`active_request_id\` text,
	\`total_input_tokens\` integer DEFAULT 0,
	\`total_output_tokens\` integer DEFAULT 0,
	\`total_cost_usd\` text
);
--> statement-breakpoint
CREATE INDEX \`idx_conversations_sdk_session\` ON \`conversations\` (\`sdk_session_id\`);--> statement-breakpoint
CREATE INDEX \`idx_conversations_type\` ON \`conversations\` (\`type\`);--> statement-breakpoint
CREATE INDEX \`idx_conversations_last_message\` ON \`conversations\` (\`last_message_at\`);--> statement-breakpoint
CREATE INDEX \`idx_conversations_active_request\` ON \`conversations\` (\`active_request_id\`);--> statement-breakpoint
CREATE INDEX \`idx_conversations_project\` ON \`conversations\` (\`project_id\`);--> statement-breakpoint
CREATE TABLE \`messages\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`conversation_id\` text NOT NULL,
	\`role\` text NOT NULL,
	\`content\` text NOT NULL,
	\`tool_calls\` text,
	\`tool_results\` text,
	\`created_at\` text NOT NULL,
	\`activity_stream\` text,
	\`input_tokens\` integer,
	\`output_tokens\` integer,
	\`cache_creation_tokens\` integer,
	\`cache_read_tokens\` integer,
	\`cost_usd\` real,
	\`duration_ms\` integer,
	\`stop_reason\` text,
	\`content_blocks\` text,
	FOREIGN KEY (\`conversation_id\`) REFERENCES \`conversations\`(\`id\`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX \`idx_messages_conversation\` ON \`messages\` (\`conversation_id\`);--> statement-breakpoint
CREATE INDEX \`idx_messages_conversation_created\` ON \`messages\` (\`conversation_id\`,\`created_at\`);--> statement-breakpoint
CREATE TABLE \`session_index\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`conversation_id\` text NOT NULL,
	\`type\` text NOT NULL,
	\`display_name\` text NOT NULL,
	\`last_active\` text NOT NULL,
	\`is_active\` integer DEFAULT 1,
	FOREIGN KEY (\`conversation_id\`) REFERENCES \`conversations\`(\`id\`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX \`idx_session_index_last_active\` ON \`session_index\` (\`last_active\`);--> statement-breakpoint
CREATE INDEX \`idx_session_index_active\` ON \`session_index\` (\`is_active\`,\`last_active\`);--> statement-breakpoint
CREATE INDEX \`idx_session_index_type\` ON \`session_index\` (\`type\`);--> statement-breakpoint
CREATE TABLE \`mcp_server_permissions\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`server_name\` text NOT NULL,
	\`trust\` text NOT NULL,
	\`project_path\` text,
	\`reason\` text,
	\`created_at\` text DEFAULT (datetime('now')) NOT NULL,
	\`updated_at\` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`unique_server_permission\` ON \`mcp_server_permissions\` (\`server_name\`,\`project_path\`);--> statement-breakpoint
CREATE INDEX \`idx_server_name\` ON \`mcp_server_permissions\` (\`server_name\`);--> statement-breakpoint
CREATE INDEX \`idx_project_path\` ON \`mcp_server_permissions\` (\`project_path\`);--> statement-breakpoint
CREATE TABLE \`para_areas\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`status\` text NOT NULL,
	\`review_cadence\` text,
	\`path\` text NOT NULL,
	\`metadata\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	\`file_mtime\` integer,
	\`synced_at\` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`idx_para_areas_path\` ON \`para_areas\` (\`path\`);--> statement-breakpoint
CREATE INDEX \`idx_para_areas_status\` ON \`para_areas\` (\`status\`);--> statement-breakpoint
CREATE INDEX \`idx_para_areas_updated\` ON \`para_areas\` (\`updated_at\`);--> statement-breakpoint
CREATE TABLE \`para_contacts\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`type\` text NOT NULL,
	\`email\` text,
	\`relationship\` text,
	\`path\` text NOT NULL,
	\`metadata\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	\`file_mtime\` integer,
	\`synced_at\` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`idx_para_contacts_path\` ON \`para_contacts\` (\`path\`);--> statement-breakpoint
CREATE INDEX \`idx_para_contacts_type\` ON \`para_contacts\` (\`type\`);--> statement-breakpoint
CREATE INDEX \`idx_para_contacts_email\` ON \`para_contacts\` (\`email\`);--> statement-breakpoint
CREATE INDEX \`idx_para_contacts_updated\` ON \`para_contacts\` (\`updated_at\`);--> statement-breakpoint
CREATE TABLE \`para_inbox_items\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`type\` text NOT NULL,
	\`source\` text,
	\`priority_score\` integer,
	\`processed\` integer DEFAULT 0,
	\`path\` text NOT NULL,
	\`metadata\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	\`file_mtime\` integer,
	\`synced_at\` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`idx_para_inbox_path\` ON \`para_inbox_items\` (\`path\`);--> statement-breakpoint
CREATE INDEX \`idx_para_inbox_type\` ON \`para_inbox_items\` (\`type\`);--> statement-breakpoint
CREATE INDEX \`idx_para_inbox_processed\` ON \`para_inbox_items\` (\`processed\`);--> statement-breakpoint
CREATE INDEX \`idx_para_inbox_priority\` ON \`para_inbox_items\` (\`priority_score\`);--> statement-breakpoint
CREATE INDEX \`idx_para_inbox_created\` ON \`para_inbox_items\` (\`created_at\`);--> statement-breakpoint
CREATE TABLE \`para_projects\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`status\` text NOT NULL,
	\`priority\` text NOT NULL,
	\`deadline\` text,
	\`area_id\` text,
	\`path\` text NOT NULL,
	\`metadata\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	\`file_mtime\` integer,
	\`synced_at\` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`idx_para_projects_path\` ON \`para_projects\` (\`path\`);--> statement-breakpoint
CREATE INDEX \`idx_para_projects_status\` ON \`para_projects\` (\`status\`);--> statement-breakpoint
CREATE INDEX \`idx_para_projects_priority\` ON \`para_projects\` (\`priority\`);--> statement-breakpoint
CREATE INDEX \`idx_para_projects_area\` ON \`para_projects\` (\`area_id\`);--> statement-breakpoint
CREATE INDEX \`idx_para_projects_updated\` ON \`para_projects\` (\`updated_at\`);--> statement-breakpoint
CREATE TABLE \`para_resources\` (
	\`id\` text PRIMARY KEY NOT NULL,
	\`name\` text NOT NULL,
	\`status\` text NOT NULL,
	\`category\` text,
	\`path\` text NOT NULL,
	\`metadata\` text,
	\`created_at\` text NOT NULL,
	\`updated_at\` text NOT NULL,
	\`file_mtime\` integer,
	\`synced_at\` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`idx_para_resources_path\` ON \`para_resources\` (\`path\`);--> statement-breakpoint
CREATE INDEX \`idx_para_resources_status\` ON \`para_resources\` (\`status\`);--> statement-breakpoint
CREATE INDEX \`idx_para_resources_category\` ON \`para_resources\` (\`category\`);--> statement-breakpoint
CREATE INDEX \`idx_para_resources_updated\` ON \`para_resources\` (\`updated_at\`);--> statement-breakpoint
CREATE TABLE \`tool_permission_memory\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`tool_name\` text NOT NULL,
	\`input_pattern\` text,
	\`decision\` text NOT NULL,
	\`scope\` text NOT NULL,
	\`session_id\` text,
	\`created_at\` text DEFAULT (datetime('now')),
	\`updated_at\` text DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`unique_tool_rule\` ON \`tool_permission_memory\` (\`tool_name\`,\`scope\`,\`session_id\`);--> statement-breakpoint
CREATE INDEX \`idx_tool_memory_lookup\` ON \`tool_permission_memory\` (\`tool_name\`,\`session_id\`);--> statement-breakpoint
CREATE TABLE \`user_preferences\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`key\` text NOT NULL,
	\`value\` text NOT NULL,
	\`created_at\` text DEFAULT (datetime('now')) NOT NULL,
	\`updated_at\` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`unique_preference_key\` ON \`user_preferences\` (\`key\`);--> statement-breakpoint
CREATE TABLE \`folder_permissions\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`folder_path\` text NOT NULL,
	\`permission\` text NOT NULL,
	\`created_at\` text DEFAULT (datetime('now')) NOT NULL,
	\`updated_at\` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`unique_folder_path\` ON \`folder_permissions\` (\`folder_path\`);--> statement-breakpoint
CREATE INDEX \`idx_folder_permission\` ON \`folder_permissions\` (\`permission\`);--> statement-breakpoint
CREATE TABLE \`slash_commands\` (
	\`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	\`name\` text NOT NULL,
	\`description\` text,
	\`source\` text NOT NULL,
	\`category\` text NOT NULL DEFAULT 'custom',
	\`priority\` integer NOT NULL DEFAULT 100,
	\`is_enabled\` integer NOT NULL DEFAULT 1,
	\`skill_path\` text,
	\`created_at\` text NOT NULL DEFAULT (datetime('now')),
	\`updated_at\` text NOT NULL DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX \`unique_command_name\` ON \`slash_commands\` (\`name\`);--> statement-breakpoint
CREATE INDEX \`idx_commands_source\` ON \`slash_commands\` (\`source\`);--> statement-breakpoint
CREATE INDEX \`idx_commands_enabled\` ON \`slash_commands\` (\`is_enabled\`);--> statement-breakpoint
CREATE INDEX \`idx_commands_category_priority\` ON \`slash_commands\` (\`category\`,\`priority\`);`;
