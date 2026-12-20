// Table definitions
export { conversations } from "./conversations";
export type { Conversation, NewConversation } from "./conversations";

export { messages } from "./messages";
export type { Message, NewMessage, ToolCall, ToolResult } from "./messages";
export {
  serializeToolCalls,
  deserializeToolCalls,
  serializeToolResults,
  deserializeToolResults,
} from "./messages";

export { sessionIndex } from "./session-index";
export type { SessionIndex, NewSessionIndex } from "./session-index";

// Durable Pi fork/merge request snapshot and adoption receipt (Migration 0062)
export { sessionLineageOperations } from "./sessionLineage";
export type {
  SessionLineageOperation,
  NewSessionLineageOperation,
  SessionLineageMode,
  SessionLineageOperationStatus,
  SessionLineagePreparedAction,
  SessionLineagePreparedRuntimeKind,
} from "./sessionLineage";

// PARA table definitions (Story 4.1c + Issue #1a)
export {
  paraProjects,
  paraAreas,
  paraContacts,
  paraInboxItems,
  paraResources,
} from "./para";
export type {
  ParaProject,
  NewParaProject,
  ParaArea,
  NewParaArea,
  ParaContact,
  NewParaContact,
  ParaInboxItem,
  NewParaInboxItem,
  ParaResource,
  NewParaResource,
} from "./para";

// ID utilities
export {
  generateId,
  validateId,
  getIdPrefix,
  ID_PREFIXES,
} from "./id-generator";
export type { IdPrefix } from "./id-generator";

// Tool Permission Memory (Phase 0 Permission Infrastructure)
export { toolPermissionMemory } from "./toolPermissionMemory";
export type {
  ToolPermissionMemory,
  NewToolPermissionMemory,
} from "./toolPermissionMemory";

// MCP Server Permissions (A4 Phase 4 - MCP Permission Infrastructure)
export { mcpServerPermissions } from "./mcpServerPermissions";
export type {
  McpServerPermission,
  NewMcpServerPermission,
  McpServerTrust,
} from "./mcpServerPermissions";

// Slash Commands (A5.7 - Slash Command Registry)
export { slashCommands } from "./slashCommands";
export type {
  SlashCommand,
  NewSlashCommand,
  CommandSource,
  CommandCategory,
} from "./slashCommands";

// User Preferences (Smart Permission System - Phase 1)
export { userPreferences, PREFERENCE_KEYS } from "./userPreferences";
export type {
  UserPreference,
  NewUserPreference,
  WebSearchEnabled,
  ToolPermissionMode,
} from "./userPreferences";

// Folder Permissions (Smart Permission System - Phase 2)
export { folderPermissions, FILE_TOOLS } from "./folderPermissions";
export type {
  FolderPermission,
  NewFolderPermission,
  FileTool,
} from "./folderPermissions";

// Cron Jobs / Background Scheduler
export { cronJobs, cronRuns } from "./cron";
export type { CronJob, NewCronJob, CronRun, NewCronRun } from "./cron";

// Canvas State (Session-scoped Canvas Persistence)
export { canvasState } from "./canvasState";
export type { CanvasState, NewCanvasState } from "./canvasState";

// PARA Tasks (Command Center Task Infrastructure)
export { paraTasks } from "./paraTasks";
export type { ParaTask, NewParaTask } from "./paraTasks";

// Service Catalog + Connection Cache (Composio SQLite Cache)
export {
  serviceCatalog,
  connectionCache,
  accountCache,
} from "./serviceCatalog";
export type {
  ServiceCatalogEntry,
  NewServiceCatalogEntry,
  ConnectionCacheEntry,
  NewConnectionCacheEntry,
  AccountCacheEntry,
  NewAccountCacheEntry,
} from "./serviceCatalog";

// Canvas Artifacts (Named Widget Specs — Phase 6a)
export { canvasArtifacts } from "./canvasArtifacts";
export type { CanvasArtifact, NewCanvasArtifact } from "./canvasArtifacts";

// MCP Tool Permissions (IMPL-8: Tools & Services Redesign)
export { mcpToolPermissions } from "./mcpToolPermissions";
export type {
  McpToolPermission,
  NewMcpToolPermission,
  McpToolPermissionLevel,
} from "./mcpToolPermissions";

// Authoritative access-profile rules (Migration 0060)
export { toolAccessRules } from './toolAccessRules';
export type {
  ToolAccessRule,
  NewToolAccessRule,
  ToolAccessDecision,
  ToolAccessScopeKind,
  ToolAccessRuleState,
} from './toolAccessRules';

// Unrestricted-mode consent receipts (Migration 0064, #587 Phase B)
export { unrestrictedConsentReceipts } from './unrestrictedConsentReceipts';
export type {
  UnrestrictedConsentReceipt,
  NewUnrestrictedConsentReceipt,
} from './unrestrictedConsentReceipts';

// Durable, operation-bound path grants (Migration 0065, #587 Phase C2)
export { pathAccessGrants } from './pathAccessGrants';
export type {
  PathAccessGrant,
  NewPathAccessGrant,
  PathGrantCapability,
  PathGrantKind,
} from './pathAccessGrants';

// Derived MCP servers index (Wave 2 MCP catalog groundwork)
export { mcpServersIndex } from "./mcpServersIndex";
export type {
  McpServersIndexEntry,
  NewMcpServersIndexEntry,
} from "./mcpServersIndex";

// Bot Pairings & Sessions (Messaging Bot Integrations)
export { botPairings, botSessions } from "./bot";
export type {
  DbBotPairing,
  DbNewBotPairing,
  DbBotSession,
  DbNewBotSession,
} from "./bot";

// Page Version History (Version Snapshots with Diff)
export { pageVersions } from "./pageVersions";
export type { PageVersion, NewPageVersion } from "./pageVersions";

// Onboarding State (Phase 0.5a Task 0.5a — Environment Setup Wizard Data Contract)
export { onboardingState } from "./onboardingState";
export type {
  OnboardingStateRow,
  NewOnboardingStateRow,
} from "./onboardingState";

// =============================================================================
// Multica Backend Port (Migration 0045, 2026-04-22)
// =============================================================================

// Agents (filesystem-truth cache — backfilled from prompts/agents/*.md)
export { agents } from "./agents";
export type { Agent, NewAgent } from "./agents";

// Task Runs (one row per task × agent × invocation)
export { paraTaskRuns } from "./paraTaskRuns";
export type { ParaTaskRun, NewParaTaskRun } from "./paraTaskRuns";

// Task Run Messages (persistent event log — fidelity enabler)
export { taskRunMessages } from "./taskRunMessages";
export type { TaskRunMessage, NewTaskRunMessage } from "./taskRunMessages";

// Task Comments (flat in UI v1 — locked decision #5; parent_id schema-ready in 0046)
export { paraTaskComments } from "./paraTaskComments";
export type { ParaTaskComment, NewParaTaskComment } from "./paraTaskComments";

// Mentions (inbox routing)
export { mentions } from "./mentions";
export type { Mention, NewMention } from "./mentions";

// =============================================================================
// Multica Corrections (Migration 0046, 2026-04-22)
// =============================================================================

// Autopilots: WHAT to run (0046 split trigger/run logic into separate tables).
// Locked decision #4: acceptance_mode DEFAULT 'suggest' (AI-WITH-YOU gate).
export { autopilots } from "./autopilots";
export type { Autopilot, NewAutopilot } from "./autopilots";

// Autopilot Triggers: WHEN to run (1:N from autopilot — schedule/webhook/mention/api).
export { autopilotTriggers } from "./autopilotTriggers";
export type {
  AutopilotTrigger,
  NewAutopilotTrigger,
} from "./autopilotTriggers";

// Autopilot Runs: proposal + execution record (AI-WITH-YOU proposal storage).
// status='proposed' is the seam — user accepts to dispatch; never silent.
export { autopilotRuns } from "./autopilotRuns";
export type { AutopilotRun, NewAutopilotRun } from "./autopilotRuns";

// NOTE: `activity_log` table was dropped in migration 0046 (C1).
// Activity is derivable from `para_task_runs.status` transitions + system-kind
// entries in `para_task_comments`. Do not re-introduce a dedicated table.
