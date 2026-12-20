/**
 * Plugin System Types (Frontend)
 *
 * TypeScript type definitions for the Orion plugin system.
 * These mirror the Zod schemas in src-tauri/sidecar/plugins/schemas.mjs
 * but are pure types with NO runtime validation (no Zod dependency).
 *
 * Used by frontend components, stores, and IPC wrappers.
 */

// =============================================================================
// Connector Types
// =============================================================================

/** Supported connector transport types */
export type ConnectorType = 'mcp-http' | 'mcp-stdio';

/** An alternative connector that can replace the default for a category */
export interface ConnectorAlternative {
  /** Alternative connector name */
  name: string;
  /** Connector transport type */
  type: ConnectorType;
  /** URL for MCP HTTP connectors */
  url?: string;
  /** Command for MCP stdio connectors */
  command?: string;
}

/**
 * A connector entry mapping an abstract category to a concrete tool.
 *
 * Skills use ~~category placeholders (e.g., ~~support platform) that resolve
 * to the included tool. Users can swap connectors by choosing an alternative.
 */
export interface ConnectorEntry {
  /** Connector category (e.g., "Support", "CRM", "Chat") */
  category: string;
  /** Placeholder token used in skill templates (starts with ~~) */
  placeholder: string;
  /** Name of the included (default) tool */
  included: string;
  /** Type of the included tool */
  includedType: ConnectorType;
  /** Alternative tools that can replace the default */
  alternatives?: ConnectorAlternative[];
}

// =============================================================================
// Plugin Manifest
// =============================================================================

/**
 * Plugin manifest as defined in .claude-plugin/plugin.json.
 *
 * Contains metadata about the plugin and optional path overrides
 * for where to find commands, agents, skills, hooks, and servers.
 */
export interface PluginManifest {
  /** Plugin name in kebab-case */
  name: string;
  /** Semver version string */
  version?: string;
  /** Human-readable description */
  description: string;
  /** Author name or organization */
  author?: string;
  /** Homepage URL */
  homepage?: string;
  /** Repository URL */
  repository?: string;
  /** SPDX license identifier */
  license?: string;
  /** Searchable keywords */
  keywords?: string[];

  // Component path overrides (relative to plugin root)
  /** Path to commands directory */
  commands?: string;
  /** Path to agents directory */
  agents?: string;
  /** Path to skills directory */
  skills?: string;
  /** Path to hooks configuration file */
  hooks?: string;
  /** Path to MCP servers configuration file */
  mcpServers?: string;
  /** Path to LSP servers configuration file */
  lspServers?: string;

  /** CLI tools this plugin depends on (P2 — installed on install, revoked on uninstall) */
  cliDependencies?: CliDependency[];
}

// =============================================================================
// CLI Dependency (P2)
// =============================================================================

/** Where a CLI dependency is resolved from. P2 installs `catalog` only. */
export type CliDependencySource = 'catalog' | 'npm' | 'github' | 'pip';

/** Version-resolution policy for a CLI dependency (mirrors the Rust VersionPolicy). */
export type CliDependencyVersionPolicy = 'exact' | 'majorFloat' | 'latest';

/** A single CLI tool a plugin depends on (mirrors CliDependencySchema). */
export interface CliDependency {
  /** Resolution source. P2 installs `catalog` only; others are deferred to P4. */
  source: CliDependencySource;
  /** Catalog slug (source=catalog) or package/repo ref (other sources). */
  ref: string;
  /** Optional version policy override. */
  versionPolicy?: CliDependencyVersionPolicy;
}

// =============================================================================
// Plugin Source (Discriminated Union)
// =============================================================================

/** Local plugin source (installed from filesystem path) */
export interface LocalSource {
  type: 'local';
  /** Absolute path to the original plugin source */
  path: string;
}

/** GitHub plugin source (cloned from repository) */
export interface GithubSource {
  type: 'github';
  /** GitHub repository in owner/repo format */
  repo: string;
  /** Git ref (branch, tag, or commit SHA) */
  ref?: string;
}

/** Marketplace plugin source (downloaded from Orion marketplace) */
export interface MarketplaceSource {
  type: 'marketplace';
  /** Unique plugin identifier in the marketplace */
  pluginId: string;
  /** License key for premium plugins */
  licenseKey?: string;
}

/** Discriminated union of all plugin installation sources */
export type PluginSource = LocalSource | GithubSource | MarketplaceSource;

/** Plugin installation scope */
export type PluginScope = 'user' | 'project' | 'local';

// =============================================================================
// Installed Plugin
// =============================================================================

/**
 * Metadata for an installed plugin as stored in installed_plugins.json.
 *
 * Tracks provenance, state, and integrity information.
 */
export interface InstalledPlugin {
  /** Plugin name (matches manifest name) */
  name: string;
  /** Installed version */
  version?: string;
  /** Absolute path to the installed plugin directory */
  installPath: string;
  /** Where the plugin was installed from */
  source: PluginSource;
  /** Installation scope */
  scope: PluginScope;
  /** Whether the plugin is currently enabled */
  enabled: boolean;
  /** ISO timestamp of initial installation */
  installedAt: string;
  /** ISO timestamp of last update */
  updatedAt: string;
  /** Git commit SHA at time of installation (for github sources) */
  gitCommitSha?: string;
  /**
   * Trust tier (P4). `true` = verified provenance (curated `orion-official`
   * marketplace OR first-party bundled); `false` = unverified (arbitrary github /
   * user local). PROVENANCE, not a security control — derived from source +
   * installPath. Surfaced for the future "unverified source" badge.
   */
  verified?: boolean;
  /** Integrity hash for verification (e.g., sha256:...) */
  integrityHash?: string;
  /** CLI dependencies declared by the manifest (P2 — informational; revocation ownership lives in the CLI registry) */
  cliDependencies?: CliDependency[];
}

// =============================================================================
// Plugin Info (Lightweight UI Type)
// =============================================================================

/**
 * Lightweight plugin information for UI display.
 *
 * A subset of InstalledPlugin + manifest data optimized for
 * rendering in settings panels and plugin lists.
 */
export interface PluginInfo {
  /** Plugin name */
  name: string;
  /** Plugin version */
  version?: string;
  /** Human-readable description */
  description: string;
  /** Whether the plugin is currently enabled */
  enabled: boolean;
  /** Author from manifest */
  author?: string;
  /** Keywords from manifest */
  keywords?: string[];
  /** Number of connectors defined by this plugin */
  connectorCount: number;
  /** Number of skills */
  skillCount: number;
  /** Number of agents */
  agentCount: number;
}

// =============================================================================
// Agent Pack Detail Types (Marketplace)
// =============================================================================

/** A skill entry discovered from plugin skills/ directory */
export interface SkillEntry {
  /** Skill directory name */
  name: string;
  /** Whether SKILL.md exists */
  hasSkillMd: boolean;
}

/** A lightweight agent entry discovered from plugin agents/ directory */
export interface AgentEntry {
  /** Agent name (filename without .md) */
  name: string;
}

/**
 * Full agent pack detail for the Marketplace detail page.
 * Extends InstalledPlugin with all discoverable content.
 */
export interface AgentPackDetail extends InstalledPlugin {
  /** Description from manifest */
  description: string;
  /** Author from manifest */
  author?: string;
  /** Keywords from manifest */
  keywords?: string[];
  /** Homepage URL from manifest */
  homepage?: string;
  /** Parsed connector entries from CONNECTORS.md */
  connectors: ConnectorEntry[];
  /** Skills discovered in skills/ directory */
  skills: SkillEntry[];
  /** Agents discovered in agents/ directory */
  agents: AgentEntry[];
}

// =============================================================================
// Marketplace Browse Types
// =============================================================================

/** Item kind discriminator for Browse tab */
export type MarketplaceItemKind = 'plugin' | 'skill';

/** Category for marketplace browsing */
export type BrowseCategory =
  | 'all'
  | 'productivity'
  | 'development'
  | 'creative'
  | 'research'
  | 'communication'
  | 'marketing'
  | 'finance'
  | 'hr'
  | 'product'
  | 'sales';

/** Sort options for Browse tab */
export type BrowseSortBy = 'featured' | 'newest' | 'most-installed';

/** Provenance bucket for Browse rows. */
export type MarketplaceSourceKind = 'curated-marketplace' | 'github';

/** Installability state for Browse rows. */
export type MarketplaceInstallState = 'installable' | 'coming_soon';

/** Pricing display information */
export interface PricingInfo {
  /** Display text: 'FREE', '$4.99', 'Coming Soon' */
  display: string;
  /** Numeric price in cents (0 for free, null for coming soon) */
  priceCents: number | null;
  /** Pricing variant for badge styling */
  variant: 'free' | 'paid' | 'coming-soon';
}

/** Creator information */
export interface CreatorInfo {
  /** Display name */
  name: string;
  /** Avatar URL (optional, shows initial circle if absent) */
  avatarUrl?: string;
}

/**
 * Unified marketplace item for Browse tab.
 * Both plugins and skills use identical card layout.
 */
export interface MarketplaceItem {
  /** Unique identifier (plugin name or skill dir name) */
  id: string;
  /** Item kind */
  kind: MarketplaceItemKind;
  /** Display name */
  name: string;
  /** Description (from manifest or SKILL.md first line) */
  description: string;
  /** Creator info */
  creator: CreatorInfo;
  /** Pricing info */
  pricing: PricingInfo;
  /** Install count (from cache or API) */
  installCount: number;
  /** Category tags */
  categories: BrowseCategory[];
  /** Search keywords */
  keywords: string[];
  /** Version string */
  version?: string;
  /** Whether already installed */
  isInstalled: boolean;
  /** Whether enabled (only meaningful if installed) */
  isEnabled?: boolean;
  /** Whether this is a featured item */
  isFeatured: boolean;
  /** Source marketplace name (null for built-in skills) */
  marketplace?: string;
  /** Plugin directory name in marketplace repo */
  dirName?: string;
  /** Icon URL or emoji (optional) */
  icon?: string;
  /** Last updated date */
  updatedAt?: string;
  /** Explicit Browse provenance; falls back to marketplace/github for legacy rows. */
  sourceKind?: MarketplaceSourceKind;
  /** Explicit install gate for non-installable rows. */
  installState?: MarketplaceInstallState;

  // Plugin-specific fields
  /** Number of connectors (plugins only) */
  connectorCount?: number;
  /** Number of skills (plugins only) */
  skillCount?: number;
  /** Number of agents (plugins only) */
  agentCount?: number;
}

/** Detail view mode */
export type DetailViewMode = 'pre-install' | 'post-install';
