CREATE TABLE `mcp_server_permissions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`server_name` text NOT NULL,
	`trust` text NOT NULL,
	`project_path` text,
	`reason` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `unique_server_permission` ON `mcp_server_permissions` (`server_name`,`project_path`);--> statement-breakpoint
CREATE INDEX `idx_server_name` ON `mcp_server_permissions` (`server_name`);--> statement-breakpoint
CREATE INDEX `idx_project_path` ON `mcp_server_permissions` (`project_path`);--> statement-breakpoint
CREATE TABLE `para_areas` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`review_cadence` text,
	`path` text NOT NULL,
	`metadata` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`file_mtime` integer,
	`synced_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_para_areas_path` ON `para_areas` (`path`);--> statement-breakpoint
CREATE INDEX `idx_para_areas_status` ON `para_areas` (`status`);--> statement-breakpoint
CREATE INDEX `idx_para_areas_updated` ON `para_areas` (`updated_at`);--> statement-breakpoint
CREATE TABLE `para_contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`email` text,
	`relationship` text,
	`path` text NOT NULL,
	`metadata` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`file_mtime` integer,
	`synced_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_para_contacts_path` ON `para_contacts` (`path`);--> statement-breakpoint
CREATE INDEX `idx_para_contacts_type` ON `para_contacts` (`type`);--> statement-breakpoint
CREATE INDEX `idx_para_contacts_email` ON `para_contacts` (`email`);--> statement-breakpoint
CREATE INDEX `idx_para_contacts_updated` ON `para_contacts` (`updated_at`);--> statement-breakpoint
CREATE TABLE `para_inbox_items` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`source` text,
	`priority_score` integer,
	`processed` integer DEFAULT 0,
	`path` text NOT NULL,
	`metadata` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`file_mtime` integer,
	`synced_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_para_inbox_path` ON `para_inbox_items` (`path`);--> statement-breakpoint
CREATE INDEX `idx_para_inbox_type` ON `para_inbox_items` (`type`);--> statement-breakpoint
CREATE INDEX `idx_para_inbox_processed` ON `para_inbox_items` (`processed`);--> statement-breakpoint
CREATE INDEX `idx_para_inbox_priority` ON `para_inbox_items` (`priority_score`);--> statement-breakpoint
CREATE INDEX `idx_para_inbox_created` ON `para_inbox_items` (`created_at`);--> statement-breakpoint
CREATE TABLE `para_projects` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`priority` text NOT NULL,
	`deadline` text,
	`area_id` text,
	`path` text NOT NULL,
	`metadata` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`file_mtime` integer,
	`synced_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_para_projects_path` ON `para_projects` (`path`);--> statement-breakpoint
CREATE INDEX `idx_para_projects_status` ON `para_projects` (`status`);--> statement-breakpoint
CREATE INDEX `idx_para_projects_priority` ON `para_projects` (`priority`);--> statement-breakpoint
CREATE INDEX `idx_para_projects_area` ON `para_projects` (`area_id`);--> statement-breakpoint
CREATE INDEX `idx_para_projects_updated` ON `para_projects` (`updated_at`);--> statement-breakpoint
CREATE TABLE `para_resources` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`category` text,
	`path` text NOT NULL,
	`metadata` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`file_mtime` integer,
	`synced_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_para_resources_path` ON `para_resources` (`path`);--> statement-breakpoint
CREATE INDEX `idx_para_resources_status` ON `para_resources` (`status`);--> statement-breakpoint
CREATE INDEX `idx_para_resources_category` ON `para_resources` (`category`);--> statement-breakpoint
CREATE INDEX `idx_para_resources_updated` ON `para_resources` (`updated_at`);--> statement-breakpoint
CREATE TABLE `tool_permission_memory` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`tool_name` text NOT NULL,
	`input_pattern` text,
	`decision` text NOT NULL,
	`scope` text NOT NULL,
	`session_id` text,
	`created_at` text DEFAULT (datetime('now')),
	`updated_at` text DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `unique_tool_rule` ON `tool_permission_memory` (`tool_name`,`scope`,`session_id`);--> statement-breakpoint
CREATE INDEX `idx_tool_memory_lookup` ON `tool_permission_memory` (`tool_name`,`session_id`);--> statement-breakpoint
ALTER TABLE `conversations` ADD `active_request_id` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `total_input_tokens` integer DEFAULT 0;--> statement-breakpoint
ALTER TABLE `conversations` ADD `total_output_tokens` integer DEFAULT 0;--> statement-breakpoint
ALTER TABLE `conversations` ADD `total_cost_usd` text;--> statement-breakpoint
CREATE INDEX `idx_conversations_active_request` ON `conversations` (`active_request_id`);--> statement-breakpoint
ALTER TABLE `messages` ADD `activity_stream` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `input_tokens` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `output_tokens` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `cache_creation_tokens` integer;--> statement-breakpoint
ALTER TABLE `messages` ADD `cache_read_tokens` integer;