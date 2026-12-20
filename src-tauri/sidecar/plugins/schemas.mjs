/**
 * Plugin System Schemas (Zod v4)
 *
 * Validation schemas for plugin manifests, connector entries,
 * and the installed plugins registry.
 *
 * IMPORTANT: Uses Zod v4 conventions:
 * - z.record() requires two args: z.record(z.string(), z.unknown())
 * - z.object({...}) for all schemas (no shorthands)
 * - z.discriminatedUnion() for source types
 */

import { z } from 'zod';

// =============================================================================
// Shared Enums
// =============================================================================

/** Valid connector types for plugin integrations */
export const ConnectorTypeSchema = z.enum(['mcp-http', 'mcp-stdio']);

/** Plugin installation scope */
export const PluginScopeSchema = z.enum(['user', 'project', 'local']);

/**
 * Where a CLI dependency is resolved from (P2).
 *
 * `catalog` = a curated `cli-registry.json` slug (the ONLY source P2 installs —
 * curation is the load-bearing typosquat control per the dual-engine plugin
 * premortem). `npm`/`github`/`pip` are accepted for forward-compat but are
 * NOT installed in P2; they are deferred (logged, never silently dropped) until
 * the P4 marketplace vetting/signing model exists.
 */
export const CliDependencySourceSchema = z.enum(['catalog', 'npm', 'github', 'pip']);

/** Version-resolution policy for a CLI dependency (mirrors the Rust VersionPolicy). */
export const CliDependencyVersionPolicySchema = z.enum(['exact', 'majorFloat', 'latest']);

/**
 * A single CLI tool a plugin depends on (P2).
 *
 * On plugin install, every `source:'catalog'` entry is installed via the Rust
 * `install_tool` primitive (reusing the OSV gate + `--ignore-scripts` + pin).
 * On plugin uninstall, CLI tools owned solely by the plugin are revoked. The
 * authoritative revocation record is the CLI registry's `installedBy` field —
 * this manifest list is informational + UI-facing.
 */
export const CliDependencySchema = z.object({
  /** Resolution source. P2 installs `catalog` only. */
  source: CliDependencySourceSchema,
  /** Catalog slug (source=catalog) or package/repo ref (other sources, forward-compat). */
  ref: z.string().min(1),
  /** Optional version policy (defaults to the catalog entry's own policy). */
  versionPolicy: CliDependencyVersionPolicySchema.optional(),
});

// =============================================================================
// Plugin Manifest Schema
// =============================================================================

/**
 * Schema for a plugin's manifest file (.claude-plugin/plugin.json).
 *
 * Required fields: name (kebab-case), description.
 * Optional: version, author, homepage, repository, license, keywords,
 *           and component path overrides (commands, agents, skills, hooks, mcpServers, lspServers).
 */
export const PluginManifestSchema = z.object({
  /** Plugin name in kebab-case (lowercase letters, numbers, hyphens) */
  name: z
    .string()
    .min(1)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, {
      message: 'Plugin name must be kebab-case (lowercase letters, numbers, hyphens)',
    }),

  /** Semver version string (optional) */
  version: z.string().optional(),

  /** Human-readable description of the plugin */
  description: z.string().min(1),

  /** Plugin author name or organization */
  author: z.string().optional(),

  /** Homepage URL */
  homepage: z.string().optional(),

  /** Repository URL (e.g., GitHub) */
  repository: z.string().optional(),

  /** SPDX license identifier */
  license: z.string().optional(),

  /** Searchable keywords */
  keywords: z.array(z.string()).optional(),

  // Component path overrides (relative to plugin root)

  /** Path to commands directory */
  commands: z.string().optional(),

  /** Path to agents directory */
  agents: z.string().optional(),

  /** Path to skills directory */
  skills: z.string().optional(),

  /** Path to hooks configuration file */
  hooks: z.string().optional(),

  /** Path to MCP servers configuration file */
  mcpServers: z.string().optional(),

  /** Path to LSP servers configuration file */
  lspServers: z.string().optional(),

  /** Optional post-install command to run after plugin installation */
  postInstall: z.object({
    /** Shell command to execute (e.g., 'npm install --production') */
    command: z.string(),
    /** Working directory relative to plugin root (optional, defaults to plugin root) */
    cwd: z.string().optional(),
  }).optional(),

  /**
   * CLI tools this plugin depends on (P2). Installed on plugin install
   * (catalog source only), revoked on uninstall when no longer owned.
   */
  cliDependencies: z.array(CliDependencySchema).optional(),
});

// =============================================================================
// Connector Entry Schema
// =============================================================================

/** Schema for an alternative connector option */
const ConnectorAlternativeSchema = z.object({
  /** Alternative connector name */
  name: z.string().min(1),

  /** Connector type */
  type: ConnectorTypeSchema,

  /** URL for MCP HTTP connectors */
  url: z.string().optional(),

  /** Command for MCP stdio connectors */
  command: z.string().optional(),
});

/**
 * Schema for a single connector entry from CONNECTORS.md.
 *
 * Connectors map abstract categories (~~support platform) to concrete tools.
 * Each entry declares the included (default) tool and optional alternatives.
 */
export const ConnectorEntrySchema = z.object({
  /** Connector category (e.g., "Support", "CRM", "Chat") */
  category: z.string().min(1),

  /** Placeholder token used in skill templates (must start with ~~) */
  placeholder: z
    .string()
    .regex(/^~~/, { message: 'Placeholder must start with ~~' }),

  /** Name of the included (default) tool */
  included: z.string().min(1),

  /** Type of the included tool */
  includedType: ConnectorTypeSchema,

  /** Alternative tools that can replace the default */
  alternatives: z.array(ConnectorAlternativeSchema).optional(),
});

// =============================================================================
// Plugin Source Schemas (Discriminated Union)
// =============================================================================

/** Local plugin source (installed from filesystem path) */
const LocalSourceSchema = z.object({
  type: z.literal('local'),
  /** Absolute path to the original plugin source */
  path: z.string().min(1),
});

/** GitHub plugin source (cloned from repository) */
const GithubSourceSchema = z.object({
  type: z.literal('github'),
  /** GitHub repository in owner/repo format */
  repo: z.string().min(1),
  /** Git ref (branch, tag, or commit SHA) */
  ref: z.string().optional(),
});

/** Marketplace plugin source (downloaded from Orion marketplace) */
const MarketplaceSourceSchema = z.object({
  type: z.literal('marketplace'),
  /** Marketplace name (e.g., 'sidart10/orion-marketplace') */
  marketplace: z.string().min(1),
  /** Plugin directory name within the marketplace repo */
  dirName: z.string().min(1),
  /** License key for premium plugins */
  licenseKey: z.string().optional(),
});

/** Discriminated union of all plugin source types */
export const PluginSourceSchema = z.discriminatedUnion('type', [
  LocalSourceSchema,
  GithubSourceSchema,
  MarketplaceSourceSchema,
]);

// =============================================================================
// Installed Plugin Schema
// =============================================================================

/**
 * Schema for an installed plugin entry in the registry.
 *
 * Tracks metadata about where the plugin came from, its current state,
 * and integrity information for verification.
 */
export const InstalledPluginSchema = z.object({
  /** Plugin name (matches manifest name) */
  name: z.string().min(1),

  /** Installed version */
  version: z.string().optional(),

  /** Absolute path to the installed plugin directory */
  installPath: z.string().min(1),

  /** Where the plugin was installed from */
  source: PluginSourceSchema,

  /** Installation scope */
  scope: PluginScopeSchema,

  /** Whether the plugin is currently enabled */
  enabled: z.boolean(),

  /** ISO timestamp of initial installation */
  installedAt: z.string(),

  /** ISO timestamp of last update */
  updatedAt: z.string(),

  /** Git commit SHA at time of installation (for github sources) */
  gitCommitSha: z.string().optional(),

  /**
   * Trust tier (P4). `true` = verified provenance: the curated `orion-official`
   * marketplace (curation is the authenticity boundary) OR a first-party bundled
   * plugin. `false` = unverified: an arbitrary github repo or a user local path.
   *
   * This is PROVENANCE, not a security control — commit-pinning gives a verifiable
   * identity, not authenticity. DERIVED from `source` + `installPath` (see
   * `deriveVerified` in plugin-registry.mjs); a missing value on a pre-P4 entry is
   * re-derived at read time, never trusted as-is.
   */
  verified: z.boolean().optional(),

  /** Integrity hash for verification (e.g., sha256:...) */
  integrityHash: z.string().optional(),

  /**
   * CLI dependencies declared by the plugin manifest (P2). Persisted for UI
   * display + update reconciliation. NOT the revocation source of truth — the
   * CLI registry's per-tool `installedBy` ownership is authoritative (drift-proof
   * if the manifest changes between install and uninstall).
   */
  cliDependencies: z.array(CliDependencySchema).optional(),
});

// =============================================================================
// Installed Plugins Registry Schema
// =============================================================================

/**
 * Schema for the installed_plugins.json registry file.
 * Contains a version field for future format migrations and an array of installed plugins.
 */
export const InstalledPluginsRegistrySchema = z.object({
  /** Registry format version */
  version: z.number().int().positive(),

  /** Array of installed plugins */
  plugins: z.array(InstalledPluginSchema),
});
