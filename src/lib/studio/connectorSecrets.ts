/**
 * Connector BYO-key helpers (G1 — Phase 3b).
 *
 * When a remote MCP server uses an API key / PAT, the raw secret is stored in
 * the OS keychain under `connector:<slug>` (via `connectorCredentialsSet`) and
 * the server's `.mcp.json` entry carries only a `${ORION_CONNECTOR_<SLUG>}`
 * reference. The sidecar forwards the keychain value as that env var at spawn
 * (`config.rs::connector_env_var`) and `mcp-loader.mjs` expands the `${VAR}` in
 * the entry's headers/env at connect time — so the raw key never lands on disk.
 *
 * CONTRACT: {@link connectorEnvVar} MUST stay byte-identical to the Rust
 * `connector_env_var` transform (uppercase + `-`→`_`), or the loader cannot
 * resolve the ref the dialog writes. The slug round-trips through Rust's
 * `validate_connector_slug` (lowercase `[a-z0-9-]`, no leading/trailing hyphen).
 */

/**
 * Derive a connector slug from a user-typed server name.
 *
 * Lowercases, replaces every run of non-`[a-z0-9]` with a single hyphen, and
 * trims leading/trailing hyphens — producing a slug that satisfies Rust's
 * `validate_connector_slug`. Returns `""` for a name with no alphanumerics
 * (callers must treat that as invalid).
 */
export function connectorSlugFromName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Keychain slug for MCP server-owned secrets.
 *
 * Wave 2 keeps MCP secrets in the existing connector credential flow, but
 * namespaces them away from first-party connector slugs:
 * `server name` -> `mcp-<slug>` -> `ORION_CONNECTOR_MCP_<SLUG>`.
 */
export function mcpConnectorSlugFromName(name: string): string {
  const slug = connectorSlugFromName(name)
  if (!slug) return ''
  return slug.startsWith('mcp-') ? slug : `mcp-${slug}`
}

/**
 * Env var a connector key is forwarded to the sidecar as.
 *
 * MUST match `src-tauri/src/sidecar/config.rs::connector_env_var`
 * (`ORION_CONNECTOR_` + uppercase slug with `-`→`_`).
 */
export function connectorEnvVar(slug: string): string {
  return `ORION_CONNECTOR_${slug.toUpperCase().replace(/-/g, '_')}`
}

/**
 * The `${ORION_CONNECTOR_<SLUG>}` reference written into a server's `.mcp.json`
 * header/env value. `mcp-loader.mjs::expandEnvVars` resolves it at connect time.
 */
export function connectorVarRef(slug: string): string {
  return `\${${connectorEnvVar(slug)}}`
}
