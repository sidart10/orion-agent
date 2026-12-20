use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::Emitter;

/// Pinned uv version — update when upgrading uv support
const UV_VERSION: &str = "0.6.0";

/// Maximum allowed download size for tool binaries (200 MB)
const MAX_DOWNLOAD_BYTES: u64 = 200 * 1024 * 1024;

/// Allowed download URL hosts for tool binaries
const ALLOWED_DOWNLOAD_HOSTS: &[&str] = &[
    "github.com",
    "objects.githubusercontent.com",
    "github-releases.githubusercontent.com",
];

/// Bundle identifier — must match tauri.conf.json `identifier`
const APP_BUNDLE_ID: &str = "com.orionagent.app";

// ─── Types ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliToolDefinition {
    pub slug: String,
    pub binary_name: String,
    pub display_name: String,
    pub description: String,
    pub github_repo: String,
    pub category: ToolCategory,
    pub platform: ToolPlatform,
    pub install_method: InstallMethod,
    pub version_flag: String,
    pub iconify_icon: String,
    pub fallback_icon: String,
    pub capabilities: Vec<ToolCapability>,
    pub macos_permissions: Vec<MacosPermission>,
    pub identity_keyword: String,
    /// True for user-registered custom tools (see `CustomCliTool`); false for built-ins.
    #[serde(default)]
    pub custom: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCapability {
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolCategory {
    Apple,
    Web,
    Utility,
    /// Third-party AI coding CLIs Orion can delegate to (never Orion-installed).
    Delegation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ToolPlatform {
    MacosOnly,
    CrossPlatform,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InstallMethod {
    GithubRelease,
    PythonPackage {
        package_name: Option<String>,
    },
    /// npm package installed (pinned version) into a managed prefix via the
    /// bundled-or-system npm. `package_name` is the npm spec (e.g. `@shopify/cli`).
    #[serde(rename_all = "camelCase")]
    NpmPackage {
        package_name: Option<String>,
        /// When false (default), `npm install` runs with `--ignore-scripts` so the
        /// package's AND its full transitive dependency tree's lifecycle scripts
        /// never execute — the dominant npm-install RCE surface (T-transitive). Set
        /// `true` ONLY for a human-reviewed catalog entry that genuinely needs an
        /// install/build step; that per-entry decision IS the explicit review gate
        /// (the catalog is compile-time curated). shopify/ucp opt in to preserve
        /// their shipped install behaviour with no regression.
        #[serde(default)]
        allow_scripts: bool,
        /// How the install resolves the version. Defaults to `exact` (the pin is
        /// the only source — no network resolution, no regression for shipped
        /// tools like shopify/ucp). `majorFloat` installs the latest version that
        /// shares the pin's MAJOR (pin 2.3.1 → latest 2.x); `latest` installs the
        /// newest published version. Floating resolves ONCE, is OSV-vetted at the
        /// exact resolved version, then installed exact (resolve-once→vet→install).
        /// Skipped from serialization when `exact` to keep the vendored catalog clean.
        #[serde(default, skip_serializing_if = "VersionPolicy::is_exact")]
        version_policy: VersionPolicy,
    },
    /// User-registered binary (custom CLI tool) — Orion cannot install or update it.
    UserBinary,
    /// Installed and managed entirely outside Orion (delegation CLIs like
    /// gemini/codex/claude). Orion only discovers them on PATH and points the
    /// user at the official docs — there is NO Orion-managed install/update.
    #[serde(rename_all = "camelCase")]
    External {
        docs_url: String,
    },
}

/// Version resolution policy for npm CLI installs (P1). `exact` is the default
/// (and the safe one — no network, no regression for shipped tools). The gallery
/// offers `exact`/`majorFloat`; `latest` is opt-in per entry only. Whatever the
/// policy resolves to is OSV-vetted at the exact version before install.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum VersionPolicy {
    /// Install exactly the pinned version (the only source — no network resolution).
    #[default]
    Exact,
    /// Install the latest published version sharing the pin's MAJOR (pin 2.3.1 → 2.x).
    MajorFloat,
    /// Install the newest published version (weakest supply-chain; opt-in only).
    Latest,
}

impl VersionPolicy {
    /// `skip_serializing_if` helper — keeps `exact` (the default) out of the JSON.
    fn is_exact(&self) -> bool {
        matches!(self, VersionPolicy::Exact)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacosPermission {
    pub name: String,
    pub instruction: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolRegistry {
    pub tools: Vec<InstalledTool>,
    pub last_update_check: Option<String>,
    #[serde(default)]
    pub hidden_tools: Vec<String>,
    #[serde(default)]
    pub disabled_tools: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTool {
    pub slug: String,
    pub version: String,
    pub installed_at: String,
    pub binary_path: String,
    pub source: InstalledSource,
    #[serde(default)]
    pub sha256: Option<String>,
    /// Plugin names that declared this tool as a `cliDependency` (P2 revocation
    /// ownership — the authoritative, drift-proof record). A plugin-owned tool is
    /// auto-revoked on plugin uninstall ONLY when this set is empty afterward AND
    /// `user_installed` is false. `#[serde(default)]` keeps pre-P2 registries readable.
    #[serde(default)]
    pub installed_by: Vec<String>,
    /// True once a direct user-click install (`install_tool`) installed this tool —
    /// protects it from plugin-uninstall revocation. `#[serde(default)]`.
    #[serde(default)]
    pub user_installed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InstalledSource {
    Managed,
    SystemPath,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredTool {
    pub slug: String,
    pub installed: bool,
    pub version: Option<String>,
    pub source: Option<InstalledSource>,
    pub binary_path: Option<String>,
    pub latest_version: Option<String>,
    pub update_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolUpdateInfo {
    pub slug: String,
    pub installed_version: String,
    pub latest_version: String,
    pub update_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolInstallProgress {
    pub slug: String,
    pub stage: String,
    pub percent: u8,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
struct GithubRelease {
    tag_name: String,
    assets: Vec<GithubAsset>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GithubAsset {
    pub name: String,
    pub browser_download_url: String,
    #[allow(dead_code)]
    pub size: u64,
}

// ─── Tool Catalog ───────────────────────────────────────────────────────────

/// Test helper: unfiltered catalog access (bypasses platform filter).
pub fn get_tool_catalog_internal() -> Vec<CliToolDefinition> {
    build_tool_catalog()
}

/// The built-in CLI tool catalog, vendored as JSON.
///
/// The catalog is embedded at COMPILE time from `src/lib/generated/cli-registry.json`
/// (the same `src/lib/generated/` home as `models-catalog.json`) via `include_str!`,
/// so there is no runtime file read and nothing to bundle into the `.app` (see
/// `docs/architecture/tauri-resource-bundling.md`).
///
/// The JSON is the authored source of truth. To change the catalog, edit the JSON
/// and run the `cli_registry_json_is_canonical` guard; if its formatting drifts,
/// re-canonicalize it with the `#[ignore]`d `emit_cli_registry_json` generator.
/// The `cli_registry_json_parses_into_typed_catalog` guard fails CI loudly if the
/// JSON stops deserializing into the typed schema, so a bad edit can never reach
/// runtime where this `.expect()` would panic a Tauri command.
fn build_tool_catalog() -> Vec<CliToolDefinition> {
    serde_json::from_str(include_str!("../../../src/lib/generated/cli-registry.json"))
        .expect("cli-registry.json must deserialize into Vec<CliToolDefinition>")
}

// ─── Pinned Releases (supply-chain hardening) ───────────────────────────────
//
// Installs NEVER fetch `releases/latest`. Every Orion-managed tool is pinned to
// an exact git tag + per-platform asset name + SHA-256. The pin IS the update
// channel: new pins ship with app releases, and `discover_tools` flags
// `update_available` when an installed version drifts from the pin (no network).
//
// Pin data verified from the GitHub releases API (`digest` fields) on 2026-06-12.

#[derive(Debug, Clone)]
pub struct PinnedAsset {
    /// "macos" | "windows" | "linux"
    pub os: &'static str,
    /// Exact target arch ("aarch64" / "x86_64"); None = universal for that OS.
    pub arch: Option<&'static str>,
    /// Exact release asset filename — selected by equality, never by heuristic.
    pub asset_name: &'static str,
    /// Lowercase hex SHA-256 of the asset (no "sha256:" prefix).
    pub sha256: &'static str,
}

#[derive(Debug, Clone)]
pub enum PinnedInstall {
    GithubAssets {
        /// Git tag, e.g. "v0.3.1".
        version: &'static str,
        assets: &'static [PinnedAsset],
    },
    PythonWheel {
        /// Git tag, e.g. "v0.6.0".
        version: &'static str,
        wheel_url: &'static str,
        sha256: &'static str,
    },
}

/// The pinned install source for a built-in managed tool. `None` for
/// delegation CLIs, custom tools, and unknown slugs (which are not installable).
pub fn pinned_install(slug: &str) -> Option<PinnedInstall> {
    match slug {
        "remindctl" => Some(PinnedInstall::GithubAssets {
            version: "v0.3.1",
            assets: &[PinnedAsset {
                os: "macos",
                arch: None,
                asset_name: "remindctl-macos.zip",
                sha256: "1031bcee9df9842392b0de9986aadc4d0c8bf02646c428195d2110aa9434de19",
            }],
        }),
        "imsg" => Some(PinnedInstall::GithubAssets {
            version: "v0.11.1",
            assets: &[PinnedAsset {
                os: "macos",
                arch: None,
                asset_name: "imsg-macos.zip",
                sha256: "a25a541f0c4c8244f301a8495f875964dc4b0c3fd5cbf5ead6a64e4d282d940e",
            }],
        }),
        "peekaboo" => Some(PinnedInstall::GithubAssets {
            version: "v3.5.0",
            assets: &[PinnedAsset {
                os: "macos",
                arch: None,
                asset_name: "peekaboo-macos-universal.tar.gz",
                sha256: "974d98f6c9ac026092eafeaebb7af8c039c02e06884224a0f3ddb5fa14a2280f",
            }],
        }),
        "summarize" => Some(PinnedInstall::GithubAssets {
            version: "v0.17.3",
            assets: &[
                PinnedAsset {
                    os: "macos",
                    arch: Some("aarch64"),
                    asset_name: "summarize-macos-arm64-v0.17.3.tar.gz",
                    sha256: "ec3802ef4e600d937578cb4eb8a187569250a4aa08077627a8167a84a0ed3035",
                },
                PinnedAsset {
                    os: "macos",
                    arch: Some("x86_64"),
                    asset_name: "summarize-macos-x64-v0.17.3.tar.gz",
                    sha256: "b9ecc7b1d609d4670df7dc9953d49e342d55aa8bf0798c10a9c72c8255ba2142",
                },
            ],
        }),
        "memo" => Some(PinnedInstall::PythonWheel {
            version: "v0.6.0",
            wheel_url: "https://github.com/antoniorodr/memo/releases/download/v0.6.0/memo-0.6.0-py3-none-any.whl",
            sha256: "8564730343a278d30f6f2a4d97f164ae29783632cdb22a416eca6175a81f38c4",
        }),
        _ => None,
    }
}

/// The pinned npm package + version for a slug (the supply-chain control point
/// for npm-installed CLIs — installs never use `@latest`). npm itself verifies
/// the tarball integrity against the registry; we pin the VERSION so a surprise
/// upstream bump never lands silently. Update these on a deliberate version bump.
pub fn npm_pinned(slug: &str) -> Option<(&'static str, &'static str)> {
    match slug {
        // (package spec, pinned version) — verified live on the npm registry 2026-06-15.
        "shopify" => Some(("@shopify/cli", "4.1.0")),
        "ucp" => Some(("@shopify/ucp-cli", "0.6.2")),
        _ => None,
    }
}

/// The pinned version (git tag / wheel / npm) for a slug, regardless of install flavor.
pub fn pinned_version_for(slug: &str) -> Option<&'static str> {
    match pinned_install(slug) {
        Some(PinnedInstall::GithubAssets { version, .. }) => Some(version),
        Some(PinnedInstall::PythonWheel { version, .. }) => Some(version),
        None => npm_pinned(slug).map(|(_pkg, version)| version),
    }
}

/// Strip a single leading `v` so "v0.3.1" and "0.3.1" compare equal.
pub fn normalize_version(v: &str) -> &str {
    v.strip_prefix('v').unwrap_or(v)
}

/// Select the pinned asset for the current platform. Exact-arch pins win over
/// universal (arch=None) pins. Errors clearly when no pin exists for this
/// platform — we never fall back to heuristic asset picking for managed installs.
pub fn pick_pinned_asset<'a>(
    assets: &'a [PinnedAsset],
    os: &str,
    arch: &str,
) -> Result<&'a PinnedAsset, String> {
    assets
        .iter()
        .find(|a| a.os == os && a.arch == Some(arch))
        .or_else(|| assets.iter().find(|a| a.os == os && a.arch.is_none()))
        .ok_or_else(|| {
            format!(
                "No pinned release asset for this platform ({} / {}). \
                 The pinned version of this tool does not ship a binary for your system.",
                os, arch
            )
        })
}

/// Compare a computed SHA-256 hex digest against the pinned value. The caller
/// MUST discard the download and abort the install on Err — never extract,
/// chmod, or persist an unverified artifact.
pub fn verify_pinned_sha256(
    computed_hex: &str,
    expected_hex: &str,
    tool_display_name: &str,
    artifact_name: &str,
) -> Result<(), String> {
    if computed_hex.eq_ignore_ascii_case(expected_hex) {
        Ok(())
    } else {
        Err(format!(
            "Could not install {}: the downloaded file '{}' did not match the expected \
             SHA-256 checksum (possible upstream tampering). The download was discarded \
             and nothing was installed. Expected {}, got {}.",
            tool_display_name, artifact_name, expected_hex, computed_hex
        ))
    }
}

/// Reject install attempts for tools Orion does not manage. Pure — unit-tested
/// without network or an AppHandle.
pub fn ensure_installable(tool: &CliToolDefinition) -> Result<(), String> {
    match &tool.install_method {
        InstallMethod::External { docs_url } => Err(format!(
            "{} is installed and managed outside Orion — see {}",
            tool.display_name, docs_url
        )),
        InstallMethod::UserBinary => Err(format!(
            "{} is a custom tool registered by you — Orion cannot install or update it",
            tool.display_name
        )),
        InstallMethod::GithubRelease
        | InstallMethod::PythonPackage { .. }
        | InstallMethod::NpmPackage { .. } => Ok(()),
    }
}

// ─── Custom CLI Tools (user-registered binaries) ────────────────────────────
//
// Phase B of the Studio Tools tab: users can register ANY CLI binary (by PATH
// name or explicit path). Entries persist in app-data `tools/custom-tools.json`
// and are merged into the catalog at query time — built-in slugs always win.
// Custom tools are never installed/updated by Orion (InstallMethod::UserBinary).

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCliTool {
    pub slug: String,
    pub display_name: String,
    pub binary_name: String,
    /// Explicit binary location; when None, discovery falls back to PATH lookup.
    #[serde(default)]
    pub binary_path: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub capabilities: Vec<ToolCapability>,
    #[serde(default = "default_version_flag")]
    pub version_flag: String,
    #[serde(default)]
    pub added_at: String,
}

fn default_version_flag() -> String {
    "--version".into()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCliStore {
    #[serde(default)]
    pub tools: Vec<CustomCliTool>,
}

fn load_custom_store(app_data: &Path) -> CustomCliStore {
    let path = app_data.join("tools").join("custom-tools.json");
    match std::fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str(&content).unwrap_or_else(|e| {
            eprintln!(
                "[cli-tools] Warning: failed to parse custom-tools.json: {}",
                e
            );
            CustomCliStore::default()
        }),
        Err(_) => CustomCliStore::default(),
    }
}

fn save_custom_store(app_data: &Path, store: &CustomCliStore) -> Result<(), String> {
    let dir = app_data.join("tools");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("custom-tools.json");
    // Use PID + nanos timestamp to prevent concurrent write collisions
    let tmp_path = dir.join(format!(
        "custom-tools.json.tmp.{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let content = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    std::fs::write(&tmp_path, &content).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp_path, &path).map_err(|e| e.to_string())?;
    Ok(())
}

/// Derive a stable slug from a binary name: lowercase, alnum runs joined by '-'.
fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut last_dash = true; // trims leading separators
    for c in input.to_lowercase().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

/// Expand a leading `~/` to the user's home directory.
fn expand_tilde(path: &str) -> PathBuf {
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(path)
}

fn custom_to_definition(c: &CustomCliTool) -> CliToolDefinition {
    CliToolDefinition {
        slug: c.slug.clone(),
        binary_name: c.binary_name.clone(),
        display_name: c.display_name.clone(),
        description: if c.description.trim().is_empty() {
            format!("Custom CLI tool — runs the `{}` binary", c.binary_name)
        } else {
            c.description.clone()
        },
        github_repo: String::new(),
        category: ToolCategory::Utility,
        platform: ToolPlatform::CrossPlatform,
        install_method: InstallMethod::UserBinary,
        version_flag: c.version_flag.clone(),
        iconify_icon: "mdi:console".into(),
        fallback_icon: "Terminal".into(),
        capabilities: c.capabilities.clone(),
        macos_permissions: vec![],
        // Empty keyword = identity check degrades to "binary executes at all".
        identity_keyword: String::new(),
        custom: true,
    }
}

/// Built-in catalog + user-registered custom tools. De-dupes by slug — a
/// built-in slug always wins (a custom entry can never shadow a built-in).
fn build_full_catalog() -> Vec<CliToolDefinition> {
    let mut catalog = build_tool_catalog();
    let builtin_slugs: std::collections::HashSet<String> =
        catalog.iter().map(|t| t.slug.clone()).collect();
    let store = load_custom_store(&get_app_data());
    for c in &store.tools {
        if !builtin_slugs.contains(&c.slug) {
            catalog.push(custom_to_definition(c));
        }
    }
    catalog
}

/// Sidecar-readable snapshot of the merged CLI tool catalog
/// (`tools/catalog-snapshot.json`). The sidecar cannot call Tauri commands,
/// so it reads this file to inject an "installed CLI tools" section into the
/// system prompt — without it the model has NO IDEA the native/custom CLI
/// tools exist (prompt-source parity). Rewritten at app startup and on every
/// catalog mutation (custom add/remove, install/uninstall). Best-effort:
/// failures are logged, never propagated.
/// Pure snapshot builder (unit-testable without filesystem access).
///
/// Snapshot contract (the sidecar's `<installed_cli_tools>` section depends on
/// these exact fields): every tool entry carries
///   - `"toolKind"`: `"native"` | `"delegation"` — `InstallMethod::External`
///     → "delegation"; everything else (incl. custom) → "native".
///   - `"docsUrl"`: the External docs link, or `null` for native tools.
pub fn build_catalog_snapshot_json(
    catalog: &[CliToolDefinition],
    custom_paths: &std::collections::HashMap<String, String>,
) -> serde_json::Value {
    let tools: Vec<serde_json::Value> = catalog
        .iter()
        .map(|t| {
            let (tool_kind, docs_url): (&str, Option<&str>) = match &t.install_method {
                InstallMethod::External { docs_url } => ("delegation", Some(docs_url.as_str())),
                _ => ("native", None),
            };
            serde_json::json!({
                "slug": t.slug,
                "displayName": t.display_name,
                "description": t.description,
                "binaryName": t.binary_name,
                "binaryPath": custom_paths.get(&t.slug),
                "capabilities": t.capabilities.iter().map(|c| c.label.clone()).collect::<Vec<String>>(),
                "custom": t.custom,
                "toolKind": tool_kind,
                "docsUrl": docs_url,
                // The pinned version (git tag / wheel / npm) the install resolves to,
                // or null for delegation/custom tools (T1-drift: the system prompt
                // reads this snapshot, so the model sees which version it drives).
                "version": pinned_version_for(&t.slug),
            })
        })
        .collect();
    serde_json::json!({ "tools": tools })
}

pub fn write_catalog_snapshot() {
    let app_data = get_app_data();
    let dir = app_data.join("tools");
    if let Err(e) = std::fs::create_dir_all(&dir) {
        eprintln!("[cli-tools] Warning: snapshot dir create failed: {}", e);
        return;
    }
    let store = load_custom_store(&app_data);
    let custom_paths: std::collections::HashMap<String, String> = store
        .tools
        .iter()
        .filter_map(|c| c.binary_path.clone().map(|p| (c.slug.clone(), p)))
        .collect();
    let snapshot = build_catalog_snapshot_json(&build_full_catalog(), &custom_paths);
    let path = dir.join("catalog-snapshot.json");
    let tmp_path = dir.join(format!(
        "catalog-snapshot.json.tmp.{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let content = match serde_json::to_string_pretty(&snapshot) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[cli-tools] Warning: snapshot serialize failed: {}", e);
            return;
        }
    };
    if let Err(e) = std::fs::write(&tmp_path, &content)
        .and_then(|_| std::fs::rename(&tmp_path, &path))
    {
        eprintln!("[cli-tools] Warning: snapshot write failed: {}", e);
    }
}

// ─── Asset Resolution ───────────────────────────────────────────────────────

/// Legacy heuristic asset picker — no longer used by installs (assets are
/// pinned by exact name + sha256 via `pinned_install`). Kept for reference.
#[allow(dead_code)]
pub fn pick_release_asset(assets: &[GithubAsset], os: &str, arch: &str) -> Result<GithubAsset, String> {
    let platform_keywords: &[&str] = match os {
        "macos" => &["macos", "darwin", "osx", "apple"],
        "windows" => &["windows", "win"],
        "linux" => &["linux"],
        _ => return Err(format!("Unsupported OS: {}", os)),
    };

    let platform_matches: Vec<&GithubAsset> = assets
        .iter()
        .filter(|a| {
            let n = a.name.to_lowercase();
            platform_keywords.iter().any(|kw| n.contains(kw))
        })
        .collect();

    if platform_matches.is_empty() {
        return Err(format!("No assets found for platform: {}", os));
    }

    // Filter out GUI installers, keep only CLI archives
    let binaries: Vec<&&GithubAsset> = platform_matches
        .iter()
        .filter(|a| {
            let n = a.name.to_lowercase();
            !n.ends_with(".dmg")
                && !n.ends_with(".pkg")
                && !n.ends_with(".msi")
                && !n.ends_with(".exe")
                && !n.contains(".app.")
                && (n.ends_with(".zip") || n.ends_with(".tar.gz") || n.ends_with(".tgz"))
        })
        .collect();

    if binaries.is_empty() {
        return Err("No CLI binary assets found (only GUI installers)".into());
    }

    // Prefer universal > arch-specific
    let arch_keywords: &[&str] = match arch {
        "aarch64" => &["universal", "arm64", "aarch64"],
        "x86_64" => &["universal", "x64", "x86_64", "amd64"],
        _ => &["universal"],
    };

    for kw in arch_keywords {
        if let Some(asset) = binaries.iter().find(|a| a.name.to_lowercase().contains(kw)) {
            return Ok((**asset).clone());
        }
    }

    // Fallback: first binary asset
    Ok((*binaries[0]).clone())
}

/// Legacy heuristic wheel picker — no longer used by installs (the memo wheel
/// is pinned by exact URL + sha256 via `pinned_install`). Kept for reference.
#[allow(dead_code)]
pub fn pick_wheel_asset(assets: &[GithubAsset]) -> Result<GithubAsset, String> {
    assets
        .iter()
        .find(|a| a.name.ends_with(".whl"))
        .cloned()
        .ok_or_else(|| "No .whl asset found in release".into())
}

// ─── Helpers ────────────────────────────────────────────────────────────────

pub fn parse_version_output(output: &str) -> Option<String> {
    let re = regex::Regex::new(r"(\d+\.\d+\.\d+[-.\w]*)").ok()?;
    let first_line = output.lines().next().unwrap_or(output).trim();
    re.find(first_line).map(|m| m.as_str().to_string())
}

pub fn summarize_install_error(stderr: &str) -> String {
    let lines: Vec<&str> = stderr
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .collect();
    let error_line = lines.iter().find(|l| {
        let lower = l.to_lowercase();
        lower.starts_with("error") || lower.contains("failed") || lower.contains("err!")
    });
    let summary = error_line.unwrap_or_else(|| lines.last().unwrap_or(&"Unknown error"));
    if summary.len() > 200 {
        // Find the last char boundary at or before byte 197 (safe UTF-8 truncation)
        let mut truncate_at = 197;
        while truncate_at > 0 && !summary.is_char_boundary(truncate_at) {
            truncate_at -= 1;
        }
        format!("{}...", &summary[..truncate_at])
    } else {
        summary.to_string()
    }
}

fn get_app_data() -> PathBuf {
    dirs::data_dir()
        .unwrap_or_else(|| std::env::temp_dir())
        .join(APP_BUNDLE_ID)
}

fn get_tools_dir() -> PathBuf {
    get_app_data().join("tools")
}

pub fn load_registry(app_data: &Path) -> ToolRegistry {
    let path = app_data.join("tools").join("registry.json");
    match std::fs::read_to_string(&path) {
        Ok(content) => serde_json::from_str(&content).unwrap_or_else(|e| {
            eprintln!(
                "[cli-tools] Warning: failed to parse registry.json: {}",
                e
            );
            ToolRegistry {
                tools: vec![],
                last_update_check: None,
                hidden_tools: vec![],
                disabled_tools: vec![],
            }
        }),
        Err(_) => ToolRegistry {
            tools: vec![],
            last_update_check: None,
            hidden_tools: vec![],
            disabled_tools: vec![],
        },
    }
}

pub fn save_registry(app_data: &Path, registry: &ToolRegistry) -> Result<(), String> {
    let dir = app_data.join("tools");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("registry.json");
    // Use PID + nanos timestamp to prevent concurrent write collisions
    let tmp_path = dir.join(format!(
        "registry.json.tmp.{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let content = serde_json::to_string_pretty(registry).map_err(|e| e.to_string())?;
    std::fs::write(&tmp_path, &content).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp_path, &path).map_err(|e| e.to_string())?;
    Ok(())
}

/// Validate that a download URL is from an allowed host and uses HTTPS.
pub fn validate_download_url(url_str: &str) -> Result<(), String> {
    let parsed =
        url::Url::parse(url_str).map_err(|e| format!("Invalid download URL: {}", e))?;

    if parsed.scheme() != "https" {
        return Err("Download URL must use HTTPS".into());
    }

    let host = parsed.host_str().unwrap_or("");
    if !ALLOWED_DOWNLOAD_HOSTS
        .iter()
        .any(|&h| host == h || host.ends_with(&format!(".{}", h)))
    {
        return Err(format!(
            "Download URL host '{}' not in allowlist",
            host
        ));
    }
    Ok(())
}

/// Download a file with size-limit enforcement, streaming to a temp file.
/// Returns the bytes and the SHA-256 hex digest.
async fn download_with_limit(
    client: &reqwest::Client,
    url: &str,
    max_bytes: u64,
) -> Result<(Vec<u8>, String), String> {
    let resp = client
        .get(url)
        .header("User-Agent", "orion-butler")
        .send()
        .await
        .map_err(|e| format!("Download failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Download failed with status: {}", resp.status()));
    }

    // Check Content-Length header first (if present)
    if let Some(content_length) = resp.content_length() {
        if content_length > max_bytes {
            return Err(format!(
                "Download too large: {} bytes (max {} bytes)",
                content_length, max_bytes
            ));
        }
    }

    // Stream chunks with byte counting
    let mut bytes = Vec::new();
    let mut total: u64 = 0;
    let mut stream = resp;
    while let Some(chunk) = stream
        .chunk()
        .await
        .map_err(|e| format!("Failed to read download chunk: {}", e))?
    {
        total += chunk.len() as u64;
        if total > max_bytes {
            return Err(format!(
                "Download exceeded size limit during streaming: {} bytes read (max {} bytes)",
                total, max_bytes
            ));
        }
        bytes.extend_from_slice(&chunk);
    }

    // Compute SHA-256
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    let sha256 = hex::encode(hasher.finalize());

    Ok((bytes, sha256))
}

/// Used ONLY by the superseded `check_tool_updates` path. Installs are pinned —
/// they go through `fetch_release_by_tag`, never `releases/latest`.
async fn fetch_latest_release(github_repo: &str) -> Result<GithubRelease, String> {
    let url = format!(
        "https://api.github.com/repos/{}/releases/latest",
        github_repo
    );
    fetch_release_from_url(&url).await
}

/// Fetch a release by its exact pinned tag (`releases/tags/{tag}`).
/// Note: steipete/remindctl was repo-moved (the API answers HTTP 301);
/// reqwest follows redirects by default — keep it that way.
async fn fetch_release_by_tag(github_repo: &str, tag: &str) -> Result<GithubRelease, String> {
    let url = format!(
        "https://api.github.com/repos/{}/releases/tags/{}",
        github_repo, tag
    );
    fetch_release_from_url(&url).await
}

async fn fetch_release_from_url(url: &str) -> Result<GithubRelease, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
    let resp = client
        .get(url)
        .header("User-Agent", "orion-butler")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("GitHub API request failed: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub API returned {}: {}",
            resp.status(),
            resp.text().await.unwrap_or_default()
        ));
    }

    resp.json::<GithubRelease>()
        .await
        .map_err(|e| format!("Failed to parse GitHub release: {}", e))
}

fn get_current_os() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

fn get_current_arch() -> &'static str {
    std::env::consts::ARCH
}

// ─── Archive Extraction ─────────────────────────────────────────────────────

pub fn extract_binary(
    archive_path: &Path,
    binary_name: &str,
    dest_dir: &Path,
) -> Result<PathBuf, String> {
    let file_name = archive_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("");

    if file_name.ends_with(".tar.gz") || file_name.ends_with(".tgz") {
        extract_tar_gz(archive_path, binary_name, dest_dir)
    } else if file_name.ends_with(".zip") {
        extract_zip(archive_path, binary_name, dest_dir)
    } else {
        Err(format!("Unsupported archive format: {}", file_name))
    }
}

fn extract_tar_gz(
    archive_path: &Path,
    binary_name: &str,
    dest_dir: &Path,
) -> Result<PathBuf, String> {
    use flate2::read::GzDecoder;
    use tar::Archive;

    let file = std::fs::File::open(archive_path).map_err(|e| e.to_string())?;
    let decoder = GzDecoder::new(file);
    let mut archive = Archive::new(decoder);
    let final_path = dest_dir.join(binary_name);

    // Extract only the target binary — entry-by-entry to prevent path traversal
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path().map_err(|e| e.to_string())?;

        // Security: reject entries with parent dir traversal
        if path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            continue;
        }

        // Match by filename (binary may be nested in a subdirectory)
        if path.file_name().and_then(|n| n.to_str()) == Some(binary_name) {
            entry.unpack(&final_path).map_err(|e| e.to_string())?;
            return Ok(final_path);
        }
    }

    Err(format!("Binary '{}' not found in tar.gz archive", binary_name))
}

fn extract_zip(
    archive_path: &Path,
    binary_name: &str,
    dest_dir: &Path,
) -> Result<PathBuf, String> {
    let file = std::fs::File::open(archive_path).map_err(|e| e.to_string())?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
    let final_path = dest_dir.join(binary_name);

    // Extract only the target binary — entry-by-entry to prevent path traversal
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let entry_path = match entry.enclosed_name() {
            Some(p) => p.to_owned(),
            None => continue, // Skip entries with unsafe paths (zip-slip protection)
        };

        // Match by filename (binary may be nested in a subdirectory)
        if entry_path.file_name().and_then(|n| n.to_str()) == Some(binary_name) {
            let mut outfile = std::fs::File::create(&final_path).map_err(|e| e.to_string())?;
            std::io::copy(&mut entry, &mut outfile).map_err(|e| e.to_string())?;
            return Ok(final_path);
        }
    }

    Err(format!("Binary '{}' not found in zip archive", binary_name))
}

#[allow(dead_code)]
// TODO: use for flat-binary installs (non-archive GitHub releases)
fn find_binary_in_dir(dir: &Path, binary_name: &str) -> Result<PathBuf, String> {
    // Check root first
    let root_path = dir.join(binary_name);
    if root_path.exists() {
        return Ok(root_path);
    }

    // Search recursively (binary may be inside a subdirectory)
    fn search(dir: &Path, name: &str) -> Option<PathBuf> {
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() && path.file_name().and_then(|n| n.to_str()) == Some(name) {
                    return Some(path);
                }
                if path.is_dir() {
                    if let Some(found) = search(&path, name) {
                        return Some(found);
                    }
                }
            }
        }
        None
    }

    search(dir, binary_name)
        .ok_or_else(|| format!("Binary '{}' not found in archive", binary_name))
}

// ─── Python Tool Install ────────────────────────────────────────────────────

async fn find_or_bootstrap_uv(app_data: &Path) -> Result<PathBuf, String> {
    let uv_bin_dir = app_data.join("bin");
    let uv_binary_name = if cfg!(windows) { "uv.exe" } else { "uv" };
    let uv_app_path = uv_bin_dir.join(uv_binary_name);

    // 1. Check app_data/bin/uv (managed location)
    if uv_app_path.exists() {
        return Ok(uv_app_path);
    }

    // 2. Check system PATH
    let which_cmd = if cfg!(windows) { "where" } else { "which" };
    if let Ok(output) = tokio::process::Command::new(which_cmd)
        .arg("uv")
        .output()
        .await
    {
        if output.status.success() {
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !path.is_empty() {
                return Ok(PathBuf::from(path));
            }
        }
    }

    // 3. Bootstrap on demand — download version-pinned installer to temp file, then execute.
    //    Never pipe curl directly to sh (shell injection + no integrity audit).
    std::fs::create_dir_all(&uv_bin_dir).map_err(|e| e.to_string())?;

    #[cfg(not(target_os = "windows"))]
    {
        let installer_url = format!(
            "https://astral.sh/uv/{}/install.sh",
            UV_VERSION
        );

        // Download installer to temp file via reqwest (no curl | sh)
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
        let resp = client
            .get(&installer_url)
            .send()
            .await
            .map_err(|e| format!("Failed to download uv installer: {}", e))?;

        if !resp.status().is_success() {
            return Err(format!(
                "Failed to download uv installer: HTTP {}",
                resp.status()
            ));
        }

        let installer_bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed to read uv installer body: {}", e))?;

        // Log SHA-256 of installer for auditing
        {
            use sha2::{Digest, Sha256};
            let mut hasher = Sha256::new();
            hasher.update(&installer_bytes);
            let sha256 = hex::encode(hasher.finalize());
            eprintln!(
                "[cli_tools] uv installer v{} SHA-256: {}",
                UV_VERSION, sha256
            );
        }

        // Write to temp file
        let tmp_dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        let installer_path = tmp_dir.path().join("install.sh");
        std::fs::write(&installer_path, &installer_bytes).map_err(|e| e.to_string())?;

        // Execute from file with UV_INSTALL_DIR as env var (not interpolated into shell string)
        let status = tokio::process::Command::new("sh")
            .arg(&installer_path)
            .env("UV_INSTALL_DIR", &uv_bin_dir)
            .status()
            .await
            .map_err(|e| format!("Failed to run uv installer: {}", e))?;

        if !status.success() {
            return Err("uv installer exited with non-zero status".into());
        }
    }

    #[cfg(target_os = "windows")]
    {
        let installer_url = format!(
            "https://astral.sh/uv/{}/install.ps1",
            UV_VERSION
        );

        // Download installer to temp file via reqwest
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()
            .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
        let resp = client
            .get(&installer_url)
            .send()
            .await
            .map_err(|e| format!("Failed to download uv installer: {}", e))?;

        if !resp.status().is_success() {
            return Err(format!(
                "Failed to download uv installer: HTTP {}",
                resp.status()
            ));
        }

        let installer_bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("Failed to read uv installer body: {}", e))?;

        // Log SHA-256 of installer for auditing
        {
            use sha2::{Digest, Sha256};
            let mut hasher = Sha256::new();
            hasher.update(&installer_bytes);
            let sha256 = hex::encode(hasher.finalize());
            eprintln!(
                "[cli_tools] uv installer v{} SHA-256: {}",
                UV_VERSION, sha256
            );
        }

        // Write to temp file
        let tmp_dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        let installer_path = tmp_dir.path().join("install.ps1");
        std::fs::write(&installer_path, &installer_bytes).map_err(|e| e.to_string())?;

        let status = tokio::process::Command::new("powershell")
            .args([
                "-ExecutionPolicy",
                "ByPass",
                "-File",
            ])
            .arg(&installer_path)
            .env("UV_INSTALL_DIR", &uv_bin_dir)
            .status()
            .await
            .map_err(|e| format!("Failed to run uv installer: {}", e))?;

        if !status.success() {
            return Err("uv installer exited with non-zero status".into());
        }
    }

    if uv_app_path.exists() {
        Ok(uv_app_path)
    } else {
        Err("uv installer completed but binary not found at expected path".into())
    }
}

async fn install_python_tool(
    slug: &str,
    display_name: &str,
    binary_name: &str,
    app_data: &Path,
    app: &tauri::AppHandle,
) -> Result<InstalledTool, String> {
    // 0. Resolve the pinned wheel — installs never use `releases/latest`.
    let (pin_version, wheel_url, wheel_sha256) = match pinned_install(slug) {
        Some(PinnedInstall::PythonWheel {
            version,
            wheel_url,
            sha256,
        }) => (version, wheel_url, sha256),
        _ => {
            return Err(format!(
                "No pinned wheel is defined for '{}'. Update Orion to get current tool pins.",
                slug
            ))
        }
    };
    let version = normalize_version(pin_version).to_string();

    // 1. Find or bootstrap uv
    let uv_path = find_or_bootstrap_uv(app_data).await.map_err(|e| {
        format!(
            "uv is required for Python tools but could not be found or installed: {}. \
             Install uv manually: curl -LsSf https://astral.sh/uv/install.sh | sh",
            e
        )
    })?;

    // 2. Download the pinned wheel over the existing hardened HTTPS path and
    //    verify its SHA-256 BEFORE anything touches `uv pip install`.
    emit_progress(
        app,
        slug,
        "downloading",
        10,
        &format!("Downloading {} v{}...", display_name, version),
    );
    validate_download_url(wheel_url)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
    let (wheel_bytes, wheel_actual_sha) =
        download_with_limit(&client, wheel_url, MAX_DOWNLOAD_BYTES).await?;

    let wheel_name = wheel_url.rsplit('/').next().unwrap_or("package.whl");
    emit_progress(app, slug, "verifying", 20, "Verifying checksum...");
    // Fail-loud on mismatch — bytes are dropped, nothing was written to disk.
    verify_pinned_sha256(&wheel_actual_sha, wheel_sha256, display_name, wheel_name)?;
    eprintln!(
        "[cli_tools] Verified {} ({} bytes), SHA-256: {}",
        wheel_name,
        wheel_bytes.len(),
        wheel_actual_sha
    );

    // Persist the VERIFIED wheel to a temp file (uv needs the canonical wheel
    // filename to parse name/version/tags). Temp dir auto-cleans via RAII.
    let wheel_tmp_dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let wheel_path = wheel_tmp_dir.path().join(wheel_name);
    std::fs::write(&wheel_path, &wheel_bytes).map_err(|e| e.to_string())?;

    // 3. Create isolated venv
    let tools_dir = app_data.join("tools");
    std::fs::create_dir_all(&tools_dir).map_err(|e| e.to_string())?;
    let venv_dir = tools_dir.join(format!("{}-venv", slug));

    emit_progress(app, slug, "installing", 30, "Creating Python virtual environment...");

    let venv_output = tokio::process::Command::new(&uv_path)
        .args(["venv", "--python", "3.13", &venv_dir.to_string_lossy()])
        .output()
        .await
        .map_err(|e| format!("Failed to create venv: {}", e))?;

    if !venv_output.status.success() {
        let stderr = String::from_utf8_lossy(&venv_output.stderr);
        let detail = summarize_install_error(&stderr);
        return Err(format!("Failed to create Python virtual environment: {}", detail));
    }

    // 4. Install wheel
    emit_progress(
        app,
        slug,
        "installing",
        50,
        &format!("Installing {} v{}...", slug, version),
    );

    let python_path = if cfg!(windows) {
        venv_dir.join("Scripts").join("python.exe")
    } else {
        venv_dir.join("bin").join("python")
    };

    // Install from the VERIFIED local wheel — never a remote URL.
    let pip_output = tokio::process::Command::new(&uv_path)
        .args([
            "pip",
            "install",
            "--python",
            &python_path.to_string_lossy(),
            &wheel_path.to_string_lossy(),
        ])
        .output()
        .await
        .map_err(|e| format!("Failed to install wheel: {}", e))?;

    if !pip_output.status.success() {
        // Clean up failed venv
        let _ = std::fs::remove_dir_all(&venv_dir);
        let stderr = String::from_utf8_lossy(&pip_output.stderr);
        let detail = summarize_install_error(&stderr);
        return Err(format!("Failed to install {} via uv pip: {}", slug, detail));
    }

    // 5. Symlink or copy binary
    let venv_bin = if cfg!(windows) {
        venv_dir.join("Scripts").join(format!("{}.exe", binary_name))
    } else {
        venv_dir.join("bin").join(binary_name)
    };
    let final_path = tools_dir.join(binary_name);

    if final_path.exists() {
        let _ = std::fs::remove_file(&final_path);
    }

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&venv_bin, &final_path).map_err(|e| {
            let _ = std::fs::remove_dir_all(&venv_dir);
            format!(
                "Failed to symlink {} -> {}: {}",
                venv_bin.display(),
                final_path.display(),
                e
            )
        })?;
    }
    #[cfg(windows)]
    {
        std::fs::copy(&venv_bin, &final_path).map_err(|e| {
            let _ = std::fs::remove_dir_all(&venv_dir);
            e.to_string()
        })?;
    }

    emit_progress(app, slug, "complete", 100, &format!("{} v{} installed", slug, version));

    Ok(InstalledTool {
        slug: slug.to_string(),
        // The pinned version — recorded so pin-based update detection works.
        version,
        installed_at: chrono::Utc::now().to_rfc3339(),
        binary_path: final_path.to_string_lossy().to_string(),
        source: InstalledSource::Managed,
        sha256: Some(wheel_actual_sha),
        // Ownership is merged by `record_installed_tool` at the call site.
        installed_by: Vec::new(),
        user_installed: false,
    })
}

// ─── npm Tool Install ───────────────────────────────────────────────────────

/// Managed-prefix dir for npm-installed CLIs. Its `node_modules/.bin` is added
/// to the agent PATH (sidecar/config.rs) so installed bins run by bare name.
pub fn npm_tools_dir(app_data: &Path) -> PathBuf {
    app_data.join("cli-npm")
}

/// Resolve an npm invocation: the bundled node + bundled `npm-cli.js` if present
/// (the release bundle ships npm under `node/lib/node_modules/npm/`),
/// else the system `npm` on PATH. Mirrors `find_or_bootstrap_uv`'s
/// bundled→system→error pattern. Returns `(program, leading_args)` — e.g.
/// `(node, [npm-cli.js])` or `(npm, [])`.
/// Build the argument vector for `npm install <spec>` into the managed prefix.
///
/// Pure + unit-tested (T-transitive guard). When `allow_scripts` is false (the
/// default for every catalog entry that does not explicitly opt in), the args
/// include `--ignore-scripts` so neither the named package nor any package in
/// its transitive dependency tree can run a preinstall/install/postinstall
/// lifecycle script during the install. That neutralises the dominant npm-install
/// remote-code-execution surface that an OSV name-check cannot see (it only knows
/// the top-level name). `allow_scripts: true` is a deliberate, human-reviewed
/// per-catalog-entry decision.
fn npm_install_args(spec: &str, prefix: &str, allow_scripts: bool) -> Vec<String> {
    let mut args = vec![
        "install".to_string(),
        spec.to_string(),
        "--prefix".to_string(),
        prefix.to_string(),
        "--no-fund".to_string(),
        "--no-audit".to_string(),
        "--no-save".to_string(),
        "--loglevel".to_string(),
        "error".to_string(),
    ];
    if !allow_scripts {
        args.push("--ignore-scripts".to_string());
    }
    args
}

/// Pure: pick the resolved version from `npm view <spec> version --json` output.
///
/// npm prints a JSON STRING for a single match (`"2.3.1"`) or a JSON ARRAY of all
/// matching versions in ascending semver order (`["2.1.0","2.3.1"]`); the highest
/// is therefore the last array element. Returns `None` for empty/garbage output.
fn parse_npm_view_versions_json(stdout: &str) -> Option<String> {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return None;
    }
    match serde_json::from_str::<serde_json::Value>(trimmed).ok()? {
        serde_json::Value::String(s) if !s.is_empty() => Some(s),
        serde_json::Value::Array(arr) => arr
            .iter()
            .rev()
            .find_map(|x| x.as_str().filter(|s| !s.is_empty()).map(str::to_string)),
        _ => None,
    }
}

/// Run `npm view <spec> version --json` and return stdout. Bounded by a timeout;
/// PATH is augmented with the bundled node bin (mirrors `install_npm_tool`).
async fn run_npm_view_versions(
    npm_program: &Path,
    npm_lead: &[String],
    spec: &str,
) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new(npm_program);
    cmd.args(npm_lead)
        .arg("view")
        .arg(spec)
        .arg("version")
        .arg("--json");
    if let Ok(node) = crate::sidecar::config::resolve_node_binary() {
        if let Some(node_bin) = node.parent() {
            let sep = if cfg!(windows) { ';' } else { ':' };
            let base = std::env::var("PATH").unwrap_or_default();
            cmd.env("PATH", format!("{}{}{}", node_bin.display(), sep, base));
        }
    }
    let out = tokio::time::timeout(std::time::Duration::from_secs(60), cmd.output())
        .await
        .map_err(|_| format!("npm view {} timed out after 60s", spec))?
        .map_err(|e| format!("Failed to run npm view: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        let detail = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("unknown error");
        return Err(format!("npm view {} failed: {}", spec, detail));
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// Resolve the CONCRETE version to install per the catalog's `VersionPolicy`.
///
/// `exact` returns the pin verbatim with NO network call (the safe default).
/// `majorFloat` resolves the latest version sharing the pin's major; `latest`
/// resolves the newest published version. The returned version is concrete — the
/// caller OSV-vets THAT version and installs it exact (resolve-once→vet→install,
/// never re-resolving the range after the gate).
async fn resolve_npm_install_version(
    package: &str,
    pin_version: &str,
    policy: VersionPolicy,
    npm_program: &Path,
    npm_lead: &[String],
) -> Result<String, String> {
    match policy {
        VersionPolicy::Exact => Ok(normalize_version(pin_version).to_string()),
        VersionPolicy::MajorFloat => {
            let major = normalize_version(pin_version)
                .split('.')
                .next()
                .unwrap_or("")
                .to_string();
            if major.is_empty() || major.parse::<u64>().is_err() {
                return Err(format!(
                    "majorFloat: cannot derive a numeric major from pin '{}' for {}",
                    pin_version, package
                ));
            }
            let spec = format!("{}@{}", package, major);
            let out = run_npm_view_versions(npm_program, npm_lead, &spec).await?;
            parse_npm_view_versions_json(&out).ok_or_else(|| {
                format!("majorFloat: no published version found for {}", spec)
            })
        }
        VersionPolicy::Latest => {
            let out = run_npm_view_versions(npm_program, npm_lead, package).await?;
            parse_npm_view_versions_json(&out)
                .ok_or_else(|| format!("latest: no published version found for {}", package))
        }
    }
}

fn resolve_npm() -> Result<(PathBuf, Vec<String>), String> {
    // 1. Bundled node + bundled npm ({nodeDir}/lib/node_modules/npm/bin/npm-cli.js).
    if let Ok(node) = crate::sidecar::config::resolve_node_binary() {
        // node = {nodeDir}/bin/node → nodeDir is the parent of the bin dir.
        if let Some(node_dir) = node.parent().and_then(|bin| bin.parent()) {
            let npm_cli = node_dir
                .join("lib")
                .join("node_modules")
                .join("npm")
                .join("bin")
                .join("npm-cli.js");
            if npm_cli.exists() {
                return Ok((node, vec![npm_cli.to_string_lossy().to_string()]));
            }
        }
    }
    // 2. System npm on PATH.
    let which_cmd = if cfg!(windows) { "where" } else { "which" };
    if let Ok(out) = std::process::Command::new(which_cmd).arg("npm").output() {
        if out.status.success() {
            let p = String::from_utf8_lossy(&out.stdout)
                .lines()
                .next()
                .unwrap_or("")
                .trim()
                .to_string();
            if !p.is_empty() {
                return Ok((PathBuf::from(p), Vec::new()));
            }
        }
    }
    Err("npm is required to install this CLI but was not found. Install Node.js (which includes npm) from https://nodejs.org/en/download, then try again.".into())
}

/// Install a pinned npm package into the managed `cli-npm` prefix. The resulting
/// `node_modules/.bin/<binary>` is on the agent PATH, so the CLI runs by name.
async fn install_npm_tool(
    slug: &str,
    display_name: &str,
    binary_name: &str,
    app_data: &Path,
    app: &tauri::AppHandle,
    allow_scripts: bool,
    version_policy: VersionPolicy,
) -> Result<InstalledTool, String> {
    // 0. Resolve the pinned package + pin floor.
    let (package, pin_version) = npm_pinned(slug).ok_or_else(|| {
        format!(
            "No pinned npm package is defined for '{}'. Update Orion to get current tool pins.",
            slug
        )
    })?;

    // 1. Resolve npm (bundled node + npm, else system npm).
    let (npm_program, npm_lead) = resolve_npm()?;

    // 0a. Resolve the CONCRETE version per the catalog's version policy ONCE
    //     (resolve-once → vet-exact → install-exact closes the floating-policy
    //     TOCTOU). `exact` returns the pin verbatim with NO network; majorFloat /
    //     latest query `npm view` once and pin the result for the rest of this call.
    let version =
        resolve_npm_install_version(package, pin_version, version_policy, &npm_program, &npm_lead)
            .await?;

    // 0b. Supply-chain pre-flight (T1): block the install if OSV reports confirmed
    //     malware (MAL-*) for the EXACT resolved (npm, package, version). Fails
    //     CLOSED on a positive hit; fails OPEN (logged) on a transport error. This
    //     is the compensating control that makes relaxing exact pins (majorFloat)
    //     safe. OSV is necessary-but-insufficient (named-package only, MAL-*-only,
    //     best-effort) — the transitive tree is covered by `--ignore-scripts` and
    //     typosquats by human catalog curation.
    emit_progress(
        app,
        slug,
        "verifying",
        10,
        &format!("Checking {} against the malware database...", package),
    );
    crate::commands::osv::osv_preflight("npm", package, Some(&version)).await?;

    // 2. Isolated managed prefix with a minimal package.json so npm installs
    //    cleanly (no parent-dir lookups, no global side effects).
    let prefix = npm_tools_dir(app_data);
    std::fs::create_dir_all(&prefix).map_err(|e| e.to_string())?;
    let pkg_json = prefix.join("package.json");
    if !pkg_json.exists() {
        std::fs::write(&pkg_json, "{\n  \"private\": true\n}\n").map_err(|e| e.to_string())?;
    }

    emit_progress(
        app,
        slug,
        "installing",
        20,
        &format!("Installing {} v{} via npm...", display_name, version),
    );

    // 3. npm install <pkg>@<version> --prefix <prefix>. Provide a PATH including
    //    the bundled node bin so the `env node` shebang (and any opted-in
    //    postinstall) resolves to Orion's node. Lifecycle scripts are disabled
    //    via `--ignore-scripts` unless this catalog entry explicitly opted in
    //    (`allow_scripts`) — see `npm_install_args` (T-transitive).
    let spec = format!("{}@{}", package, version);
    let mut cmd = tokio::process::Command::new(&npm_program);
    cmd.args(&npm_lead)
        .args(npm_install_args(&spec, &prefix.to_string_lossy(), allow_scripts));
    if let Ok(node) = crate::sidecar::config::resolve_node_binary() {
        if let Some(node_bin) = node.parent() {
            let sep = if cfg!(windows) { ';' } else { ':' };
            let base = std::env::var("PATH").unwrap_or_default();
            cmd.env("PATH", format!("{}{}{}", node_bin.display(), sep, base));
        }
    }
    let output = tokio::time::timeout(std::time::Duration::from_secs(180), cmd.output())
        .await
        .map_err(|_| format!("npm install of {} timed out after 180s", spec))?
        .map_err(|e| format!("Failed to run npm: {}", e))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let detail = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("unknown error");
        return Err(format!("npm install of {} failed: {}", spec, detail));
    }

    // 4. The bin lands at <prefix>/node_modules/.bin/<binary> (a symlink on
    //    unix, a .cmd shim on Windows).
    let bin_dir = prefix.join("node_modules").join(".bin");
    let unix_bin = bin_dir.join(binary_name);
    let win_bin = bin_dir.join(format!("{}.cmd", binary_name));
    let resolved = if unix_bin.exists() {
        unix_bin
    } else if win_bin.exists() {
        win_bin
    } else {
        return Err(format!(
            "npm installed {} but its '{}' binary was not found in {}",
            package,
            binary_name,
            bin_dir.display()
        ));
    };

    emit_progress(app, slug, "complete", 100, &format!("{} v{} installed", slug, version));

    Ok(InstalledTool {
        slug: slug.to_string(),
        version,
        installed_at: chrono::Utc::now().to_rfc3339(),
        binary_path: resolved.to_string_lossy().to_string(),
        source: InstalledSource::Managed,
        // npm verifies tarball integrity against the registry; no separate sha here.
        sha256: None,
        // Ownership is merged by `record_installed_tool` at the call site.
        installed_by: Vec::new(),
        user_installed: false,
    })
}

// ─── Progress Helper ────────────────────────────────────────────────────────

fn emit_progress(app: &tauri::AppHandle, slug: &str, stage: &str, percent: u8, message: &str) {
    let _ = app.emit(
        "cli-tool-install-progress",
        ToolInstallProgress {
            slug: slug.to_string(),
            stage: stage.to_string(),
            percent,
            message: message.to_string(),
        },
    );
}

// ─── Tauri Commands ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn get_tool_catalog() -> Result<Vec<CliToolDefinition>, String> {
    let catalog = build_full_catalog();
    let os = get_current_os();

    // Filter by platform
    let filtered: Vec<CliToolDefinition> = catalog
        .into_iter()
        .filter(|tool| {
            matches!(tool.platform, ToolPlatform::CrossPlatform)
                || (os == "macos" && matches!(tool.platform, ToolPlatform::MacosOnly))
        })
        .collect();

    Ok(filtered)
}

#[tauri::command]
pub async fn discover_tools(app: tauri::AppHandle) -> Result<Vec<DiscoveredTool>, String> {
    let _ = &app; // Keep app handle in scope for future use
    let catalog = build_full_catalog();
    let os = get_current_os();
    let app_data = get_app_data();
    let tools_dir = get_tools_dir();
    let registry = load_registry(&app_data);

    // Custom tools registered with an explicit binary path (slug → path).
    let custom_store = load_custom_store(&app_data);
    let custom_paths: std::collections::HashMap<String, String> = custom_store
        .tools
        .iter()
        .filter_map(|c| c.binary_path.clone().map(|p| (c.slug.clone(), p)))
        .collect();

    let mut results = Vec::new();

    for tool in &catalog {
        // Skip macOS-only tools on other platforms
        if matches!(tool.platform, ToolPlatform::MacosOnly) && os != "macos" {
            continue;
        }

        let mut discovered = DiscoveredTool {
            slug: tool.slug.clone(),
            installed: false,
            version: None,
            source: None,
            binary_path: None,
            latest_version: None,
            update_available: false,
        };

        // 0. Custom tools with an explicit binary path — trust the user-provided
        //    location (no identity verify; the user pointed at it deliberately).
        if let Some(p) = custom_paths.get(&tool.slug) {
            let bin_path = expand_tilde(p);
            if bin_path.is_file() {
                discovered.installed = true;
                discovered.source = Some(InstalledSource::SystemPath);
                discovered.binary_path = Some(bin_path.to_string_lossy().to_string());
                discovered.version = get_tool_version(&bin_path, &tool.version_flag).await;
            }
        }

        // 1. Check managed install path
        let managed_path = tools_dir.join(&tool.binary_name);
        if !discovered.installed && managed_path.exists() {
            if verify_tool_identity(&managed_path, &tool.identity_keyword).await {
                discovered.installed = true;
                discovered.source = Some(InstalledSource::Managed);
                discovered.binary_path = Some(managed_path.to_string_lossy().to_string());
                discovered.version = get_tool_version(&managed_path, &tool.version_flag).await;
            }
        }

        // 2. If not found managed, check system PATH
        if !discovered.installed {
            let which_cmd = if cfg!(windows) { "where" } else { "which" };
            if let Ok(output) = tokio::process::Command::new(which_cmd)
                .arg(&tool.binary_name)
                .output()
                .await
            {
                if output.status.success() {
                    let path_str = String::from_utf8_lossy(&output.stdout)
                        .lines()
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if !path_str.is_empty() {
                        let bin_path = PathBuf::from(&path_str);
                        if verify_tool_identity(&bin_path, &tool.identity_keyword).await {
                            discovered.installed = true;
                            discovered.source = Some(InstalledSource::SystemPath);
                            discovered.binary_path = Some(path_str);
                            discovered.version =
                                get_tool_version(&bin_path, &tool.version_flag).await;
                        }
                    }
                }
            }
        }

        // 3. Cross-reference with registry for managed metadata
        if let Some(reg_tool) = registry.tools.iter().find(|t| t.slug == tool.slug) {
            if discovered.version.is_none() {
                discovered.version = Some(reg_tool.version.clone());
            }
        }

        // 4. Pin-based update detection — NO network. The pin IS the update
        //    channel: new pins arrive with app releases, so an installed
        //    managed tool whose version differs from the current pin has an
        //    update available (the update moves the install onto the new pin).
        //    Delegation CLIs and custom tools have no pins → never flagged.
        if discovered.installed
            && matches!(discovered.source, Some(InstalledSource::Managed))
        {
            if let Some(pin_version) = pinned_version_for(&tool.slug) {
                let latest = normalize_version(pin_version).to_string();
                if let Some(installed_version) = &discovered.version {
                    discovered.update_available =
                        normalize_version(installed_version) != latest;
                }
                discovered.latest_version = Some(latest);
            }
        }

        results.push(discovered);
    }

    Ok(results)
}

async fn verify_tool_identity(binary_path: &Path, identity_keyword: &str) -> bool {
    // Run --help and check if output contains the identity keyword
    if let Ok(output) = tokio::process::Command::new(binary_path)
        .arg("--help")
        .output()
        .await
    {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let combined = format!("{}{}", stdout, stderr);
        // Case-insensitive check
        combined
            .to_lowercase()
            .contains(&identity_keyword.to_lowercase())
    } else {
        false
    }
}

async fn get_tool_version(binary_path: &Path, version_flag: &str) -> Option<String> {
    if let Ok(output) = tokio::process::Command::new(binary_path)
        .arg(version_flag)
        .output()
        .await
    {
        let stdout = String::from_utf8_lossy(&output.stdout);
        let stderr = String::from_utf8_lossy(&output.stderr);
        // Try stdout first, then stderr (some tools print version to stderr)
        parse_version_output(&stdout).or_else(|| parse_version_output(&stderr))
    } else {
        None
    }
}

/// Persist a freshly-installed tool into the registry, MERGING ownership with any
/// prior install. A re-install (or a second owner) must NEVER drop an existing
/// owner or clear the `user_installed` flag — that is what keeps reference-counted
/// revocation correct (P2).
///
/// `owner = None`  → a direct user-click install: sets `user_installed = true`.
/// `owner = Some(p)` → a plugin `cliDependency` install: adds `p` to `installed_by`.
///
/// Also keeps the sidecar catalog snapshot in sync (every catalog mutation).
fn record_installed_tool(
    app_data: &Path,
    mut tool: InstalledTool,
    owner: Option<&str>,
) -> Result<InstalledTool, String> {
    let mut registry = load_registry(app_data);
    // Carry prior ownership forward before the row is replaced, then fold in this
    // install's owner (pure — see apply_ownership).
    let prev = registry.tools.iter().find(|t| t.slug == tool.slug);
    apply_ownership(&mut tool, prev, owner);
    registry.tools.retain(|t| t.slug != tool.slug);
    registry.tools.push(tool.clone());
    save_registry(app_data, &registry)?;
    write_catalog_snapshot();
    Ok(tool)
}

/// Pure ownership merge for a (re)install (P2). Carries forward any prior owners +
/// the `user_installed` flag from `prev`, then records this install's owner:
/// `None` → user-click (sets `user_installed = true`); `Some(p)` → plugin dependency
/// (adds `p` to `installed_by`, de-duplicated). Side-effect-free for unit testing.
fn apply_ownership(tool: &mut InstalledTool, prev: Option<&InstalledTool>, owner: Option<&str>) {
    if let Some(prev) = prev {
        tool.installed_by = prev.installed_by.clone();
        tool.user_installed = prev.user_installed;
    }
    match owner {
        None => tool.user_installed = true,
        Some(p) => {
            if !tool.installed_by.iter().any(|o| o == p) {
                tool.installed_by.push(p.to_string());
            }
        }
    }
}

#[tauri::command]
pub async fn install_tool(
    app: tauri::AppHandle,
    slug: String,
) -> Result<InstalledTool, String> {
    // User-click install (no plugin owner).
    install_tool_inner(app, slug, None).await
}

/// Core install routine. `owner` distinguishes a user-click install (`None`) from
/// a plugin `cliDependency` install (`Some(pluginName)`) for revocation ownership.
/// Plugin-dependency installs are routed here by `plugins.rs` and reuse every
/// supply-chain control (catalog-scope, OSV gate, `--ignore-scripts`, pin).
pub async fn install_tool_inner(
    app: tauri::AppHandle,
    slug: String,
    owner: Option<&str>,
) -> Result<InstalledTool, String> {
    let catalog = build_tool_catalog();
    let tool = catalog
        .iter()
        .find(|t| t.slug == slug)
        .ok_or_else(|| format!("Unknown tool: {}", slug))?;

    // Delegation CLIs (External) and custom tools (UserBinary) are NEVER
    // Orion-installed — reject before any registry/filesystem side effect so
    // they can never be persisted as Managed installs.
    ensure_installable(tool)?;

    let app_data = get_app_data();
    let tools_dir = get_tools_dir();
    std::fs::create_dir_all(&tools_dir).map_err(|e| e.to_string())?;

    // Handle Python package install separately (pinned wheel + sha256 verify)
    if matches!(tool.install_method, InstallMethod::PythonPackage { .. }) {
        let result = install_python_tool(
            &tool.slug,
            &tool.display_name,
            &tool.binary_name,
            &app_data,
            &app,
        )
        .await?;
        return record_installed_tool(&app_data, result, owner);
    }

    // Handle npm package install separately (pinned version, managed prefix).
    if let InstallMethod::NpmPackage {
        allow_scripts,
        version_policy,
        ..
    } = tool.install_method
    {
        let result = install_npm_tool(
            &tool.slug,
            &tool.display_name,
            &tool.binary_name,
            &app_data,
            &app,
            allow_scripts,
            version_policy,
        )
        .await?;
        return record_installed_tool(&app_data, result, owner);
    }

    // GitHub release binary install — PINNED tag + exact asset + sha256 verify.
    // We never fetch `releases/latest`: the pin is the only install source.
    let (pin_version, pinned_assets) = match pinned_install(&slug) {
        Some(PinnedInstall::GithubAssets { version, assets }) => (version, assets),
        _ => {
            return Err(format!(
                "No pinned release is defined for '{}'. Update Orion to get current tool pins.",
                slug
            ))
        }
    };
    let version = normalize_version(pin_version).to_string();

    let os = get_current_os();
    let arch = get_current_arch();
    // Resolve the pinned per-platform asset FIRST — clear error before any network.
    let pinned_asset = pick_pinned_asset(pinned_assets, os, arch)?;

    emit_progress(
        &app,
        &slug,
        "resolving",
        5,
        &format!("Resolving pinned release {}...", pin_version),
    );
    let release = fetch_release_by_tag(&tool.github_repo, pin_version).await?;

    // Select the pinned asset by EXACT name — never by heuristic.
    let asset = release
        .assets
        .iter()
        .find(|a| a.name == pinned_asset.asset_name)
        .ok_or_else(|| {
            format!(
                "Pinned asset '{}' was not found in release {} of {}. \
                 The upstream release may have been altered — installation aborted.",
                pinned_asset.asset_name, pin_version, tool.github_repo
            )
        })?
        .clone();

    emit_progress(
        &app,
        &slug,
        "downloading",
        15,
        &format!("Downloading {} v{}...", tool.display_name, version),
    );

    // Validate download URL against allowlist (Fix 0.7)
    validate_download_url(&asset.browser_download_url)?;

    // Download with size limit enforcement (Fix 0.6)
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {}", e))?;
    let (bytes, sha256) =
        download_with_limit(&client, &asset.browser_download_url, MAX_DOWNLOAD_BYTES).await?;

    emit_progress(&app, &slug, "verifying", 45, "Verifying checksum...");

    // SHA-256 verification against the pin — on mismatch the download is
    // discarded (bytes dropped, nothing written to disk) and we fail loud.
    // Never extract/chmod/install an unverified artifact.
    verify_pinned_sha256(&sha256, pinned_asset.sha256, &tool.display_name, &asset.name)?;

    // Log the verified SHA-256 for audit trail (Fix 0.8)
    eprintln!(
        "[cli_tools] Verified {} ({} bytes), SHA-256: {}",
        asset.name,
        bytes.len(),
        sha256
    );

    // Save the VERIFIED archive to a temp file
    let tmp_dir = tempfile::tempdir().map_err(|e| e.to_string())?;
    let archive_path = tmp_dir.path().join(&asset.name);
    std::fs::write(&archive_path, &bytes).map_err(|e| e.to_string())?;

    emit_progress(&app, &slug, "extracting", 60, "Extracting binary...");

    // Extract
    let binary_path = extract_binary(&archive_path, &tool.binary_name, &tools_dir)?;

    emit_progress(&app, &slug, "installing", 80, "Setting permissions...");

    // chmod +x (Unix)
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = std::fs::Permissions::from_mode(0o755);
        std::fs::set_permissions(&binary_path, perms).map_err(|e| e.to_string())?;
    }

    // Remove quarantine (macOS)
    #[cfg(target_os = "macos")]
    {
        let _ = tokio::process::Command::new("xattr")
            .args(["-d", "com.apple.quarantine"])
            .arg(&binary_path)
            .status()
            .await;
    }

    // Verify install by running --version
    emit_progress(&app, &slug, "installing", 90, "Verifying installation...");
    let installed_version = get_tool_version(&binary_path, &tool.version_flag)
        .await
        .unwrap_or_else(|| version.clone());

    let installed = InstalledTool {
        slug: slug.clone(),
        version: installed_version,
        installed_at: chrono::Utc::now().to_rfc3339(),
        binary_path: binary_path.to_string_lossy().to_string(),
        source: InstalledSource::Managed,
        sha256: Some(sha256),
        // Ownership merged below by record_installed_tool.
        installed_by: Vec::new(),
        user_installed: false,
    };

    // Persist with ownership merge + snapshot refresh (see record_installed_tool).
    let installed = record_installed_tool(&app_data, installed, owner)?;

    emit_progress(
        &app,
        &slug,
        "complete",
        100,
        &format!("{} v{} installed successfully", tool.display_name, installed.version),
    );

    Ok(installed)
}

#[tauri::command]
pub async fn uninstall_tool(slug: String) -> Result<(), String> {
    // Delegation CLIs are installed and managed outside Orion — there is
    // nothing for Orion to uninstall.
    if let Some(def) = build_tool_catalog().iter().find(|t| t.slug == slug) {
        if let InstallMethod::External { docs_url } = &def.install_method {
            return Err(format!(
                "{} is installed and managed outside Orion — see {}",
                def.display_name, docs_url
            ));
        }
    }

    let app_data = get_app_data();
    let tools_dir = get_tools_dir();
    let mut registry = load_registry(&app_data);

    let reg_tool = match registry.tools.iter().find(|t| t.slug == slug) {
        Some(t) => t,
        None => {
            // Not in Orion's registry → Orion never installed it. If it's a
            // known catalog tool, it was discovered on the user's PATH, so the
            // user's package manager owns it (the UI also hides Uninstall for
            // this case — this is a backstop with a friendly message).
            let name = build_tool_catalog()
                .iter()
                .find(|t| t.slug == slug)
                .map(|d| d.display_name.clone())
                .unwrap_or_else(|| slug.clone());
            return Err(format!(
                "{} isn't managed by Orion — it was found on your PATH. Remove it with whatever you installed it with (e.g. brew uninstall {}).",
                name, slug
            ));
        }
    };

    match reg_tool.source {
        InstalledSource::SystemPath => {
            return Err("Cannot uninstall system-installed tool. Remove it via your package manager (e.g., brew uninstall).".into());
        }
        InstalledSource::Managed => {
            // npm tools live in `cli-npm` (outside tools_dir) — `npm uninstall`
            // the package (best-effort; the registry removal below is the source
            // of truth), then skip the tools_dir binary delete.
            let is_npm = build_tool_catalog().iter().any(|t| {
                t.slug == slug && matches!(t.install_method, InstallMethod::NpmPackage { .. })
            });
            if is_npm {
                if let Some((package, _)) = npm_pinned(&slug) {
                    let prefix = npm_tools_dir(&app_data);
                    if prefix.exists() {
                        if let Ok((npm_program, npm_lead)) = resolve_npm() {
                            let mut c = tokio::process::Command::new(&npm_program);
                            c.args(&npm_lead)
                                .arg("uninstall")
                                .arg(package)
                                .arg("--prefix")
                                .arg(&prefix)
                                .arg("--no-fund")
                                .arg("--no-audit")
                                .arg("--no-save")
                                // Never run the removed package's pre/post-uninstall
                                // lifecycle scripts (defense-in-depth, T-transitive).
                                .arg("--ignore-scripts")
                                .arg("--loglevel")
                                .arg("error");
                            let _ = c.output().await;
                        }
                    }
                }
            } else {
            // Delete binary — prefer stored path, fall back to catalog-derived path
            let stored_path = PathBuf::from(&reg_tool.binary_path);
            let catalog = build_tool_catalog();
            let tool_def = catalog.iter().find(|t| t.slug == slug);
            let catalog_path = tool_def.map(|d| tools_dir.join(&d.binary_name));

            let binary_path = if stored_path.exists() {
                stored_path
            } else {
                catalog_path.unwrap_or(stored_path)
            };

            // Path containment: refuse to delete anything outside tools_dir (Fix 0.3)
            let canonical_tools = tools_dir
                .canonicalize()
                .unwrap_or_else(|_| tools_dir.clone());

            if binary_path.exists() {
                let canonical_binary = binary_path
                    .canonicalize()
                    .unwrap_or_else(|_| binary_path.clone());
                if !canonical_binary.starts_with(&canonical_tools) {
                    return Err(format!(
                        "Refusing to delete '{}': path is outside tools directory '{}'",
                        binary_path.display(),
                        tools_dir.display()
                    ));
                }
                std::fs::remove_file(&binary_path).map_err(|e| e.to_string())?;
            }

            // For Python tools, also remove the venv
            if let Some(def) = tool_def {
                if matches!(def.install_method, InstallMethod::PythonPackage { .. }) {
                    let venv_dir = tools_dir.join(format!("{}-venv", slug));
                    if venv_dir.exists() {
                        let canonical_venv = venv_dir
                            .canonicalize()
                            .unwrap_or_else(|_| venv_dir.clone());
                        if !canonical_venv.starts_with(&canonical_tools) {
                            return Err(format!(
                                "Refusing to delete '{}': path is outside tools directory '{}'",
                                venv_dir.display(),
                                tools_dir.display()
                            ));
                        }
                        std::fs::remove_dir_all(&venv_dir).map_err(|e| e.to_string())?;
                    }
                }
            }
            }
        }
    }

    // Remove from registry
    registry.tools.retain(|t| t.slug != slug);
    save_registry(&app_data, &registry)?;

    // Keep the sidecar's catalog snapshot in sync (see install_tool).
    write_catalog_snapshot();

    Ok(())
}

// ─── Plugin CLI-dependency revocation (P2) ───────────────────────────────────

/// Pure ownership decrement: remove `plugin_name` from every tool's `installed_by`
/// in `registry`, and return the slugs that are now ORPHANED (no owners remain
/// and the tool was never user-installed) and therefore should be physically
/// uninstalled. KEPT tools (still owned by another plugin, or user-installed)
/// have their `installed_by` decremented in place but are not returned.
///
/// Pure + side-effect-free for unit testing; the caller persists + does the fs
/// removal. The CLI registry's `installed_by` is the authoritative revocation
/// record — robust even if the plugin manifest's `cliDependencies` drifted.
pub fn revoke_owner_in_registry(registry: &mut ToolRegistry, plugin_name: &str) -> Vec<String> {
    let mut to_remove = Vec::new();
    for tool in registry.tools.iter_mut() {
        if tool.installed_by.iter().any(|o| o == plugin_name) {
            tool.installed_by.retain(|o| o != plugin_name);
            if tool.installed_by.is_empty() && !tool.user_installed {
                to_remove.push(tool.slug.clone());
            }
        }
    }
    to_remove
}

/// Revoke every CLI tool owned by `plugin_name` (called from `plugins.rs` on
/// plugin uninstall, P2). Decremented ownership for KEPT tools is persisted; any
/// orphaned tool is physically uninstalled (binary/venv/npm prefix + registry row).
/// Best-effort: a per-tool failure is logged and skipped, never aborting the
/// plugin uninstall. Returns the slugs that were physically removed.
pub async fn revoke_plugin_clis(plugin_name: &str) -> Vec<String> {
    let app_data = get_app_data();
    let mut registry = load_registry(&app_data);
    let to_remove = revoke_owner_in_registry(&mut registry, plugin_name);
    // Persist the decremented ownership for KEPT tools first (so a crash before
    // the fs removals leaves a consistent, smaller owner set rather than a stale one).
    if let Err(e) = save_registry(&app_data, &registry) {
        eprintln!("[cli_tools] revoke: save_registry failed for plugin '{}': {}", plugin_name, e);
    }
    let mut removed = Vec::new();
    for slug in to_remove {
        match uninstall_tool(slug.clone()).await {
            Ok(()) => removed.push(slug),
            Err(e) => eprintln!(
                "[cli_tools] revoke: uninstall '{}' for plugin '{}' failed (non-fatal): {}",
                slug, plugin_name, e
            ),
        }
    }
    if !removed.is_empty() {
        write_catalog_snapshot();
    }
    removed
}

/// SUPERSEDED by pin-based update detection (2026-06-12): `discover_tools`
/// now derives `latest_version` / `update_available` from the catalog pins
/// (`pinned_install`) with no network — new pins ship with app releases, and
/// "Update" reinstalls onto the current pin. This network path against
/// `releases/latest` is intentionally NOT wired into the update UI; it is
/// retained for compatibility only.
#[tauri::command]
pub async fn check_tool_updates() -> Result<Vec<ToolUpdateInfo>, String> {
    let app_data = get_app_data();
    let registry = load_registry(&app_data);

    // Rate limit: only check if last check was > 24h ago
    if let Some(ref last_check) = registry.last_update_check {
        if let Ok(last) = chrono::DateTime::parse_from_rfc3339(last_check) {
            let now = chrono::Utc::now();
            if now.signed_duration_since(last) < chrono::Duration::hours(24) {
                // Return empty — client should use cached discovered data
                return Ok(vec![]);
            }
        }
    }

    let mut updates = Vec::new();
    let catalog = build_tool_catalog();

    for installed in &registry.tools {
        let tool_def = catalog.iter().find(|t| t.slug == installed.slug);
        if let Some(def) = tool_def {
            if let Ok(release) = fetch_latest_release(&def.github_repo).await {
                let latest = release
                    .tag_name
                    .strip_prefix('v')
                    .unwrap_or(&release.tag_name)
                    .to_string();
                let update_available = latest != installed.version;
                updates.push(ToolUpdateInfo {
                    slug: installed.slug.clone(),
                    installed_version: installed.version.clone(),
                    latest_version: latest,
                    update_available,
                });
            }
        }
    }

    // Update last check time
    let mut updated_registry = registry;
    updated_registry.last_update_check = Some(chrono::Utc::now().to_rfc3339());
    save_registry(&app_data, &updated_registry)?;

    Ok(updates)
}

#[tauri::command]
pub async fn hide_tool(slug: String) -> Result<(), String> {
    let app_data = get_app_data();
    let mut registry = load_registry(&app_data);
    if !registry.hidden_tools.contains(&slug) {
        registry.hidden_tools.push(slug);
    }
    save_registry(&app_data, &registry)
}

#[tauri::command]
pub async fn unhide_tool(slug: String) -> Result<(), String> {
    let app_data = get_app_data();
    let mut registry = load_registry(&app_data);
    registry.hidden_tools.retain(|s| s != &slug);
    save_registry(&app_data, &registry)
}

#[tauri::command]
pub async fn get_hidden_tools() -> Result<Vec<String>, String> {
    let app_data = get_app_data();
    let registry = load_registry(&app_data);
    Ok(registry.hidden_tools)
}

#[tauri::command]
pub async fn disable_tool(slug: String) -> Result<(), String> {
    let app_data = get_app_data();
    let mut registry = load_registry(&app_data);
    if !registry.disabled_tools.contains(&slug) {
        registry.disabled_tools.push(slug);
    }
    save_registry(&app_data, &registry)
}

#[tauri::command]
pub async fn enable_tool(slug: String) -> Result<(), String> {
    let app_data = get_app_data();
    let mut registry = load_registry(&app_data);
    registry.disabled_tools.retain(|s| s != &slug);
    save_registry(&app_data, &registry)
}

#[tauri::command]
pub async fn get_disabled_tools() -> Result<Vec<String>, String> {
    let app_data = get_app_data();
    let registry = load_registry(&app_data);
    Ok(registry.disabled_tools)
}

// ─── Custom CLI Tool Commands (Phase B) ─────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddCustomCliToolArgs {
    pub display_name: String,
    pub binary_name: String,
    #[serde(default)]
    pub binary_path: Option<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
}

/// Register a user-provided CLI binary as a custom tool. The binary must
/// already exist — either at the explicit path, or resolvable on PATH.
#[tauri::command]
pub async fn add_custom_cli_tool(
    args: AddCustomCliToolArgs,
) -> Result<CliToolDefinition, String> {
    let display_name = args.display_name.trim().to_string();
    let binary_name = args.binary_name.trim().to_string();
    if display_name.is_empty() {
        return Err("Display name is required".into());
    }
    if binary_name.is_empty() {
        return Err("Binary name is required".into());
    }
    if binary_name.contains('/')
        || binary_name.contains('\\')
        || binary_name.contains(char::is_whitespace)
    {
        return Err(
            "Binary name must be a bare command name (no spaces or path separators). Use the path field for an explicit location.".into(),
        );
    }

    let slug = slugify(&binary_name);
    if slug.is_empty() {
        return Err("Binary name must contain letters or digits".into());
    }

    // Built-in slugs always win — refuse the collision outright.
    if build_tool_catalog().iter().any(|t| t.slug == slug) {
        return Err(format!("'{}' is already a built-in tool", slug));
    }

    let app_data = get_app_data();
    let mut store = load_custom_store(&app_data);
    if store.tools.iter().any(|t| t.slug == slug) {
        return Err(format!(
            "A custom tool '{}' is already registered — remove it first to re-add",
            slug
        ));
    }

    // Verify the binary actually exists before registering.
    let binary_path = match args
        .binary_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => {
            let expanded = expand_tilde(p);
            if !expanded.is_file() {
                return Err(format!(
                    "No file at '{}' — check the path",
                    expanded.display()
                ));
            }
            Some(expanded.to_string_lossy().to_string())
        }
        None => {
            let which_cmd = if cfg!(windows) { "where" } else { "which" };
            let found = tokio::process::Command::new(which_cmd)
                .arg(&binary_name)
                .output()
                .await
                .ok()
                .filter(|o| o.status.success())
                .is_some();
            if !found {
                return Err(format!(
                    "'{}' was not found on PATH — provide an explicit path, or install it first",
                    binary_name
                ));
            }
            None
        }
    };

    let custom = CustomCliTool {
        slug,
        display_name,
        binary_name,
        binary_path,
        description: args.description.trim().to_string(),
        capabilities: args
            .capabilities
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| ToolCapability {
                label: s.to_string(),
            })
            .collect(),
        version_flag: default_version_flag(),
        added_at: chrono::Utc::now().to_rfc3339(),
    };

    let def = custom_to_definition(&custom);
    store.tools.push(custom);
    save_custom_store(&app_data, &store)?;
    write_catalog_snapshot();
    Ok(def)
}

/// Remove a user-registered custom tool. Never touches the binary on disk —
/// only the registration. Built-in slugs are rejected (they're not in the store).
#[tauri::command]
pub async fn remove_custom_cli_tool(slug: String) -> Result<(), String> {
    let app_data = get_app_data();
    let mut store = load_custom_store(&app_data);
    let before = store.tools.len();
    store.tools.retain(|t| t.slug != slug);
    if store.tools.len() == before {
        return Err(format!("'{}' is not a custom tool", slug));
    }
    save_custom_store(&app_data, &store)?;

    // Clean up registry flags so a future re-add starts fresh.
    let mut registry = load_registry(&app_data);
    let had_flags = registry.disabled_tools.contains(&slug)
        || registry.hidden_tools.contains(&slug);
    if had_flags {
        registry.disabled_tools.retain(|s| s != &slug);
        registry.hidden_tools.retain(|s| s != &slug);
        save_registry(&app_data, &registry)?;
    }
    write_catalog_snapshot();
    Ok(())
}

/// Lightweight PATH existence check for a bare binary name (e.g. "npx", "uvx").
/// Used by the Add MCP server dialog's stdio pre-check so the user learns up
/// front that a local server's launch command is missing (Orion can't spawn a
/// command that isn't on PATH). Mirrors the PATH lookup in `add_custom_cli_tool`
/// (`which`/`where` + exit status). Bare command name only — a path or
/// whitespace is rejected (callers pass a command, not a path).
#[tauri::command]
pub async fn check_binary_on_path(binary: String) -> Result<bool, String> {
    let name = binary.trim();
    if name.is_empty() {
        return Err("Binary name is required".into());
    }
    if name.contains('/') || name.contains('\\') || name.contains(char::is_whitespace) {
        return Err("Provide a bare command name (no spaces or path separators)".into());
    }
    let which_cmd = if cfg!(windows) { "where" } else { "which" };
    let found = tokio::process::Command::new(which_cmd)
        .arg(name)
        .output()
        .await
        .ok()
        .filter(|o| o.status.success())
        .is_some();
    Ok(found)
}

// ─── Tests ──────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_basic_and_edge_cases() {
        assert_eq!(slugify("ffmpeg"), "ffmpeg");
        assert_eq!(slugify("My_Tool"), "my-tool");
        assert_eq!(slugify("  weird  name  "), "weird-name");
        assert_eq!(slugify("UPPER.case.v2"), "upper-case-v2");
        // Leading/trailing separators are trimmed, runs collapse to one dash.
        assert_eq!(slugify("--a---b--"), "a-b");
        // Nothing alphanumeric → empty (caller rejects).
        assert_eq!(slugify("___"), "");
        assert_eq!(slugify(""), "");
    }

    #[test]
    fn expand_tilde_only_expands_leading_tilde_slash() {
        let home = dirs::home_dir().expect("home dir");
        assert_eq!(expand_tilde("~/bin/x"), home.join("bin/x"));
        // Bare paths and mid-string tildes pass through untouched.
        assert_eq!(expand_tilde("/usr/bin/x"), PathBuf::from("/usr/bin/x"));
        assert_eq!(expand_tilde("a/~b"), PathBuf::from("a/~b"));
    }

    #[test]
    fn custom_to_definition_sets_user_binary_invariants() {
        let custom = CustomCliTool {
            slug: "jq".into(),
            display_name: "jq".into(),
            binary_name: "jq".into(),
            binary_path: None,
            description: String::new(),
            capabilities: vec![],
            version_flag: default_version_flag(),
            added_at: String::new(),
        };
        let def = custom_to_definition(&custom);
        assert!(def.custom);
        assert!(matches!(def.install_method, InstallMethod::UserBinary));
        assert!(matches!(def.platform, ToolPlatform::CrossPlatform));
        // Empty description gets a usable fallback mentioning the binary.
        assert!(def.description.contains("jq"));
        // Empty identity keyword = availability check degrades to "executes".
        assert_eq!(def.identity_keyword, "");
    }

    #[test]
    fn builtin_catalog_entries_are_never_custom() {
        for t in build_tool_catalog() {
            assert!(!t.custom, "built-in '{}' must have custom=false", t.slug);
            assert!(
                !matches!(t.install_method, InstallMethod::UserBinary),
                "built-in '{}' must not be UserBinary",
                t.slug
            );
        }
    }

    // ── Pinned installs ─────────────────────────────────────────────────────

    #[test]
    fn every_managed_builtin_has_a_pin_and_delegation_tools_have_none() {
        for t in build_tool_catalog() {
            match t.install_method {
                InstallMethod::GithubRelease => {
                    assert!(
                        matches!(pinned_install(&t.slug), Some(PinnedInstall::GithubAssets { .. })),
                        "managed built-in '{}' must have pinned GitHub assets",
                        t.slug
                    );
                }
                InstallMethod::PythonPackage { .. } => {
                    assert!(
                        matches!(pinned_install(&t.slug), Some(PinnedInstall::PythonWheel { .. })),
                        "python built-in '{}' must have a pinned wheel",
                        t.slug
                    );
                }
                InstallMethod::External { .. } => {
                    assert!(
                        pinned_install(&t.slug).is_none(),
                        "delegation CLI '{}' must NOT have a pin (no Orion-managed updates)",
                        t.slug
                    );
                }
                InstallMethod::NpmPackage { .. } => {
                    assert!(
                        npm_pinned(&t.slug).is_some(),
                        "npm built-in '{}' must have a pinned npm package + version",
                        t.slug
                    );
                }
                InstallMethod::UserBinary => unreachable!("covered above"),
            }
        }
    }

    #[test]
    fn pinned_sha256_values_are_lowercase_hex() {
        fn assert_hex(slug: &str, sha: &str) {
            assert_eq!(sha.len(), 64, "{}: sha256 must be 64 hex chars", slug);
            assert!(
                sha.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
                "{}: sha256 must be lowercase hex with no prefix",
                slug
            );
        }
        for t in build_tool_catalog() {
            match pinned_install(&t.slug) {
                Some(PinnedInstall::GithubAssets { assets, .. }) => {
                    for a in assets {
                        assert_hex(&t.slug, a.sha256);
                    }
                }
                Some(PinnedInstall::PythonWheel { sha256, .. }) => assert_hex(&t.slug, sha256),
                None => {}
            }
        }
    }

    #[test]
    fn pick_pinned_asset_selects_per_platform() {
        let assets = match pinned_install("summarize") {
            Some(PinnedInstall::GithubAssets { assets, .. }) => assets,
            _ => panic!("summarize must have pinned assets"),
        };
        // Exact-arch pins resolve per architecture.
        let arm = pick_pinned_asset(assets, "macos", "aarch64").expect("arm64 pin");
        assert_eq!(arm.asset_name, "summarize-macos-arm64-v0.17.3.tar.gz");
        let x64 = pick_pinned_asset(assets, "macos", "x86_64").expect("x64 pin");
        assert_eq!(x64.asset_name, "summarize-macos-x64-v0.17.3.tar.gz");
        // No pin for this platform → clear error, never heuristic fallback.
        let err = pick_pinned_asset(assets, "windows", "x86_64").unwrap_err();
        assert!(err.contains("No pinned release asset"), "got: {}", err);

        // Universal (arch=None) pins match any arch on the pinned OS.
        let universal = match pinned_install("remindctl") {
            Some(PinnedInstall::GithubAssets { assets, .. }) => assets,
            _ => panic!("remindctl must have pinned assets"),
        };
        let a = pick_pinned_asset(universal, "macos", "aarch64").expect("universal pin");
        assert_eq!(a.asset_name, "remindctl-macos.zip");
        let b = pick_pinned_asset(universal, "macos", "x86_64").expect("universal pin");
        assert_eq!(b.asset_name, "remindctl-macos.zip");
    }

    #[test]
    fn verify_pinned_sha256_rejects_mismatch_and_accepts_case_insensitive_match() {
        let expected = "1031bcee9df9842392b0de9986aadc4d0c8bf02646c428195d2110aa9434de19";
        // Exact match passes.
        assert!(verify_pinned_sha256(expected, expected, "Tool", "a.zip").is_ok());
        // Hex case differences are not a mismatch.
        assert!(
            verify_pinned_sha256(&expected.to_uppercase(), expected, "Tool", "a.zip").is_ok()
        );
        // Mismatch fails loud with a user-facing message naming the tool.
        let err = verify_pinned_sha256(
            "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
            expected,
            "Apple Reminders",
            "remindctl-macos.zip",
        )
        .unwrap_err();
        assert!(err.contains("Apple Reminders"), "names the tool: {}", err);
        assert!(err.contains("did not match"), "explains mismatch: {}", err);
        assert!(err.contains("tampering"), "mentions tampering: {}", err);
        assert!(err.contains("discarded"), "states download discarded: {}", err);
    }

    #[test]
    fn normalize_version_strips_single_leading_v() {
        assert_eq!(normalize_version("v0.3.1"), "0.3.1");
        assert_eq!(normalize_version("0.3.1"), "0.3.1");
        assert_eq!(normalize_version("v"), "");
    }

    // ── Delegation CLIs (External install method) ───────────────────────────

    #[test]
    fn external_tools_are_rejected_by_ensure_installable() {
        let catalog = build_tool_catalog();
        for slug in ["gemini", "codex", "claude", "qwen", "opencode"] {
            let tool = catalog
                .iter()
                .find(|t| t.slug == slug)
                .unwrap_or_else(|| panic!("delegation CLI '{}' must be in the catalog", slug));
            let err = ensure_installable(tool).unwrap_err();
            assert!(
                err.contains("managed outside Orion"),
                "{}: clear external-install rejection, got: {}",
                slug,
                err
            );
            // The error points at the docs.
            if let InstallMethod::External { docs_url } = &tool.install_method {
                assert!(err.contains(docs_url.as_str()), "{}: error links docs", slug);
            } else {
                panic!("'{}' must use InstallMethod::External", slug);
            }
        }
        // Managed tools remain installable.
        let remindctl = catalog.iter().find(|t| t.slug == "remindctl").unwrap();
        assert!(ensure_installable(remindctl).is_ok());
    }

    #[test]
    fn npm_tools_are_installable_and_pinned() {
        let catalog = build_tool_catalog();
        for (slug, pkg, bin) in [
            ("shopify", "@shopify/cli", "shopify"),
            ("ucp", "@shopify/ucp-cli", "ucp"),
        ] {
            let tool = catalog
                .iter()
                .find(|t| t.slug == slug)
                .unwrap_or_else(|| panic!("npm CLI '{}' must be in the catalog", slug));
            // npm CLIs are Orion-installable — NOT rejected like External/UserBinary.
            assert!(ensure_installable(tool).is_ok(), "{} must be installable", slug);
            match &tool.install_method {
                InstallMethod::NpmPackage { package_name, .. } => {
                    assert_eq!(package_name.as_deref(), Some(pkg));
                }
                other => panic!("{} must use NpmPackage, got {:?}", slug, other),
            }
            assert_eq!(tool.binary_name, bin);
            // A pinned version exists (installs never use @latest).
            let (pinned_pkg, version) = npm_pinned(slug).expect("npm pin must exist");
            assert_eq!(pinned_pkg, pkg);
            assert!(!version.is_empty());
            assert_eq!(pinned_version_for(slug), Some(version));
        }
    }

    #[test]
    fn npm_package_install_method_serializes_with_camelcase() {
        let m = InstallMethod::NpmPackage {
            package_name: Some("@shopify/cli".into()),
            allow_scripts: false,
            version_policy: VersionPolicy::Exact,
        };
        let v = serde_json::to_value(&m).expect("serialize");
        assert_eq!(
            v["npmPackage"]["packageName"],
            serde_json::json!("@shopify/cli")
        );
    }

    // ─── T-transitive: --ignore-scripts is the lifecycle-script RCE guard ──────

    #[test]
    fn npm_install_args_default_disables_lifecycle_scripts() {
        // Default catalog entries (allow_scripts=false) MUST pass --ignore-scripts
        // so neither the package nor its transitive tree can run install scripts.
        let args = npm_install_args("@notionhq/cli@2.0.0", "/prefix", false);
        assert!(
            args.iter().any(|a| a == "--ignore-scripts"),
            "default npm install must include --ignore-scripts (T-transitive); got {:?}",
            args
        );
        // Sanity: the spec + prefix are still present.
        assert!(args.iter().any(|a| a == "@notionhq/cli@2.0.0"));
        assert!(args.iter().any(|a| a == "/prefix"));
    }

    #[test]
    fn npm_install_args_allow_scripts_opt_in_runs_scripts() {
        // Only an explicit, human-reviewed opt-in re-enables lifecycle scripts.
        let args = npm_install_args("@shopify/cli@3.0.0", "/prefix", true);
        assert!(
            !args.iter().any(|a| a == "--ignore-scripts"),
            "allow_scripts=true must NOT pass --ignore-scripts; got {:?}",
            args
        );
    }

    #[test]
    fn npm_package_allow_scripts_defaults_false_when_absent_in_json() {
        // A catalog entry that omits allowScripts deserializes to the safe default.
        let m: InstallMethod =
            serde_json::from_value(serde_json::json!({ "npmPackage": { "packageName": "x" } }))
                .expect("deserialize");
        match m {
            InstallMethod::NpmPackage { allow_scripts, .. } => assert!(!allow_scripts),
            other => panic!("expected NpmPackage, got {:?}", other),
        }
    }

    // ─── majorFloat version-policy mechanism (resolve-once→vet→install-exact) ──

    #[test]
    fn version_policy_defaults_exact_when_absent_in_json() {
        let m: InstallMethod =
            serde_json::from_value(serde_json::json!({ "npmPackage": { "packageName": "x" } }))
                .expect("deserialize");
        match m {
            InstallMethod::NpmPackage { version_policy, .. } => {
                assert_eq!(version_policy, VersionPolicy::Exact)
            }
            other => panic!("expected NpmPackage, got {:?}", other),
        }
    }

    #[test]
    fn version_policy_exact_is_skipped_in_serialization() {
        // The default (exact) must NOT be written, keeping the vendored catalog clean.
        let m = InstallMethod::NpmPackage {
            package_name: Some("x".into()),
            allow_scripts: false,
            version_policy: VersionPolicy::Exact,
        };
        let v = serde_json::to_value(&m).expect("serialize");
        assert!(v["npmPackage"].get("versionPolicy").is_none());

        let floated = InstallMethod::NpmPackage {
            package_name: Some("x".into()),
            allow_scripts: false,
            version_policy: VersionPolicy::MajorFloat,
        };
        let vf = serde_json::to_value(&floated).expect("serialize");
        assert_eq!(vf["npmPackage"]["versionPolicy"], serde_json::json!("majorFloat"));
    }

    #[test]
    fn parse_npm_view_versions_picks_highest_from_array() {
        // npm prints matching versions ascending → the last is the highest.
        let out = r#"["2.1.0","2.2.0","2.3.1"]"#;
        assert_eq!(parse_npm_view_versions_json(out).as_deref(), Some("2.3.1"));
    }

    #[test]
    fn parse_npm_view_versions_single_string_and_empty() {
        assert_eq!(parse_npm_view_versions_json("\"2.3.1\"").as_deref(), Some("2.3.1"));
        assert_eq!(parse_npm_view_versions_json("[]"), None);
        assert_eq!(parse_npm_view_versions_json(""), None);
        assert_eq!(parse_npm_view_versions_json("not json"), None);
    }

    #[tokio::test]
    async fn resolve_exact_version_is_offline_and_normalizes() {
        // `exact` must NOT touch npm — pass a bogus npm program to prove it short-circuits.
        let v = resolve_npm_install_version(
            "@scope/pkg",
            "v2.3.1",
            VersionPolicy::Exact,
            std::path::Path::new("/nonexistent/npm"),
            &[],
        )
        .await
        .expect("exact resolution must succeed offline");
        assert_eq!(v, "2.3.1"); // leading `v` stripped by normalize_version
    }

    #[test]
    fn external_install_method_serializes_with_camelcase_docs_url() {
        let m = InstallMethod::External {
            docs_url: "https://example.com/docs".into(),
        };
        let v = serde_json::to_value(&m).expect("serialize");
        assert_eq!(
            v["external"]["docsUrl"],
            serde_json::json!("https://example.com/docs")
        );
        // Delegation category serializes camelCase like its siblings.
        let c = serde_json::to_value(ToolCategory::Delegation).expect("serialize");
        assert_eq!(c, serde_json::json!("delegation"));
    }

    // ── Snapshot contract (sidecar depends on toolKind/docsUrl) ─────────────

    #[test]
    fn snapshot_entries_carry_tool_kind_and_docs_url() {
        let catalog = build_tool_catalog();
        let custom_paths = std::collections::HashMap::new();
        let snapshot = build_catalog_snapshot_json(&catalog, &custom_paths);
        let tools = snapshot["tools"].as_array().expect("tools array");
        assert_eq!(tools.len(), catalog.len());

        for entry in tools {
            let slug = entry["slug"].as_str().expect("slug");
            let def = catalog.iter().find(|t| t.slug == slug).expect("def");
            match &def.install_method {
                InstallMethod::External { docs_url } => {
                    assert_eq!(entry["toolKind"], serde_json::json!("delegation"));
                    assert_eq!(entry["docsUrl"], serde_json::json!(docs_url));
                }
                _ => {
                    assert_eq!(entry["toolKind"], serde_json::json!("native"));
                    assert!(entry["docsUrl"].is_null(), "{}: docsUrl must be null", slug);
                }
            }
        }

        // Custom (UserBinary) tools are "native" too.
        let custom = custom_to_definition(&CustomCliTool {
            slug: "jq".into(),
            display_name: "jq".into(),
            binary_name: "jq".into(),
            binary_path: None,
            description: String::new(),
            capabilities: vec![],
            version_flag: default_version_flag(),
            added_at: String::new(),
        });
        let snap = build_catalog_snapshot_json(
            std::slice::from_ref(&custom),
            &std::collections::HashMap::new(),
        );
        assert_eq!(snap["tools"][0]["toolKind"], serde_json::json!("native"));
        assert!(snap["tools"][0]["docsUrl"].is_null());
    }

    // ── Vendored catalog (cli-registry.json) ────────────────────────────────

    #[test]
    fn cli_registry_json_parses_into_typed_catalog() {
        // build_tool_catalog() parses the vendored JSON; this asserts the file
        // stays in sync with the typed schema. A malformed edit fails CI here
        // instead of panicking the `.expect()` inside a live Tauri command.
        let catalog = build_tool_catalog();
        let slugs: Vec<&str> = catalog.iter().map(|t| t.slug.as_str()).collect();
        assert_eq!(
            slugs,
            [
                "remindctl", "memo", "imsg", "peekaboo", "summarize", "gemini",
                "codex", "claude", "qwen", "opencode", "shopify", "ucp",
            ],
            "vendored cli-registry.json drifted from the expected built-in set"
        );
    }

    #[test]
    fn cli_registry_json_is_canonical() {
        // The vendored JSON must be in canonical serde-pretty form so hand-edits
        // can't drift the on-disk shape (field order / indentation) from what
        // serde emits. If this fails after an intentional edit, re-canonicalize
        // with the `#[ignore]`d `emit_cli_registry_json` generator below.
        let reserialized =
            serde_json::to_string_pretty(&build_tool_catalog()).expect("serialize");
        let on_disk = include_str!("../../../src/lib/generated/cli-registry.json");
        assert_eq!(
            reserialized.trim_end(),
            on_disk.trim_end(),
            "src/lib/generated/cli-registry.json is not canonical — run \
             `cargo test --lib commands::cli_tools::tests::emit_cli_registry_json -- --ignored`"
        );
    }

    #[test]
    #[ignore = "generator: re-canonicalizes src/lib/generated/cli-registry.json after a hand-edit"]
    fn emit_cli_registry_json() {
        // Reads the vendored JSON (via build_tool_catalog), re-serializes it in
        // canonical serde-pretty form, and writes it back. Use after hand-editing
        // the JSON to normalize formatting so `cli_registry_json_is_canonical` passes.
        let json = serde_json::to_string_pretty(&build_tool_catalog()).expect("serialize");
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../src/lib/generated/cli-registry.json");
        std::fs::write(&path, format!("{json}\n")).expect("write cli-registry.json");
        eprintln!("wrote {}", path.display());
    }

    // ── P2: plugin cliDependency ownership + revocation ──────────────────────

    fn tool(slug: &str, installed_by: &[&str], user_installed: bool) -> InstalledTool {
        InstalledTool {
            slug: slug.to_string(),
            version: "1.0.0".to_string(),
            installed_at: "2026-06-16T00:00:00Z".to_string(),
            binary_path: format!("/tools/{slug}"),
            source: InstalledSource::Managed,
            sha256: None,
            installed_by: installed_by.iter().map(|s| s.to_string()).collect(),
            user_installed,
        }
    }

    #[test]
    fn apply_ownership_user_click_sets_user_installed() {
        let mut t = tool("notion-cli", &[], false);
        apply_ownership(&mut t, None, None);
        assert!(t.user_installed);
        assert!(t.installed_by.is_empty());
    }

    #[test]
    fn apply_ownership_plugin_install_records_owner() {
        let mut t = tool("notion-cli", &[], false);
        apply_ownership(&mut t, None, Some("notion-pack"));
        assert_eq!(t.installed_by, vec!["notion-pack".to_string()]);
        assert!(!t.user_installed);
    }

    #[test]
    fn apply_ownership_preserves_prior_owners_and_dedups() {
        let prev = tool("notion-cli", &["pack-a"], true);
        let mut fresh = tool("notion-cli", &[], false);
        // Re-install by the same plugin must NOT duplicate, and must keep user_installed + pack-a.
        apply_ownership(&mut fresh, Some(&prev), Some("pack-a"));
        assert_eq!(fresh.installed_by, vec!["pack-a".to_string()]);
        assert!(fresh.user_installed, "prior user_installed must be carried forward");

        // A second distinct plugin adds a new owner.
        let prev2 = fresh.clone();
        let mut fresh2 = tool("notion-cli", &[], false);
        apply_ownership(&mut fresh2, Some(&prev2), Some("pack-b"));
        assert_eq!(fresh2.installed_by, vec!["pack-a".to_string(), "pack-b".to_string()]);
        assert!(fresh2.user_installed);
    }

    #[test]
    fn apply_ownership_user_click_after_plugin_install_protects_tool() {
        let prev = tool("notion-cli", &["notion-pack"], false);
        let mut fresh = tool("notion-cli", &[], false);
        apply_ownership(&mut fresh, Some(&prev), None);
        assert!(fresh.user_installed);
        assert_eq!(fresh.installed_by, vec!["notion-pack".to_string()]);
    }

    #[test]
    fn revoke_orphaned_plugin_tool_is_removed() {
        let mut reg = ToolRegistry {
            tools: vec![tool("notion-cli", &["notion-pack"], false)],
            last_update_check: None,
            hidden_tools: vec![],
            disabled_tools: vec![],
        };
        let to_remove = revoke_owner_in_registry(&mut reg, "notion-pack");
        assert_eq!(to_remove, vec!["notion-cli".to_string()]);
        // The owner was decremented in place too.
        assert!(reg.tools[0].installed_by.is_empty());
    }

    #[test]
    fn revoke_keeps_tool_with_another_owner() {
        let mut reg = ToolRegistry {
            tools: vec![tool("notion-cli", &["pack-a", "pack-b"], false)],
            last_update_check: None,
            hidden_tools: vec![],
            disabled_tools: vec![],
        };
        let to_remove = revoke_owner_in_registry(&mut reg, "pack-a");
        assert!(to_remove.is_empty(), "still owned by pack-b → kept");
        assert_eq!(reg.tools[0].installed_by, vec!["pack-b".to_string()]);
    }

    #[test]
    fn revoke_keeps_user_installed_tool() {
        let mut reg = ToolRegistry {
            tools: vec![tool("notion-cli", &["notion-pack"], true)],
            last_update_check: None,
            hidden_tools: vec![],
            disabled_tools: vec![],
        };
        let to_remove = revoke_owner_in_registry(&mut reg, "notion-pack");
        assert!(to_remove.is_empty(), "user-installed → kept even with no plugin owners");
        assert!(reg.tools[0].installed_by.is_empty());
    }

    #[test]
    fn revoke_ignores_tools_not_owned_by_plugin() {
        let mut reg = ToolRegistry {
            tools: vec![tool("other-cli", &["someone-else"], false)],
            last_update_check: None,
            hidden_tools: vec![],
            disabled_tools: vec![],
        };
        let to_remove = revoke_owner_in_registry(&mut reg, "notion-pack");
        assert!(to_remove.is_empty());
        assert_eq!(reg.tools[0].installed_by, vec!["someone-else".to_string()]);
    }
}
