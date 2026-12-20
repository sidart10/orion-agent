//! Sidecar configuration and environment setup
//!
//! Handles .env loading, proxy configuration, device ID management,
//! and SDK authentication configuration.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex as StdMutex, OnceLock};
use tokio::process::Command;
use uuid::Uuid;

use super::types::ProxyConfigResponse;
use crate::db::config::DB_FILENAME;

/// Derive the profile DB path (`{app_data}/profiles/{uid}/orion.db`) for a UID.
///
/// Pure function — mirrors `vault::paths::resolve_vault_paths` (which computes
/// `db_path = app_data/profiles/{uid}/orion.db`, independent of any vault-root
/// override) and `CronServiceManager::resolve_vault_db_path`. Kept as a separate
/// helper so the derivation is unit-testable without touching global state.
fn profile_db_path_for(uid: &str, app_data: &std::path::Path) -> String {
    app_data
        .join("profiles")
        .join(uid)
        .join(DB_FILENAME)
        .to_string_lossy()
        .to_string()
}

/// Resolve the Orion database path.
///
/// Priority order:
/// 1. **Live Firebase UID** (in-process Mutex set synchronously by
///    `set_firebase_auth`) → `{app_data}/profiles/{uid}/orion.db`. This MUST come
///    first: it mirrors how `configure_sidecar_env` resolves `ORION_VAULT_ROOT`
///    from the *same* Mutex, and how `CronServiceManager::resolve_vault_db_path`
///    already derives its DB path. Without it there is a boot-race — a sidecar
///    prewarmed by `set_firebase_auth` (UID set, sidecar spawned) but BEFORE
///    `set_active_vault` republishes the active-database publication
///    (`ACTIVE_DATABASE_AUTHORITY`) would freeze
///    its forwarded `ORION_DB_PATH` at the previously verified shared/root DB
///    publication, so the spawned sidecar carried the correct UID + vault root
///    but the empty ROOT db. Deriving from the UID closes the window deterministically
///    (no reliance on the `agents_reload` self-correction broadcast, which
///    `broadcast_ipc` can drop if it races a not-yet-registered sidecar).
///    See `docs/architecture/env-var-forwarding.md` ("Stale state after
///    runtime changes" — check the Mutex first).
/// 2. Active-database publication (`get_active_db_path()`, set by `DbState::new`/`DbState::reconnect`) — vault activation, no live UID.
/// 3. `ORION_DB_PATH` env var — compatibility view of a prior verified publication.
/// 4. Computed legacy shared path — an unverified launch hint for first-run/no-vault;
///    interactive query authority is minted later from the locked `DbState` handle.
pub(crate) fn resolve_db_path() -> Option<String> {
    resolve_db_path_inner(
        // (1) Live UID Mutex — set synchronously in `set_firebase_auth` before any
        //     sidecar prewarm, so it is current the moment a user is signed in.
        crate::commands::auth::get_firebase_uid().as_deref(),
        crate::vault::paths::app_data_dir(),
        // (2) Active-database publication — vault activation, no live UID.
        crate::db::get_active_db_path().ok(),
        // (3) Env compatibility publication (empty treated as unset).
        std::env::var("ORION_DB_PATH")
            .ok()
            .filter(|s| !s.is_empty()),
        // (4) Legacy shared path — first-run / no vault.
        dirs::data_dir().map(|d| {
            d.join("com.orionagent.app")
                .join(DB_FILENAME)
                .to_string_lossy()
                .to_string()
        }),
    )
}

/// Pure precedence core of [`resolve_db_path`], split out so the boot-race
/// ordering (UID wins over a stale publication) is unit-testable without mutating the
/// process-global UID Mutex / active-database publication / `ORION_DB_PATH` env.
fn resolve_db_path_inner(
    uid: Option<&str>,
    app_data: Option<std::path::PathBuf>,
    active_static: Option<String>,
    env_path: Option<String>,
    legacy: Option<String>,
) -> Option<String> {
    // (1) Live UID → profile DB path. MUST come first — see `resolve_db_path`
    // doc. When app_data is unresolvable, fall through rather than fabricate.
    if let (Some(uid), Some(app_data)) = (uid, app_data.as_deref()) {
        return Some(profile_db_path_for(uid, app_data));
    }
    // (2) Active-database publication (updated on vault activation)
    if let Some(path) = active_static {
        return Some(path);
    }
    // (3) Env compatibility publication
    if let Some(path) = env_path {
        return Some(path);
    }
    // (4) Legacy path (first-run, no vault)
    legacy
}

/// Derive the profile DB path for `uid` in the publication's coordinates:
/// published paths carry a canonicalized parent (`resolve_active_db_path`),
/// so the derived path must too. A missing profile directory leaves the path
/// un-canonicalized, which can never equal a live publication — exactly the
/// pre-vault-activation state in which background hosts must not launch.
pub(crate) fn derived_profile_db_path(app_data: &std::path::Path, uid: &str) -> String {
    let vault_db = app_data
        .join("profiles")
        .join(uid)
        .join(crate::db::config::DB_FILENAME);
    vault_db
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .zip(vault_db.file_name())
        .map(|(parent, name)| parent.join(name))
        .unwrap_or(vault_db)
        .to_string_lossy()
        .to_string()
}

/// Background hosts (cron, bot) may only launch on the exact published DB
/// path — `configure_sidecar_env` refuses anything else (Spec 9 Ticket 3B).
/// No publication, or a publication that isn't this profile's DB, means host
/// activation defers to vault activation, which restarts the hosts after it
/// republishes.
fn publication_gated_profile_db_path_inner(
    derived_profile_db: String,
    publication: Result<String, String>,
) -> Option<String> {
    match publication {
        Ok(published) if published == derived_profile_db => Some(derived_profile_db),
        Ok(_) => None,
        Err(error) => {
            eprintln!(
                "[sidecar] No active database publication ({}); deferring host start to vault activation",
                error
            );
            None
        }
    }
}

/// Gate a derived profile path against the current publication. This is the
/// sanctioned publication seam for background hosts that must not launch
/// against the legacy root DB.
pub(crate) fn publication_gated_profile_db_path(derived_profile_db: String) -> Option<String> {
    let publication = crate::db::get_active_database_publication()
        .map(|publication| publication.authority.database_path);
    publication_gated_profile_db_path_inner(derived_profile_db, publication)
}

/// The caller `db_path` handed to `configure_sidecar_env` is an integrity
/// cross-check against the active publication (and the source of the BYOK
/// credential snapshot, VAL-011) — the child's DB env is staged from the
/// publication itself either way. Under a live UID this returns the published
/// path only while it is a DB that user may launch against: their own profile
/// DB (steady state) or the shared legacy root DB (pre-vault-activation, where
/// BYOK credentials still live). A publication belonging to some other
/// profile — the account-switch window before the new vault activates —
/// yields `None`, which skips the caller cross-check; the child is still staged
/// from the current publication.
pub(crate) fn launch_db_path_hint() -> Option<String> {
    let Some(uid) = crate::commands::auth::get_firebase_uid() else {
        // Signed out: pre-auth spawns keep the publication/env/legacy
        // resolution; there is no cross-user question without a UID.
        return resolve_db_path();
    };
    let app_data = crate::vault::paths::app_data_dir()?;
    let derived = derived_profile_db_path(&app_data, &uid);
    let legacy_root = app_data.join(DB_FILENAME).to_string_lossy().to_string();
    let publication = crate::db::get_active_database_publication()
        .map(|publication| publication.authority.database_path);
    launch_db_path_hint_inner(&derived, &legacy_root, publication)
}

/// Pure core of [`launch_db_path_hint`], unit-testable without the UID Mutex
/// or the publication global.
fn launch_db_path_hint_inner(
    derived_profile_db: &str,
    legacy_root_db: &str,
    publication: Result<String, String>,
) -> Option<String> {
    match publication {
        Ok(published) if published == derived_profile_db || published == legacy_root_db => {
            Some(published)
        }
        Ok(_) => {
            eprintln!(
                "[sidecar] Active publication belongs to another profile; launching without a caller DB path hint"
            );
            None
        }
        Err(_) => None,
    }
}

static TAURI_RESOURCE_DIR: OnceLock<std::path::PathBuf> = OnceLock::new();

fn validate_resource_root_candidate(
    resolved: &std::path::Path,
    expected_lexical: Option<&std::path::Path>,
) -> Result<(), String> {
    let resolved_metadata = std::fs::symlink_metadata(resolved).map_err(|error| {
        format!(
            "Failed to inspect Tauri resource directory {}: {}",
            resolved.display(),
            error,
        )
    })?;
    if resolved_metadata.file_type().is_symlink() {
        return Err(format!(
            "Refusing symlinked Tauri resource directory: {}",
            resolved.display(),
        ));
    }
    if !resolved_metadata.is_dir() {
        return Err(format!(
            "Tauri resource directory is unavailable: {}",
            resolved.display(),
        ));
    }
    if let Some(expected) = expected_lexical {
        let metadata = std::fs::symlink_metadata(expected).map_err(|error| {
            format!(
                "Failed to inspect lexical resource directory {}: {}",
                expected.display(),
                error,
            )
        })?;
        if metadata.file_type().is_symlink() {
            return Err(format!(
                "Refusing symlinked Tauri resource directory: {}",
                expected.display(),
            ));
        }
        let canonical_expected = expected.canonicalize().map_err(|error| {
            format!(
                "Failed to canonicalize resource directory {}: {}",
                expected.display(),
                error,
            )
        })?;
        let canonical_resolved = resolved.canonicalize().map_err(|error| {
            format!(
                "Failed to canonicalize Tauri resource directory {}: {}",
                resolved.display(),
                error,
            )
        })?;
        if canonical_expected != canonical_resolved {
            return Err(format!(
                "Tauri resource directory {} does not match executable bundle root {}",
                canonical_resolved.display(),
                canonical_expected.display(),
            ));
        }
    }
    Ok(())
}

/// Bind the exact resource directory computed from Tauri's generated context.
/// `run()` calls this before any dotenv or sidecar resolution so every host
/// uses Tauri's platform-specific package layout instead of reimplementing it.
pub(crate) fn initialize_resource_dir(path: std::path::PathBuf) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let expected_lexical = std::env::current_exe()
        .ok()
        .and_then(|executable| expected_macos_resource_root(&executable));
    #[cfg(not(target_os = "macos"))]
    let expected_lexical: Option<std::path::PathBuf> = None;

    validate_resource_root_candidate(&path, expected_lexical.as_deref())?;
    TAURI_RESOURCE_DIR.set(path).map_err(|attempted| {
        format!(
            "Resource directory already initialized: {}",
            attempted.display()
        )
    })
}

/// Resolve the Tauri bundled resources directory.
///
/// Production callers receive the path precomputed by
/// `tauri::utils::platform::resource_dir`, which handles macOS app bundles,
/// Windows' executable directory, Linux packages, and AppImage `APPDIR`.
/// Tests retain a minimal executable-relative fallback because they do not run
/// through the Tauri application bootstrap.
pub(crate) fn resolve_resources_dir() -> Option<std::path::PathBuf> {
    if let Some(path) = TAURI_RESOURCE_DIR.get() {
        return Some(path.clone());
    }

    #[cfg(not(test))]
    return None;

    #[cfg(test)]
    let exe = std::env::current_exe().ok()?;

    #[cfg(all(test, target_os = "macos"))]
    {
        exe.parent() // Contents/MacOS/
            .and_then(|p| p.parent()) // Contents/
            .map(|p| p.join("Resources"))
    }

    #[cfg(all(test, not(target_os = "macos")))]
    {
        exe.parent().map(std::path::Path::to_path_buf)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CargoOutputKind {
    ProfileExecutable,
    TestHarness,
}

fn classify_cargo_output(executable: &std::path::Path) -> Option<CargoOutputKind> {
    let Some(executable_dir) = executable.parent() else {
        return None;
    };
    if directory_is_cargo_output(executable_dir) {
        return Some(CargoOutputKind::ProfileExecutable);
    }
    if executable_dir.file_name() == Some(std::ffi::OsStr::new("deps"))
        && executable_dir
            .parent()
            .is_some_and(directory_is_cargo_output)
    {
        return Some(CargoOutputKind::TestHarness);
    }
    None
}

fn executable_is_cargo_output(executable: &std::path::Path) -> bool {
    classify_cargo_output(executable).is_some()
}

fn directory_is_cargo_output(directory: &std::path::Path) -> bool {
    if !directory.join(".cargo-lock").is_file() {
        return false;
    }
    let components: Vec<_> = directory.components().collect();
    let len = components.len();
    (len >= 2 && components[len - 2].as_os_str() == "target")
        || (len >= 3 && components[len - 3].as_os_str() == "target")
}

/// Debug profile executables are development launchers even if `target/debug`
/// contains stale copied resources. Release profile executables intentionally
/// keep production semantics: they use staged release bytes or fail closed.
/// Cargo test/bench harnesses under `deps/` keep development authority in
/// either profile so release-mode tests never depend on staged app resources.
fn current_executable_uses_development_resource_authority() -> bool {
    let cargo_output_kind = std::env::current_exe()
        .ok()
        .and_then(|executable| classify_cargo_output(&executable));
    uses_development_resource_authority(cargo_output_kind, cfg!(debug_assertions))
}

fn uses_development_resource_authority(
    cargo_output_kind: Option<CargoOutputKind>,
    debug_assertions: bool,
) -> bool {
    match cargo_output_kind {
        Some(CargoOutputKind::TestHarness) => true,
        Some(CargoOutputKind::ProfileExecutable) => debug_assertions,
        None => false,
    }
}

fn requires_packaged_resource_authority(development_resource_authority: bool) -> bool {
    !development_resource_authority
}

#[cfg(target_os = "macos")]
fn expected_macos_resource_root(executable: &std::path::Path) -> Option<std::path::PathBuf> {
    if executable_is_cargo_output(executable) {
        return None;
    }
    executable
        .parent()?
        .parent()
        .map(|contents| contents.join("Resources"))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProjectRootSource {
    BundledResources,
    Development,
    FallbackCurrentDirectory,
}

/// A resource directory is considered a packaged Orion runtime as soon as any
/// bundle sentinel exists. Once recognized, production resolution must stay in
/// that directory and fail closed if an individual resource is missing; a
/// locally present source checkout must never mask an incomplete install.
fn is_bundled_runtime_root(root: &std::path::Path) -> bool {
    root.join("sidecar").is_dir()
        || root.join("prompts").is_dir()
        || root.join("node").is_dir()
        || root.join(".env.bundle").is_file()
}

pub(crate) fn path_resolves_within(root: &std::path::Path, candidate: &std::path::Path) -> bool {
    let Ok(canonical_root) = root.canonicalize() else {
        return false;
    };
    let Ok(canonical_candidate) = candidate.canonicalize() else {
        return false;
    };
    canonical_candidate.starts_with(canonical_root)
}

fn select_project_root(
    resources_root: Option<&std::path::Path>,
    development_root: Option<&std::path::Path>,
    fallback_current_directory: &std::path::Path,
    production_build: bool,
) -> Result<(std::path::PathBuf, ProjectRootSource), String> {
    if production_build {
        return resources_root
            .map(|resources| (resources.to_path_buf(), ProjectRootSource::BundledResources))
            .ok_or_else(|| {
                "Bundled resources directory is unavailable in a production build".to_string()
            });
    }
    if let Some(resources) = resources_root {
        if is_bundled_runtime_root(resources) {
            return Ok((resources.to_path_buf(), ProjectRootSource::BundledResources));
        }
    }
    if let Some(development) = development_root {
        if development.join("prompts").join("agents").is_dir() {
            return Ok((development.to_path_buf(), ProjectRootSource::Development));
        }
    }
    Ok((
        fallback_current_directory.to_path_buf(),
        ProjectRootSource::FallbackCurrentDirectory,
    ))
}

fn dotenv_candidate_paths(
    resources_root: Option<&std::path::Path>,
    development_root: Option<&std::path::Path>,
    current_directory: Option<&std::path::Path>,
    executable_directory: Option<&std::path::Path>,
    production_build: bool,
) -> Vec<std::path::PathBuf> {
    if production_build {
        return resources_root
            .map(|resources| vec![resources.join(".env.bundle"), resources.join(".env")])
            .unwrap_or_default();
    }
    if let Some(resources) = resources_root {
        if is_bundled_runtime_root(resources) {
            return vec![resources.join(".env.bundle"), resources.join(".env")];
        }
    }

    let mut candidates = Vec::new();
    if let Some(development) = development_root {
        candidates.push(development.join(".env"));
    }
    if let Some(current) = current_directory {
        candidates.push(current.join(".env"));
        if let Some(parent) = current.parent() {
            candidates.push(parent.join(".env"));
        }
    }
    if let Some(executable) = executable_directory {
        candidates.push(executable.join(".env"));
    }
    candidates
}

/// Resolve the sidecar entry strictly within the already selected project
/// root. A bundled root therefore cannot fall back to checkout bytes.
pub(crate) fn resolve_sidecar_file(
    project_root: &std::path::Path,
    relative_path: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    let bundled = project_root.join("sidecar").join(relative_path);
    let development = project_root
        .join("src-tauri")
        .join("sidecar")
        .join(relative_path);
    for candidate in [&bundled, &development] {
        if candidate.is_file() && path_resolves_within(project_root, candidate) {
            return Ok(candidate.to_path_buf());
        }
    }
    Err(format!(
        "Sidecar file {} not found inside selected runtime root {}. Checked:\n  - {}\n  - {}",
        relative_path.display(),
        project_root.display(),
        bundled.display(),
        development.display(),
    ))
}

pub(crate) fn resolve_sidecar_entry(
    project_root: &std::path::Path,
) -> Result<std::path::PathBuf, String> {
    resolve_sidecar_file(project_root, std::path::Path::new("sdk-runner.mjs"))
}

/// Load environment variables from .env file (project root)
/// Called once at app startup to ensure API keys are available
pub(crate) fn load_dotenv() {
    let development_resource_authority = current_executable_uses_development_resource_authority();
    let packaged_resource_authority =
        requires_packaged_resource_authority(development_resource_authority);
    let resources_dir = if development_resource_authority {
        None
    } else {
        resolve_resources_dir()
    };
    let development_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent();
    let current_directory = std::env::current_dir().ok();
    let executable_directory = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(std::path::Path::to_path_buf));
    let packaged_resources = resources_dir
        .as_deref()
        .filter(|resources| packaged_resource_authority || is_bundled_runtime_root(resources));
    let candidate_paths = dotenv_candidate_paths(
        resources_dir.as_deref(),
        development_root,
        current_directory.as_deref(),
        executable_directory.as_deref(),
        packaged_resource_authority,
    );

    for env_path in candidate_paths {
        if env_path.exists() {
            if let Some(resources) = packaged_resources {
                if !path_resolves_within(resources, &env_path) {
                    eprintln!(
                        "[sidecar] Warning: refusing .env path outside selected runtime root: {}",
                        env_path.display(),
                    );
                    continue;
                }
            }
            match dotenvy::from_path(&env_path) {
                Ok(_) => {
                    eprintln!("[sidecar] Loaded .env from {:?}", env_path);
                    return;
                }
                Err(e) => {
                    eprintln!(
                        "[sidecar] Warning: Failed to load .env from {:?}: {}",
                        env_path, e
                    );
                }
            }
        }
    }

    eprintln!("[sidecar] No .env file found - relying on system environment");
}

// =============================================================================
// Proxy / Auth Configuration (Local-first BYOK default)
// =============================================================================

/// Filename for the device ID file in app data directory
const DEVICE_ID_FILENAME: &str = "device_id.txt";

/// Configuration for SDK authentication
/// Either direct API key or proxy-based authentication
#[derive(Debug)]
pub(crate) enum SdkAuthConfig {
    /// Direct Anthropic API (legacy, requires ANTHROPIC_API_KEY)
    DirectApi { api_key: String },
    /// Proxy-based auth (Epic A1 - uses device ID)
    Proxy { base_url: String, device_id: String },
}

#[derive(Debug, Clone)]
pub(crate) enum HostLaunchRole {
    Registry {
        conversation_id: String,
    },
    Manager,
    Cron {
        db_path: String,
        node_binary: std::path::PathBuf,
        project_dir: std::path::PathBuf,
    },
    Bot {
        project_dir: std::path::PathBuf,
        vault_root: std::path::PathBuf,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum HostProtocolRole {
    Registry,
    Manager,
    Cron,
    Bot,
}

impl HostProtocolRole {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Registry => "registry",
            Self::Manager => "manager",
            Self::Cron => "cron",
            Self::Bot => "bot",
        }
    }
}

pub(crate) struct HostBirthSnapshotV1 {
    pub(crate) generation: u64,
    pub(crate) role: HostProtocolRole,
    pub(crate) active_database_publication: crate::db::ProfileDatabasePublicationV1,
    pub(crate) serialized_active_database_publication: String,
    pub(crate) active_database_publication_digest: String,
}

impl HostBirthSnapshotV1 {
    pub(crate) fn new(
        active_database_publication: crate::db::ProfileDatabasePublicationV1,
        role: HostProtocolRole,
        generation: u64,
    ) -> Result<Self, String> {
        if !(1..=MAX_SAFE_HOST_GENERATION).contains(&generation) {
            return Err("Host process generation unavailable".to_string());
        }
        let parsed_profile_generation = active_database_publication
            .profile_generation
            .parse::<u64>()
            .map_err(|_| "Active database profile generation is invalid".to_string())?;
        if parsed_profile_generation == 0
            || parsed_profile_generation.to_string()
                != active_database_publication.profile_generation
        {
            return Err("Active database profile generation is invalid".to_string());
        }
        if active_database_publication.schema_version != 1
            || active_database_publication.authority.schema_version != 1
        {
            return Err("Active database publication schema is unsupported".to_string());
        }

        let serialized_active_database_publication =
            serde_json::to_string(&active_database_publication)
                .map_err(|_| "Active database publication serialization failed".to_string())?;
        let active_database_publication_digest = {
            use sha2::Digest;
            format!(
                "{:x}",
                sha2::Sha256::digest(serialized_active_database_publication.as_bytes())
            )
        };

        Ok(Self {
            generation,
            role,
            active_database_publication,
            serialized_active_database_publication,
            active_database_publication_digest,
        })
    }

    pub(crate) fn profile_generation(&self) -> &str {
        &self.active_database_publication.profile_generation
    }
}

impl std::fmt::Debug for HostBirthSnapshotV1 {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("HostBirthSnapshotV1")
            .field("generation", &self.generation)
            .field("role", &self.role.as_str())
            .field("profile_generation", &self.profile_generation())
            .field(
                "active_database_publication_digest",
                &self.active_database_publication_digest,
            )
            .finish()
    }
}

fn stage_host_birth_env(command: &mut Command, birth: &HostBirthSnapshotV1) {
    command.env(
        "ORION_ACTIVE_DATABASE_PUBLICATION_V1",
        &birth.serialized_active_database_publication,
    );
    command.env("ORION_HOST_ROLE", birth.role.as_str());
    command.env("ORION_PROCESS_GENERATION", birth.generation.to_string());
    command.env(
        "ORION_DB_PATH",
        &birth.active_database_publication.authority.database_path,
    );
}

impl HostLaunchRole {
    fn protocol_role(&self) -> HostProtocolRole {
        match self {
            Self::Registry { .. } => HostProtocolRole::Registry,
            Self::Manager => HostProtocolRole::Manager,
            Self::Cron { .. } => HostProtocolRole::Cron,
            Self::Bot { .. } => HostProtocolRole::Bot,
        }
    }

    fn fields(&self) -> Vec<(&'static str, OsString)> {
        match self {
            Self::Registry { conversation_id } => vec![(
                "ORION_BOUND_CONVERSATION_ID",
                OsString::from(conversation_id),
            )],
            Self::Manager => Vec::new(),
            Self::Cron {
                db_path: _,
                node_binary,
                project_dir,
            } => vec![
                ("ORION_NODE_BINARY", node_binary.as_os_str().to_os_string()),
                ("CLAUDE_PROJECT_DIR", project_dir.as_os_str().to_os_string()),
            ],
            Self::Bot {
                project_dir,
                vault_root,
            } => vec![
                ("ORION_BOT_SERVICE", OsString::from("1")),
                ("CLAUDE_PROJECT_DIR", project_dir.as_os_str().to_os_string()),
                ("ORION_VAULT_ROOT", vault_root.as_os_str().to_os_string()),
            ],
        }
    }
}

pub(crate) struct HostCredentialExecutionViewV1 {
    pub(crate) birth: HostBirthSnapshotV1,
    fields: BTreeMap<String, OsString>,
    secret_keys: BTreeSet<String>,
    credential_classes: Vec<CredentialClassMetadata>,
    selected_source_version_digests: BTreeMap<String, String>,
}

impl std::ops::Deref for HostCredentialExecutionViewV1 {
    type Target = HostBirthSnapshotV1;

    fn deref(&self) -> &Self::Target {
        &self.birth
    }
}

struct CredentialClassMetadata {
    identity: String,
    storage: String,
    consumers: &'static [&'static str],
    secret_members: &'static [&'static str],
}

/// Enumerate the entire credential universe reachable by a HIGH-TRUST host.
/// Values are never read into this metadata table. Host compromise must be
/// treated as exposure of every listed environment, file, and keychain class.
fn collect_credential_class_metadata() -> Vec<CredentialClassMetadata> {
    let mut classes = vec![
        CredentialClassMetadata {
            identity: "EnvironmentCredentialSet".into(),
            storage: "closed manifest environment".into(),
            consumers: &["registry", "manager", "cron", "bot"],
            secret_members: SECRET_HOST_FIELDS,
        },
        CredentialClassMetadata {
            identity: "WorkerDeviceIdentityV1".into(),
            storage: "app-data/device_id.txt".into(),
            consumers: &["worker proxy bearer", "media", "billing"],
            secret_members: &["device_id"],
        },
        CredentialClassMetadata {
            identity: "TelegramDiscordBotTokenStore".into(),
            storage: "vault/.orion/bot-tokens.json".into(),
            consumers: &["bot host"],
            secret_members: &["telegram.token", "discord.token"],
        },
        CredentialClassMetadata {
            identity: "OfficialCodexCliCredentialStore".into(),
            storage: "CODEX_HOME/auth.json".into(),
            consumers: &["pi model registry"],
            secret_members: &["access_token", "refresh_token"],
        },
        CredentialClassMetadata {
            identity: "VaultPiOAuthCredentialStore".into(),
            storage: "vault/.orion/codex-oauth/auth.json".into(),
            consumers: &["pi model registry"],
            secret_members: &[
                "openai.access",
                "openai.refresh",
                "anthropic.access",
                "anthropic.refresh",
            ],
        },
    ];
    let oauth_root = crate::vault::paths::get_orion_home_from_env()
        .join(".orion")
        .join("mcp-oauth");
    if let Ok(entries) = std::fs::read_dir(&oauth_root) {
        let mut servers = entries
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| {
                !name.is_empty()
                    && name.len() <= 64
                    && name.bytes().all(|byte| {
                        byte.is_ascii_lowercase()
                            || byte.is_ascii_digit()
                            || byte == b'-'
                            || byte == b'_'
                    })
            })
            .collect::<Vec<_>>();
        servers.sort();
        for server in servers {
            classes.push(CredentialClassMetadata {
                identity: format!("McpOAuthStore:{server}"),
                storage: format!("vault/.orion/mcp-oauth/{server}/{{tokens.json,client.json,code-verifier.json}}"),
                consumers: &["MCP OAuth singleton"],
                secret_members: &["access_token", "refresh_token", "client_id", "client_secret", "pkce_verifier"],
            });
        }
    }
    classes
}

impl std::fmt::Debug for HostCredentialExecutionViewV1 {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let credential_classes = self
            .credential_classes
            .iter()
            .map(|class| {
                (
                    class.identity.as_str(),
                    class.storage.as_str(),
                    class.consumers,
                    class.secret_members,
                )
            })
            .collect::<Vec<_>>();
        formatter
            .debug_struct("HostCredentialExecutionViewV1")
            .field("birth", &self.birth)
            .field("field_names", &self.fields.keys().collect::<Vec<_>>())
            .field("secret_count", &self.secret_keys.len())
            // This is an exposure inventory, never credential values. Keeping
            // it visible in diagnostics makes the HIGH-TRUST compromise
            // boundary auditable instead of retaining dead metadata.
            .field("credential_classes", &credential_classes)
            .field(
                "selected_source_version_digests",
                &self.selected_source_version_digests,
            )
            .finish()
    }
}

const MAX_SAFE_HOST_GENERATION: u64 = 9_007_199_254_740_991;
static NEXT_HOST_GENERATION: AtomicU64 = AtomicU64::new(1);

fn next_host_generation_from(allocator: &AtomicU64) -> Result<u64, String> {
    allocator
        .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |current| {
            (1..=MAX_SAFE_HOST_GENERATION)
                .contains(&current)
                .then_some(current + 1)
        })
        .map_err(|_| "Host process generation unavailable".to_string())
}

pub(crate) fn next_host_generation() -> Result<u64, String> {
    next_host_generation_from(&NEXT_HOST_GENERATION)
}

const SECRET_HOST_FIELDS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "DEVICE_ID",
    "OPENAI_API_KEY",
    "GROQ_API_KEY",
    "XAI_API_KEY",
    "OPENROUTER_API_KEY",
    "MISTRAL_API_KEY",
    "CEREBRAS_API_KEY",
    "DEEPSEEK_API_KEY",
    "MINIMAX_API_KEY",
    "ZAI_API_KEY",
    "AI_GATEWAY_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "MUAPI_API_KEY",
    "EXA_API_KEY",
    "FIRECRAWL_API_KEY",
    "LANGFUSE_SECRET_KEY",
];

const NONSECRET_HOST_FIELDS: &[&str] = &[
    "ORION_PARENT_PID",
    "ORION_DEV",
    "ANTHROPIC_BASE_URL",
    "ORION_PROXY_URL",
    "LANGFUSE_BASE_URL",
    "AZURE_OPENAI_BASE_URL",
    "LANGFUSE_PUBLIC_KEY",
    "LANGFUSE_MASK_CONTENT",
    "LANGFUSE_MASK_LEVEL",
    "CLAUDE_PROJECT_DIR",
    "ORION_SIDECAR_DIR",
    "ORION_ASSETS_DIR",
    "ORION_DB_PATH",
    "ORION_ACTIVE_DATABASE_PUBLICATION_V1",
    "ORION_HOST_ROLE",
    "ORION_VAULT_ROOT",
    "ORION_USER_SKILLS_DIR",
    "ORION_APP_DATA_DIR",
    "ORION_SKILL_VENVS_DIR",
    "ORION_SKILL_NODE_DIR",
    "FASTEMBED_CACHE_DIR",
    "FIREBASE_UID",
    "FIREBASE_EMAIL",
    "ORION_PI_BYOK",
    "ORION_PI_PROXY_PROVIDERS",
    "OLLAMA_ENABLED",
    "OLLAMA_BASE_URL",
    "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING",
    "ORION_UV_PATH",
    "AGENT_BROWSER_PATH",
    "ORION_NODE_BINARY",
    "UV_PYTHON_INSTALL_DIR",
    "UV_CACHE_DIR",
    "UV_PYTHON_PREFERENCE",
    "UV_PYTHON_DOWNLOADS",
    "UV_NO_CONFIG",
    "UV_LINK_MODE",
    "PATH",
    "ORION_BOT_SERVICE",
    "CODEX_HOME",
    "HOME",
    "USERPROFILE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
    // Spec 7 (C2/M14 — OQ2): the Rust-attested process generation. Threaded
    // to EVERY Rust-spawned host (same provenance class as the interactive
    // lease); background-policy.mjs consumes it so policyIdentity
    // distinguishes pre/post-restart background policies.
    "ORION_PROCESS_GENERATION",
    "ORION_BOUND_CONVERSATION_ID",
];

fn is_connector_host_field(name: &str) -> bool {
    let Some(suffix) = name.strip_prefix("ORION_CONNECTOR_") else {
        return false;
    };
    !suffix.is_empty()
        && suffix.split('_').all(|segment| {
            !segment.is_empty()
                && segment
                    .bytes()
                    .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
        })
}

fn is_manifest_host_field(name: &str) -> bool {
    SECRET_HOST_FIELDS.contains(&name)
        || NONSECRET_HOST_FIELDS.contains(&name)
        || is_connector_host_field(name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WorkerCandidateClass {
    Absent,
    Valid,
    Invalid,
}

const ASCII_WHITESPACE: &[u8] = &[9, 10, 11, 12, 13, 32];

pub(crate) fn validate_opaque_provider_key(value: &str) -> bool {
    let bytes = value.as_bytes();
    (1..=8192).contains(&bytes.len()) && bytes.iter().all(|byte| (0x21..=0x7e).contains(byte))
}

fn classify_worker_candidate(value: Option<&String>) -> WorkerCandidateClass {
    let Some(value) = value else {
        return WorkerCandidateClass::Absent;
    };
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.iter().all(|byte| ASCII_WHITESPACE.contains(byte)) {
        WorkerCandidateClass::Absent
    } else if validate_opaque_provider_key(value) {
        WorkerCandidateClass::Valid
    } else {
        WorkerCandidateClass::Invalid
    }
}

pub(crate) fn normalize_azure_openai_base_url(value: &str) -> Option<String> {
    let parsed = url::Url::parse(value).ok()?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.port().is_some_and(|port| port != 443)
        || parsed.path() != "/"
    {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    const SUFFIXES: &[&str] = &[
        "openai.azure.com",
        "cognitiveservices.azure.com",
        "ai.azure.com",
    ];
    let suffix = SUFFIXES
        .iter()
        .find(|suffix| host.len() > suffix.len() && host.ends_with(&format!(".{suffix}")))?;
    let resource = host.strip_suffix(&format!(".{suffix}"))?;
    if resource.split('.').any(|label| {
        label.is_empty()
            || label.starts_with('-')
            || label.ends_with('-')
            || !label
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    }) {
        return None;
    }
    Some(format!("https://{host}"))
}

/// Pi-engine provider slugs that have a dedicated API-key env var.
///
/// This is the Rust-side mirror of `PROVIDER_ENV_MAP` in
/// `src-tauri/sidecar/engine/pi-providers.mjs` — the env var NAME must match
/// exactly what Pi's model registry reads (`getOrCreateModelRegistry`).
/// `anthropic` is intentionally absent: Pi resolves it through the dedicated
/// Anthropic auth path (`ANTHROPIC_*` / AuthStorage), not this generic
/// provider-key map, so it is never a member of the `ORION_PI_BYOK` list.
///
/// Note: only the subset of Pi providers that ALSO appear in
/// `credentials::KNOWN_PROVIDERS` can be BYOK — the rest cannot have a
/// keychain entry so they are inert here.
const PI_PROVIDER_ENV: &[(&str, &str)] = &[
    ("azure-openai-responses", "AZURE_OPENAI_API_KEY"),
    ("cerebras", "CEREBRAS_API_KEY"),
    ("deepseek", "DEEPSEEK_API_KEY"),
    ("google", "GEMINI_API_KEY"),
    ("groq", "GROQ_API_KEY"),
    ("minimax", "MINIMAX_API_KEY"),
    ("mistral", "MISTRAL_API_KEY"),
    ("openai", "OPENAI_API_KEY"),
    ("openrouter", "OPENROUTER_API_KEY"),
    ("vercel-ai-gateway", "AI_GATEWAY_API_KEY"),
    ("xai", "XAI_API_KEY"),
    ("zai", "ZAI_API_KEY"),
];

/// Resolve a Pi-provider slug to the exact env var name Pi's model registry
/// reads (e.g. `"google"` -> `"GEMINI_API_KEY"`).
///
/// Returns `None` for `anthropic` (handled by Pi's dedicated Anthropic auth
/// path, not the generic provider-key map) and for any unknown slug.
/// This is the single accessor the VAL-013 hot-swap fan-out uses; it reuses
/// [`PI_PROVIDER_ENV`] so the slug -> env-var mapping is never duplicated.
pub(crate) fn pi_provider_env_var(slug: &str) -> Option<&'static str> {
    PI_PROVIDER_ENV
        .iter()
        .find(|(s, _)| *s == slug)
        .map(|(_, env)| *env)
}

/// A pre-resolved snapshot of BYOK credential state, resolved once from the
/// `user_preferences` table (for `credential_source`) plus the OS keychain
/// (for the raw keys).
///
/// Resolving this is a synchronous keyring read — acceptable in the Rust main
/// process. It carries NO proxy/pool keys; it holds only user-supplied BYOK
/// material.
#[derive(Debug, Default)]
pub struct CredentialSnapshot {
    /// The Anthropic BYOK key, present only when `credential_source[anthropic]`
    /// is `byok` AND the keychain holds a key for the current vault.
    pub anthropic: Option<String>,
    /// Pi-engine providers in BYOK mode: `(provider_slug, raw_key)`. Only Pi
    /// providers (members of `PI_PROVIDER_ENV`) appear here.
    pub pi_byok: Vec<(String, String)>,
    /// MCP connectors with a user-supplied key: `(connector_slug, raw_key)`.
    /// Each is forwarded to the sidecar as `ORION_CONNECTOR_<SLUG>` (G1). Unlike
    /// `pi_byok` there is no billing-skip / credits axis — a connector key bills
    /// the user's own connector account, never an Orion-metered LLM path.
    pub connectors: Vec<(String, String)>,
}

impl CredentialSnapshot {
    /// Comma-separated list of Pi provider slugs currently in BYOK mode,
    /// e.g. `"openrouter,google"`. Empty when no Pi provider is BYOK.
    ///
    /// `pub(crate)` so the VAL-013 hot-swap fan-out can recompute the
    /// `ORION_PI_BYOK` billing-skip list after a credential set/delete.
    pub(crate) fn pi_byok_slugs(&self) -> String {
        self.pi_byok
            .iter()
            .map(|(slug, _)| slug.as_str())
            .collect::<Vec<_>>()
            .join(",")
    }

    /// Look up the BYOK key for a Pi provider slug, if present.
    fn pi_key(&self, slug: &str) -> Option<&str> {
        self.pi_byok
            .iter()
            .find(|(s, _)| s == slug)
            .map(|(_, k)| k.as_str())
    }
}

/// Resolve the [`CredentialSnapshot`] from a SQLite connection + the keychain.
///
/// For each provider whose `credential_source` is `byok`, the raw key is read
/// from the keychain. A provider with `byok` source but no stored key is simply
/// omitted (falls back to proxy/pool behavior). A keychain READ ERROR (distinct
/// from "no key" — e.g. a denied macOS permission prompt or an ACL invalidated by
/// an unstable dev code signature) is LOGGED LOUDLY per provider and then skipped
/// so one bad provider never wedges the rest. It is no longer silently swallowed:
/// a swallowed error made a configured-in-Settings key look "just broken" with no
/// signal (the engine never received it). The loud log is the diagnostic.
pub fn resolve_credential_snapshot(conn: &rusqlite::Connection) -> CredentialSnapshot {
    use crate::credentials::source::{get_credential_source, CredentialSource};
    use crate::credentials::vault::get_credential;

    let mut snapshot = CredentialSnapshot::default();

    // Anthropic: BYOK → keychain key drives DirectApi mode.
    //
    // VAL-031: a provider in the session-fallback set is treated as Orion
    // Credits even though its DB `credential_source` is still `byok` — so the
    // BYOK key is NOT loaded into the snapshot and `get_sdk_auth_config` falls
    // through to the proxy path. The stored key + DB row are left untouched.
    if !is_session_fallback("anthropic")
        && matches!(
            get_credential_source(conn, "anthropic"),
            Ok(CredentialSource::Byok)
        )
    {
        match get_credential("anthropic") {
            Ok(Some(key)) if !key.is_empty() => snapshot.anthropic = Some(key),
            Ok(_) => {} // No key / empty value — legitimately absent (NoEntry).
            Err(e) => eprintln!(
                "[sidecar] BYOK: KEYCHAIN READ FAILED for 'anthropic': {e} — the stored key \
                 will NOT be loaded (it may appear configured in Settings while the engine \
                 cannot read it). On macOS dev builds this is usually an unstable code \
                 signature invalidating the keychain item ACL."
            ),
        }
    }

    // Pi providers: BYOK → keychain key replaces the proxy pool key.
    for (slug, _env) in PI_PROVIDER_ENV {
        // Skip providers Pi knows about but BYOK storage does not (no keychain
        // entry possible) — get_credential_source would reject the slug.
        if !crate::credentials::KNOWN_PROVIDERS.contains(slug) {
            continue;
        }
        // VAL-031: a provider forced to Orion Credits via the session-fallback
        // set is skipped — the BYOK key is not injected and ORION_PI_BYOK omits
        // it, so the running processes route through the Worker pool key.
        if is_session_fallback(slug) {
            continue;
        }
        if matches!(
            get_credential_source(conn, slug),
            Ok(CredentialSource::Byok)
        ) {
            match get_credential(slug) {
                Ok(Some(key)) if !key.is_empty() => {
                    snapshot.pi_byok.push((slug.to_string(), key));
                }
                Ok(_) => {} // No key / empty value — legitimately absent (NoEntry).
                Err(e) => eprintln!(
                    "[sidecar] BYOK: KEYCHAIN READ FAILED for provider '{slug}': {e} — the \
                     stored key will NOT be injected, so this provider will fail auth even \
                     though Settings shows it configured. On macOS dev builds this is usually \
                     an unstable code signature invalidating the keychain item ACL."
                ),
            }
        }
    }

    // MCP connector keys (G1): for every connector with a stored-key marker,
    // read its `connector:<slug>` keychain key and forward it as
    // ORION_CONNECTOR_<SLUG>. No session-fallback / credits axis — a connector
    // key is always the user's own. Per-connector errors are swallowed so one
    // bad entry never wedges the rest (matching the Pi loop's robustness).
    if let Ok(slugs) = crate::credentials::source::list_configured_connectors(conn) {
        for slug in slugs {
            match crate::credentials::vault::get_connector_credential(&slug) {
                Ok(Some(key)) if !key.is_empty() => snapshot.connectors.push((slug, key)),
                Ok(_) => {} // No key / empty value — legitimately absent (NoEntry).
                Err(e) => eprintln!(
                    "[sidecar] BYOK: KEYCHAIN READ FAILED for connector '{slug}': {e} — its \
                     key will NOT be forwarded."
                ),
            }
        }
    }

    snapshot
}

/// Open a short-lived read-only connection from `db_path` and resolve the
/// [`CredentialSnapshot`]. Returns the default (empty) snapshot when there is
/// no DB path or the open fails — BYOK simply stays off in that case.
pub(crate) fn resolve_snapshot_from_db_path(db_path: Option<&str>) -> CredentialSnapshot {
    let Some(path) = db_path else {
        return CredentialSnapshot::default();
    };
    match crate::db::open_readonly_with_pragmas(path) {
        Ok(conn) => resolve_credential_snapshot(&conn),
        Err(e) => {
            eprintln!(
                "[sidecar] BYOK: could not open DB for credential snapshot: {}",
                e
            );
            CredentialSnapshot::default()
        }
    }
}

/// Env var name a connector key is forwarded as (G1).
///
/// CONTRACT: the connector-catalog `${VAR}` reference written into the vault's
/// `.mcp.json` MUST use this exact transform (`slug` → uppercase, `-` → `_`)
/// so the sidecar's `mcp-loader.mjs` `${VAR}` expansion resolves it. E.g.
/// `microsoft-365` → `ORION_CONNECTOR_MICROSOFT_365`.
pub(crate) fn connector_env_var(slug: &str) -> String {
    format!("ORION_CONNECTOR_{}", slug.to_uppercase().replace('-', "_"))
}

/// Forward each `(connector_slug, key)` as `ORION_CONNECTOR_<SLUG>` onto `cmd`.
///
/// Extracted from [`configure_sidecar_env`] so it is unit-testable without a
/// keychain (the snapshot is otherwise resolved internally from `db_path`).
fn forward_connector_keys(cmd: &mut Command, connectors: &[(String, String)]) {
    for (slug, key) in connectors {
        cmd.env(connector_env_var(slug), key);
    }
}

// ---------------------------------------------------------------------------
// VAL-031: Session-fallback set
// ---------------------------------------------------------------------------

/// Process-lifetime set of provider slugs temporarily forced to Orion Credits
/// for the rest of this app session.
///
/// Populated by the `credentials_session_fallback` IPC command when the user
/// clicks "use Orion Credits for now" on the BYOK credential-failure banner
/// (VAL-031). It is intentionally NOT persisted: it clears on app restart,
/// which is exactly the "for the rest of this session" semantics.
///
/// A provider in this set resolves as Orion Credits in
/// [`resolve_credential_snapshot`] even though its DB `credential_source` is
/// still `byok` — the stored credential and DB state are left untouched, so a
/// restart restores the user's BYOK choice.
static SESSION_FALLBACK_PROVIDERS: StdMutex<Option<HashSet<String>>> = StdMutex::new(None);

/// Add `provider` to the session-fallback set (idempotent).
///
/// After this call, [`resolve_credential_snapshot`] treats `provider` as Orion
/// Credits regardless of its DB `credential_source`. Returns `true` when the
/// provider was newly inserted, `false` when it was already present.
pub fn add_session_fallback(provider: &str) -> bool {
    let mut guard = SESSION_FALLBACK_PROVIDERS
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    guard
        .get_or_insert_with(HashSet::new)
        .insert(provider.to_string())
}

/// Remove one provider from the session-fallback set during lifecycle
/// compensation. Returns whether the provider had been present.
pub fn remove_session_fallback(provider: &str) -> bool {
    let mut guard = SESSION_FALLBACK_PROVIDERS
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    guard
        .as_mut()
        .map(|providers| providers.remove(provider))
        .unwrap_or(false)
}

/// Is `provider` currently in the session-fallback set?
pub fn is_session_fallback(provider: &str) -> bool {
    let guard = SESSION_FALLBACK_PROVIDERS
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    guard
        .as_ref()
        .map(|s| s.contains(provider))
        .unwrap_or(false)
}

/// Clear the entire session-fallback set.
///
/// Test-support only — production never calls this (the set is meant to live
/// for the whole app session). It is a plain `pub fn` rather than
/// `#[cfg(test)]` so the VAL-031 integration test crate can reset state
/// between cases; clearing an in-memory `HashSet` has no production effect.
pub fn clear_session_fallback() {
    let mut guard = SESSION_FALLBACK_PROVIDERS
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    *guard = None;
}

/// Old app identifier (before Tauri config rename)
const OLD_APP_ID: &str = "me.siddharthsharma.orion-butler";

/// Get the path to the device ID file
/// Uses standard app data locations based on platform
fn get_device_id_path() -> Option<std::path::PathBuf> {
    let app_data_dir = dirs::data_dir().map(|p| p.join("com.orionagent.app"));
    app_data_dir.map(|dir| dir.join(DEVICE_ID_FILENAME))
}

/// Migrate device ID from old app identifier path to new one.
/// Preserves subscription linkage by carrying the old device_id forward.
///
/// Cases:
///   old exists, new doesn't → copy old to new (standard migration)
///   both exist, different IDs → overwrite new with old (subscription lives on old)
///   only new exists → no-op (fresh install after identifier change)
///   neither exists → no-op (truly new install)
fn migrate_device_id_if_needed() {
    let old_path = dirs::data_dir().map(|p| p.join(OLD_APP_ID).join(DEVICE_ID_FILENAME));
    let new_path = get_device_id_path();

    if let (Some(old), Some(new)) = (old_path, new_path) {
        if !old.exists() {
            return; // No old ID to migrate
        }

        let old_id = match fs::read_to_string(&old) {
            Ok(content) if !content.trim().is_empty() => content.trim().to_string(),
            _ => return, // Old file unreadable or empty
        };

        // Check if new path already has the same ID (already migrated)
        if new.exists() {
            if let Ok(new_content) = fs::read_to_string(&new) {
                if new_content.trim() == old_id {
                    return; // Already migrated
                }
                // Different IDs — overwrite with old (has the subscription)
                eprintln!(
                    "[sidecar] Device ID conflict: old={} new={} — using old (has subscription)",
                    &old_id[..8],
                    &new_content.trim()[..8.min(new_content.trim().len())]
                );
            }
        }

        // Ensure parent directory exists
        if let Some(parent) = new.parent() {
            let _ = fs::create_dir_all(parent);
        }
        match fs::write(&new, &old_id) {
            Ok(_) => eprintln!("[sidecar] Migrated device ID from {:?} to {:?}", old, new),
            Err(e) => eprintln!("[sidecar] Warning: device ID migration failed: {}", e),
        }
    }
}

/// Process-lifetime cache for the device ID.
/// Uses std::sync::Mutex (not tokio) since get_or_create_device_id is sync.
static DEVICE_ID_CACHE: StdMutex<Option<String>> = StdMutex::new(None);

/// Read or create device ID for proxy authentication.
/// Returns the cached device ID, reading from disk only on first call.
pub(crate) fn get_or_create_device_id() -> String {
    let mut guard = DEVICE_ID_CACHE.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(ref id) = *guard {
        return id.clone();
    }
    let id = get_or_create_device_id_inner();
    *guard = Some(id.clone());
    id
}

/// Clear the cached device ID. Called after `reset_device_id` writes a new ID to disk.
/// Next call to `get_or_create_device_id()` will re-read from disk.
pub(crate) fn clear_device_id_cache() {
    let mut guard = DEVICE_ID_CACHE.lock().unwrap_or_else(|p| p.into_inner());
    *guard = None;
}

/// Inner implementation — called once per cache lifetime (once at startup,
/// again after reset_device_id clears the cache).
fn get_or_create_device_id_inner() -> String {
    migrate_device_id_if_needed();

    // Try to read existing device ID
    if let Some(device_id_path) = get_device_id_path() {
        if device_id_path.exists() {
            if let Ok(content) = fs::read_to_string(&device_id_path) {
                let trimmed = content.trim();
                if !trimmed.is_empty() {
                    eprintln!(
                        "[sidecar] Device ID loaded: {}...",
                        &trimmed[..8.min(trimmed.len())]
                    );
                    return trimmed.to_string();
                }
            }
        }

        // Generate new device ID
        let new_id = Uuid::new_v4().to_string();

        // Try to create directory and save
        if let Some(parent) = device_id_path.parent() {
            if !parent.exists() {
                let _ = fs::create_dir_all(parent);
            }
        }

        if let Err(e) = fs::write(&device_id_path, &new_id) {
            eprintln!("[sidecar] Warning: Could not persist device ID: {}", e);
        } else {
            eprintln!("[sidecar] Generated new device ID: {}...", &new_id[..8]);
        }

        return new_id;
    }

    // Fallback: ephemeral device ID
    let ephemeral_id = Uuid::new_v4().to_string();
    eprintln!("[sidecar] Using ephemeral device ID (could not determine app data dir)");
    ephemeral_id
}

/// Determine SDK authentication configuration.
///
/// Precedence (VAL-011):
/// 1. **Anthropic BYOK** — when `credential_source[anthropic] = byok` and the
///    keychain holds a key, return [`SdkAuthConfig::DirectApi`] so the SDK
///    talks straight to the Anthropic API and the Worker proxy is unreachable.
/// 2. **Proxy** — `ORION_PROXY_URL` env var set, or no `ANTHROPIC_API_KEY` →
///    proxy mode (default production behavior).
/// 3. **DirectApi (legacy)** — `ANTHROPIC_API_KEY` env var set (local dev).
///
/// The BYOK snapshot is resolved from the live DB + keychain. When the user is
/// not signed in (no Firebase UID) or no BYOK key exists, the keychain read
/// yields nothing and the function falls through to the proxy/legacy paths.
pub(crate) fn get_sdk_auth_config() -> Result<SdkAuthConfig, String> {
    // (1) Anthropic BYOK takes precedence over everything: a user-supplied
    // key means we bypass the Worker proxy entirely.
    let snapshot = resolve_snapshot_from_db_path(resolve_db_path().as_deref());
    if let Some(byok_key) = snapshot.anthropic {
        eprintln!("[sidecar] Anthropic BYOK key detected — using direct Anthropic API");
        return Ok(SdkAuthConfig::DirectApi { api_key: byok_key });
    }

    // (2) Optional self-hosted proxy mode: only enabled when ORION_PROXY_URL is explicitly set
    let proxy_url = std::env::var("ORION_PROXY_URL")
        .ok()
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty());

    if let Some(url) = proxy_url {
        let device_id = get_or_create_device_id();
        eprintln!("[sidecar] Custom proxy mode enabled: {}", url);
        return Ok(SdkAuthConfig::Proxy {
            base_url: url,
            device_id,
        });
    }

    // (3) Default standalone / local-first direct API mode (BYOK / OAuth / Ollama)
    let api_key = std::env::var("ANTHROPIC_API_KEY")
        .ok()
        .filter(|k| !k.is_empty())
        .unwrap_or_default();

    Ok(SdkAuthConfig::DirectApi { api_key })
}

/// Fetch config from proxy /config endpoint.
/// Returns the full ProxyConfigResponse (Langfuse, Exa, Firecrawl, operational flags).
pub(crate) async fn fetch_proxy_config(
    base_url: &str,
    device_id: &str,
) -> Option<ProxyConfigResponse> {
    let config_url = format!("{}/config", base_url.trim_end_matches('/'));

    eprintln!("[sidecar] Fetching config from proxy: {}", config_url);

    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("[sidecar] Failed to create HTTP client: {}", e);
            return None;
        }
    };

    let response = match client
        .get(&config_url)
        .header("Authorization", format!("Bearer {}", device_id))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[sidecar] Failed to fetch config from proxy: {}", e);
            return None;
        }
    };

    if !response.status().is_success() {
        eprintln!(
            "[sidecar] Proxy config request failed: {}",
            response.status()
        );
        return None;
    }

    let mut raw = match response.json::<serde_json::Value>().await {
        Ok(value) => value,
        Err(error) => {
            eprintln!("[sidecar] Failed to parse proxy config JSON: {error}");
            return None;
        }
    };
    // A non-string, non-null field is nonempty and must block local fallback.
    if let Some(keys) = raw
        .get_mut("piProviderKeys")
        .and_then(|value| value.as_object_mut())
    {
        for field in ["vercel-ai-gateway", "azure-openai"] {
            if keys
                .get(field)
                .is_some_and(|value| !value.is_null() && !value.is_string())
            {
                keys.insert(
                    field.to_string(),
                    serde_json::Value::String("\u{00a0}".to_string()),
                );
            }
        }
    }
    match serde_json::from_value::<ProxyConfigResponse>(raw) {
        Ok(config) => {
            // Log what we received
            if config.langfuse.as_ref().is_some_and(|lf| {
                lf.public_key.as_ref().is_some_and(|k| !k.is_empty())
                    && lf.secret_key.as_ref().is_some_and(|k| !k.is_empty())
            }) {
                eprintln!("[sidecar] Langfuse config received from proxy");
            }
            if config
                .exa
                .as_ref()
                .is_some_and(|e| e.api_key.as_ref().is_some_and(|k| !k.is_empty()))
            {
                eprintln!("[sidecar] Exa API key received from proxy");
            }
            if config
                .firecrawl
                .as_ref()
                .is_some_and(|f| f.api_key.as_ref().is_some_and(|k| !k.is_empty()))
            {
                eprintln!("[sidecar] Firecrawl API key received from proxy");
            }
            Some(config)
        }
        Err(e) => {
            eprintln!("[sidecar] Failed to parse proxy config: {}", e);
            None
        }
    }
}

/// Resolve the Orion project root directory.
/// In Tauri dev, `current_dir()` = `src-tauri/`. The sidecar needs the actual project
/// root to find `prompts/` (including `prompts/settings.json`), etc.
/// Prod: exe Resources/. Dev: CARGO_MANIFEST_DIR parent. Fallback: cwd.
pub(crate) fn resolve_project_root() -> Result<std::path::PathBuf, String> {
    let development_resource_authority = current_executable_uses_development_resource_authority();
    let resources = if development_resource_authority {
        None
    } else {
        resolve_resources_dir()
    };
    let development = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent();
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let (root, source) = select_project_root(
        resources.as_deref(),
        development,
        &cwd,
        requires_packaged_resource_authority(development_resource_authority),
    )?;
    match source {
        ProjectRootSource::BundledResources => {
            eprintln!("[sidecar] Project root (prod): {}", root.display())
        }
        ProjectRootSource::Development => {
            eprintln!("[sidecar] Project root (dev): {}", root.display())
        }
        ProjectRootSource::FallbackCurrentDirectory => {
            eprintln!("[sidecar] Project root (fallback cwd): {}", root.display())
        }
    }
    Ok(root)
}

/// Resolve the user's login-shell PATH (macOS/Linux only).
///
/// GUI-launched macOS apps do not inherit the user's shell PATH — brew/npm
/// installed CLIs (gemini, codex, qwen, ...) are invisible to `which` inside
/// the sidecar even when installed. The login shell is the source of truth
/// for those dirs (/opt/homebrew/bin, /usr/local/bin, ~/.local/bin, ...) —
/// we deliberately do NOT hardcode fallback dirs here.
///
/// Safety properties:
/// - Timeout-bounded (~3s): a hanging .zprofile must not block sidecar spawn.
///   Implemented as `spawn()` + a polling `try_wait()` loop with kill-on-timeout
///   (per env-var-forwarding.md, no silent indefinite blocking).
/// - Marker-guarded: shell profiles often print noise to stdout before the
///   `echo` runs; we scan for the `__ORION_PATH__` marker line.
/// - Cached in a `OnceLock` — the login shell runs once per app process.
/// - Returns `None` on Windows and on any failure; callers must treat `None`
///   as "behave exactly as before".
pub(crate) fn resolve_login_shell_path() -> Option<String> {
    #[cfg(unix)]
    {
        static LOGIN_SHELL_PATH: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
        LOGIN_SHELL_PATH
            .get_or_init(resolve_login_shell_path_uncached)
            .clone()
    }
    #[cfg(not(unix))]
    {
        None
    }
}

#[cfg(unix)]
fn resolve_login_shell_path_uncached() -> Option<String> {
    use std::io::Read;
    use std::process::Stdio;
    use std::time::{Duration, Instant};

    const MARKER: &str = "__ORION_PATH__";
    const TIMEOUT: Duration = Duration::from_secs(3);

    // $SHELL of the Rust process (the user's login shell), with platform fallbacks.
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "macos") {
                "/bin/zsh".to_string()
            } else {
                "/bin/bash".to_string()
            }
        });

    let shell = std::path::PathBuf::from(shell).canonicalize().ok()?;
    if !shell.is_file() {
        return None;
    }
    let mut discovery = zero_grant_discovery_command(&shell);
    let spawned = discovery
        .args(["-c", "echo __ORION_PATH__$PATH"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();

    let mut child = match spawned {
        Ok(c) => c,
        Err(e) => {
            eprintln!(
                "[sidecar] login-shell PATH probe: failed to spawn {}: {}",
                shell.display(),
                e
            );
            return None;
        }
    };

    // Poll try_wait() with a hard deadline — kill the shell if it hangs.
    // NOTE: stdout is read after exit; the PATH echo is tiny (well under the
    // 64KB pipe buffer). A profile that floods stdout would block the child
    // on write and hit the timeout path below — acceptable: we return None.
    let deadline = Instant::now() + TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    eprintln!(
                        "[sidecar] login-shell PATH probe: {} exited with {} (continuing to parse output)",
                        shell.display(), status
                    );
                }
                break;
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    eprintln!(
                        "[sidecar] login-shell PATH probe: {} timed out after {:?} — killing",
                        shell.display(),
                        TIMEOUT
                    );
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                eprintln!("[sidecar] login-shell PATH probe: try_wait failed: {}", e);
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }

    let mut stdout = String::new();
    if let Some(mut out) = child.stdout.take() {
        if out.read_to_string(&mut stdout).is_err() {
            return None;
        }
    }

    // Scan for the marker line (last occurrence wins — profile noise may
    // coincidentally precede it). Take everything after the marker.
    let path = stdout
        .lines()
        .rev()
        .find_map(|line| {
            line.find(MARKER)
                .map(|idx| line[idx + MARKER.len()..].trim().to_string())
        })
        .filter(|p| !p.is_empty());

    match &path {
        Some(p) => eprintln!(
            "[sidecar] login-shell PATH resolved via {} ({} entries)",
            shell.display(),
            p.split(':').count()
        ),
        None => eprintln!(
            "[sidecar] login-shell PATH probe: marker not found in {} output",
            shell.display()
        ),
    }
    path
}

/// Merge the login-shell PATH into the Orion-assembled PATH.
///
/// Pure apart from filesystem canonicalization (testable): APPENDS valid,
/// canonical login-shell directories that are not already present in
/// `orion_path`, preserving their order. Orion-managed dirs
/// (bundled node, sidecar bin, tools dir, ...) stay FIRST so bundled binaries
/// always win. `login_path = None` returns `orion_path` unchanged (exact
/// pre-existing behavior).
pub(crate) fn merge_login_shell_path(orion_path: &str, login_path: Option<&str>) -> String {
    let Some(login_path) = login_path else {
        return orion_path.to_string();
    };
    let sep = if cfg!(windows) { ';' } else { ':' };
    let mut seen: HashSet<String> = orion_path
        .split(sep)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .collect();
    let mut merged = orion_path.to_string();
    for entry in login_path.split(sep) {
        let entry_path = std::path::Path::new(entry);
        if entry.is_empty() || !entry_path.is_absolute() {
            continue;
        }
        let Ok(canonical) = entry_path.canonicalize() else {
            continue;
        };
        if !canonical.is_dir() {
            continue;
        }
        let canonical = canonical.to_string_lossy().into_owned();
        if !seen.insert(canonical.clone()) {
            continue;
        }
        if !merged.is_empty() {
            merged.push(sep);
        }
        merged.push_str(&canonical);
    }
    merged
}

/// Populate a scratch command from the legacy sources. The public launcher API
/// below reclassifies this candidate against the frozen closed manifest.
fn populate_sidecar_env_candidate(
    cmd: &mut Command,
    auth_config: &SdkAuthConfig,
    proxy_config: Option<&ProxyConfigResponse>,
    db_path: Option<&str>,
) -> Result<&'static str, String> {
    let local_google = std::env::var("GEMINI_API_KEY").ok();
    let google_selected_source;
    // Strip Claude Code env vars that leak from the developer's terminal.
    // When tauri:dev runs inside a Claude Code session, these vars cause the
    // CLI subprocess to misbehave or refuse to start.
    cmd.env_remove("CLAUDECODE"); // Nest detection → instant exit
    cmd.env_remove("CLAUDE_CODE_ENTRYPOINT"); // "cli" prevents SDK mode
    cmd.env_remove("CLAUDE_CODE_SSE_PORT"); // Wrong SSE server connection

    // IMPL-001 (WFS-bg-services-consolidation-2026-05-01): Forward the Tauri
    // parent PID so the sidecar can self-terminate via parent-watch.mjs when
    // the parent crashes / is SIGKILLed / dev-restart bypasses graceful exit.
    // 8 leaked sidecars (PPID=1) confirmed on 2026-05-01 — Tauri's
    // RunEvent::ExitRequested + tokio kill_on_drop both fail on non-graceful
    // exit. This is the OS-level safety net (C2 in plan).
    //
    // Centralization NOTE: configure_sidecar_env is the ONE point shared by
    // all 4 spawn sites (manager.rs, bot_service.rs, cron_service.rs,
    // registry/lifecycle.rs) so adding the env var here lands at every site.
    cmd.env("ORION_PARENT_PID", std::process::id().to_string());
    cmd.env("ORION_DEV", if cfg!(debug_assertions) { "1" } else { "0" });

    // VAL-011: Resolve the BYOK credential snapshot once. This drives both the
    // Anthropic DirectApi env injection below and per-provider Pi key
    // injection further down. Resolved from db_path so the 4 spawn sites need
    // no signature change — a sync keyring read in the Rust process is fine.
    let snapshot = resolve_snapshot_from_db_path(db_path);

    match auth_config {
        SdkAuthConfig::DirectApi { api_key } => {
            // Direct mode: pass API key directly when present. When empty
            // (local-first mode using OAuth, Ollama, or non-Anthropic BYOK),
            // do not inject an empty ANTHROPIC_API_KEY. Always strip proxy vars.
            if !api_key.is_empty() {
                cmd.env("ANTHROPIC_API_KEY", api_key);
            } else {
                cmd.env_remove("ANTHROPIC_API_KEY");
            }
            cmd.env_remove("ANTHROPIC_BASE_URL");
            cmd.env_remove("ANTHROPIC_AUTH_TOKEN");
            if snapshot.anthropic.is_some() {
                eprintln!("[sidecar] Anthropic BYOK: direct API key injected, proxy vars removed");
            } else if !api_key.is_empty() {
                eprintln!("[sidecar] Using direct Anthropic API key from environment");
            } else {
                eprintln!("[sidecar] Standalone local mode (BYOK / OAuth / Ollama)");
            }
        }
        SdkAuthConfig::Proxy {
            base_url,
            device_id,
        } => {
            // Proxy mode: ANTHROPIC_BASE_URL and ANTHROPIC_AUTH_TOKEN are the
            // Orion-Credits Anthropic transport pair. The Pi engine's internal
            // `orion-anthropic` provider (registerOrionAnthropicProvider in
            // pi-model-registry.mjs) reads this pair to register the
            // Worker-proxied bare-claude transport. The Worker authenticates via
            // the Authorization header (Bearer <device_id>) built from
            // ANTHROPIC_AUTH_TOKEN.
            //
            // H5/VAL-010 (2026-05-19): Do NOT set a dummy ANTHROPIC_API_KEY.
            // The bundled SDK 0.2.76 cli.js `getAnthropicApiKeyWithSource`
            // (`s2()`) early-returns {source:"ANTHROPIC_API_KEY"} in headless
            // mode whenever ANTHROPIC_API_KEY is set — short-circuiting
            // OAuth/BYOK credential resolution. A dummy key actively blocks
            // the BYOK path. ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN alone
            // are the complete proxy-mode pair.
            cmd.env("ANTHROPIC_BASE_URL", base_url);
            cmd.env("ANTHROPIC_AUTH_TOKEN", device_id);
            eprintln!(
                "[sidecar] Using proxy mode: {} (device: {}...)",
                base_url,
                &device_id[..8.min(device_id.len())]
            );
        }
    }

    // Extract sub-configs from the full proxy response
    let langfuse_config = proxy_config.and_then(|pc| pc.langfuse.as_ref());

    // Langfuse observability (optional)
    // Priority: 1. Proxy config, 2. Local env vars, 3. Disabled
    if let Some(lf) = langfuse_config {
        // Use config from proxy (preferred - secrets stay in Cloudflare)
        if let Some(pk) = &lf.public_key {
            cmd.env("LANGFUSE_PUBLIC_KEY", pk);
        }
        if let Some(sk) = &lf.secret_key {
            cmd.env("LANGFUSE_SECRET_KEY", sk);
        }
        cmd.env(
            "LANGFUSE_BASE_URL",
            lf.base_url
                .as_deref()
                .or(std::env::var("LANGFUSE_BASE_URL").ok().as_deref())
                .unwrap_or("https://us.cloud.langfuse.com"),
        );
        // Production masking: when keys come from proxy, mask all conversation content.
        // Allow local .env override (LANGFUSE_MASK_CONTENT=false) for dev eval pipelines.
        // LANGFUSE_MASK_LEVEL takes precedence if set; otherwise default to 'full' for proxy keys.
        cmd.env(
            "LANGFUSE_MASK_CONTENT",
            std::env::var("LANGFUSE_MASK_CONTENT").unwrap_or_else(|_| "true".to_string()),
        );
        cmd.env(
            "LANGFUSE_MASK_LEVEL",
            std::env::var("LANGFUSE_MASK_LEVEL").unwrap_or_else(|_| "full".to_string()),
        );
        eprintln!(
            "[sidecar] Langfuse configured from proxy (content masking enabled, level: full)"
        );
    } else {
        // Fallback to local env vars (Tiger-1 mitigation)
        if let Ok(key) = std::env::var("LANGFUSE_PUBLIC_KEY") {
            cmd.env("LANGFUSE_PUBLIC_KEY", key);
        }
        if let Ok(key) = std::env::var("LANGFUSE_SECRET_KEY") {
            cmd.env("LANGFUSE_SECRET_KEY", key);
        }
        cmd.env(
            "LANGFUSE_BASE_URL",
            std::env::var("LANGFUSE_BASE_URL")
                .unwrap_or_else(|_| "https://us.cloud.langfuse.com".to_string()),
        );
        // Local env keys default to no masking; allow explicit override.
        cmd.env(
            "LANGFUSE_MASK_LEVEL",
            std::env::var("LANGFUSE_MASK_LEVEL").unwrap_or_else(|_| "none".to_string()),
        );
    }

    // Project root for sidecar to find prompts/ (including prompts/settings.json), etc.
    // In Tauri dev, cwd = src-tauri/ — resolve_project_root() finds the actual root.
    let project_root = resolve_project_root()?;
    cmd.env("CLAUDE_PROJECT_DIR", &project_root);

    // Derive the sidecar directory from the same bounded entry resolution used
    // to spawn Node. Never re-probe a second layout with a symlink-following
    // `exists()` check after the runtime root has been selected.
    let sidecar_entry = resolve_sidecar_entry(&project_root)?;
    let sidecar_dir = sidecar_entry
        .parent()
        .ok_or_else(|| "Resolved sidecar entry has no parent directory".to_string())?
        .to_path_buf();
    cmd.env("ORION_SIDECAR_DIR", &sidecar_dir);
    eprintln!("[sidecar] Sidecar dir: {}", sidecar_dir.display());

    // CCW assets directory: bundled templates, schemas, protocols
    let assets_dir = sidecar_dir.join("ccw").join("assets").join("ccw-config");
    if !assets_dir.is_dir() || !path_resolves_within(&project_root, &assets_dir) {
        return Err(format!(
            "CCW assets directory is missing or escapes the selected runtime root: {}",
            assets_dir.display(),
        ));
    }
    cmd.env("ORION_ASSETS_DIR", &assets_dir);
    eprintln!("[sidecar] Assets dir: {}", assets_dir.display());

    // The credential snapshot may read this exact publication-derived path,
    // but ORION_DB_PATH itself is staged once by `stage_host_birth_env` below.

    // DEVICE_ID for proxy auth — always forwarded (media proxy, future services)
    let device_id = get_or_create_device_id();
    cmd.env("DEVICE_ID", &device_id);
    eprintln!(
        "[sidecar] Device ID: {}...",
        &device_id[..8.min(device_id.len())]
    );

    // L1: Forward Firebase user identity to sidecar
    if let Some(uid) = crate::commands::auth::get_firebase_uid() {
        cmd.env("FIREBASE_UID", &uid);
        eprintln!("[sidecar] Firebase UID: {}...", &uid[..8.min(uid.len())]);

        // L1: Forward resolved vault root to sidecar.
        // The sidecar reads ORION_VAULT_ROOT in lib/paths.mjs to resolve all PARA paths.
        // This avoids the sidecar needing to reconstruct the vault path from FIREBASE_UID.
        if let Some(vault_root) = crate::vault::paths::get_active_orion_home(Some(&uid)) {
            let vault_root_str = vault_root.to_string_lossy().to_string();
            cmd.env("ORION_VAULT_ROOT", &vault_root_str);
            eprintln!("[sidecar] Vault root: {}", vault_root_str);
        }
    }
    if let Some(email) = crate::commands::auth::get_firebase_email() {
        cmd.env("FIREBASE_EMAIL", &email);
        eprintln!("[sidecar] Firebase email: {}", email);
    }

    // User skills directory: where customer-created skills are stored.
    // NOT stripped by env isolation — skill-generator skills need this path.
    // Derives from vault root (signed-in) or falls back to ~/Orion/ (legacy).
    {
        let skills_base = crate::commands::auth::get_firebase_uid()
            .and_then(|uid| crate::vault::paths::get_active_orion_home(Some(&uid)))
            .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join("Orion"));
        let user_skills_dir = skills_base.join(".orion").join("skills");
        cmd.env(
            "ORION_USER_SKILLS_DIR",
            user_skills_dir.to_string_lossy().to_string(),
        );
    }

    // Forward optional custom proxy URL only when explicitly configured
    if let Ok(proxy_url) = std::env::var("ORION_PROXY_URL") {
        let trimmed = proxy_url.trim();
        if !trimmed.is_empty() {
            cmd.env("ORION_PROXY_URL", trimmed);
            eprintln!("[sidecar] Custom Proxy URL: {}", trimmed);
        }
    }

    // Media Tools: Direct API keys (dev fallback — prefer ORION_PROXY_URL for production)
    if let Ok(key) = std::env::var("MUAPI_API_KEY") {
        cmd.env("MUAPI_API_KEY", key);
        eprintln!(
            "[sidecar] muapi.ai API configured (direct — prefer ORION_PROXY_URL for production)"
        );
    }

    // Pi AI multi-model provider keys (IMPL-004)
    // Priority (VAL-011): 1. BYOK keychain key, 2. Proxy config pool key,
    //                     3. Local env var (dev fallback)
    // Pi CLI reads these as OPENAI_API_KEY, GROQ_API_KEY, etc. from process.env.
    // When a provider is BYOK, the pool key is NOT forwarded and any leaked
    // pool value is env_remove'd so billing routes to the user's own key.
    {
        let pi_keys = proxy_config.and_then(|pc| pc.pi_provider_keys.as_ref());
        let mut pi_key_count = 0u8;
        // Forward each provider key: prefer proxy config, fall back to local env var.
        // `byok` is true when the provider is in BYOK mode with a stored key.
        for (env_name, proxy_val, byok) in [
            (
                "OPENAI_API_KEY",
                pi_keys.and_then(|k| k.openai.as_ref()),
                snapshot.pi_key("openai"),
            ),
            (
                "GROQ_API_KEY",
                pi_keys.and_then(|k| k.groq.as_ref()),
                snapshot.pi_key("groq"),
            ),
            (
                "XAI_API_KEY",
                pi_keys.and_then(|k| k.xai.as_ref()),
                snapshot.pi_key("xai"),
            ),
            (
                "OPENROUTER_API_KEY",
                pi_keys.and_then(|k| k.openrouter.as_ref()),
                snapshot.pi_key("openrouter"),
            ),
            (
                "MISTRAL_API_KEY",
                pi_keys.and_then(|k| k.mistral.as_ref()),
                snapshot.pi_key("mistral"),
            ),
            (
                "CEREBRAS_API_KEY",
                pi_keys.and_then(|k| k.cerebras.as_ref()),
                snapshot.pi_key("cerebras"),
            ),
            (
                "DEEPSEEK_API_KEY",
                pi_keys.and_then(|k| k.deepseek.as_ref()),
                snapshot.pi_key("deepseek"),
            ),
            (
                "MINIMAX_API_KEY",
                pi_keys.and_then(|k| k.minimax.as_ref()),
                None,
            ),
            ("ZAI_API_KEY", pi_keys.and_then(|k| k.zai.as_ref()), None),
        ] {
            if let Some(byok_key) = byok {
                // BYOK: inject the user's own key; drop any pool key for this
                // provider so the Worker proxy cannot be used / billed.
                cmd.env(env_name, byok_key);
                pi_key_count += 1;
            } else if let Some(key) = proxy_val.filter(|k| !k.is_empty()) {
                cmd.env(env_name, key);
                pi_key_count += 1;
            } else if let Ok(key) = std::env::var(env_name) {
                cmd.env(env_name, key);
            }
        }
        // One Google Gemini selection and one emission shared by Pi + media.
        // A configured invalid higher-priority candidate blocks downgrade.
        let (google, google_source) = if let Some(key) = snapshot.pi_key("google") {
            (
                validate_opaque_provider_key(key).then_some(key),
                "google_pi_byok",
            )
        } else if let Some(key) = pi_keys.and_then(|keys| keys.gemini.as_ref()) {
            (
                validate_opaque_provider_key(key).then_some(key.as_str()),
                "google_pi_proxy_pool",
            )
        } else {
            (
                local_google
                    .as_deref()
                    .filter(|key| validate_opaque_provider_key(key)),
                "validated_local_development",
            )
        };
        if let Some(key) = google {
            cmd.env("GEMINI_API_KEY", key);
        }
        if google.is_none() {
            google_selected_source = "unavailable";
        } else {
            google_selected_source = google_source;
        }
        if pi_key_count > 0 {
            eprintln!(
                "[sidecar] Pi provider keys configured: {} providers",
                pi_key_count
            );
        }
    }

    // VAL-011: ORION_PI_BYOK — comma-separated list of Pi provider slugs in
    // BYOK mode (e.g. "openrouter,google"). Worker M1-E's reportPiUsage reads
    // this to skip billing for user-owned keys. Anthropic is NOT a Pi provider
    // and is never included. Only set when at least one Pi provider is BYOK.
    let pi_byok_slugs = snapshot.pi_byok_slugs();
    if !pi_byok_slugs.is_empty() {
        cmd.env("ORION_PI_BYOK", &pi_byok_slugs);
        eprintln!(
            "[sidecar] Pi BYOK providers (billing skipped): {}",
            pi_byok_slugs
        );
    }

    // Phase 2 Pi proxy (PLAN-billing-enforcement-hardening §7 2.2/2.6):
    // comma-separated pooled provider slugs whose Pi traffic must route
    // through the Worker /pi/:provider proxy. The sidecar's Pi model registry
    // (engine/pi-proxy-config.mjs) reads this to override each provider's
    // baseUrl + swap the pooled key for the device identity. BYOK providers
    // are excluded sidecar-side (E3) even if listed here. Read once at spawn;
    // KV pi_proxy_v1 flips take effect on next app launch.
    if let Some(pi_proxy) = proxy_config.and_then(|pc| pc.pi_proxy_providers.as_ref()) {
        let slugs: Vec<&str> = pi_proxy
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if !slugs.is_empty() {
            let joined = slugs.join(",");
            cmd.env("ORION_PI_PROXY_PROVIDERS", &joined);
            eprintln!("[sidecar] Pi proxy providers (Worker-metered): {}", joined);
        }
    }

    // G1: per-connector BYO keys → ORION_CONNECTOR_<SLUG>. The sidecar's
    // mcp-loader expands `${ORION_CONNECTOR_<SLUG>}` in a server's headers/env at
    // connect time, so the loader itself needs no change — getting the key into
    // the child's process.env is the whole fix. Env is frozen at spawn, so a
    // newly-set connector key takes effect on the next sidecar (re)launch;
    // `connector_credentials_set` cold-restarts to make that prompt (VAL-012 style).
    if !snapshot.connectors.is_empty() {
        forward_connector_keys(cmd, &snapshot.connectors);
        eprintln!(
            "[sidecar] Connector keys configured: {}",
            snapshot.connectors.len()
        );
    }

    // Ollama local models — read from user preferences at launch time.
    // Set on next sidecar spawn after user enables in settings (not hot-reloaded).
    // The Pi model registry picks up OLLAMA_ENABLED=true to register the Ollama
    // provider, and OLLAMA_BASE_URL overrides the default http://localhost:11434.
    if let Ok(enabled) = std::env::var("OLLAMA_ENABLED") {
        cmd.env("OLLAMA_ENABLED", &enabled);
        eprintln!("[sidecar] Ollama enabled: {}", enabled);
    }
    if let Ok(url) = std::env::var("OLLAMA_BASE_URL") {
        cmd.env("OLLAMA_BASE_URL", &url);
        eprintln!("[sidecar] Ollama endpoint: {}", url);
    }

    // Web search enhancement: Exa + Firecrawl API keys
    // Priority: 1. Proxy config (preferred), 2. Local env vars (dev fallback)
    if let Some(key) = proxy_config
        .and_then(|pc| pc.exa.as_ref())
        .and_then(|e| e.api_key.as_ref())
        .filter(|k| !k.is_empty())
    {
        cmd.env("EXA_API_KEY", key);
        eprintln!("[sidecar] Exa API key configured from proxy");
    } else if let Ok(key) = std::env::var("EXA_API_KEY") {
        cmd.env("EXA_API_KEY", key);
        eprintln!("[sidecar] Exa API key configured (local env fallback)");
    }
    if let Some(key) = proxy_config
        .and_then(|pc| pc.firecrawl.as_ref())
        .and_then(|f| f.api_key.as_ref())
        .filter(|k| !k.is_empty())
    {
        cmd.env("FIRECRAWL_API_KEY", key);
        eprintln!("[sidecar] Firecrawl API key configured from proxy");
    } else if let Ok(key) = std::env::var("FIRECRAWL_API_KEY") {
        cmd.env("FIRECRAWL_API_KEY", key);
        eprintln!("[sidecar] Firecrawl API key configured (local env fallback)");
    }

    // File Checkpointing: Enable SDK file tracking for rewind capability
    // See: https://platform.claude.com/docs/en/agent-sdk/file-checkpointing
    cmd.env("CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "1");
    eprintln!("[sidecar] File checkpointing enabled");

    // ── Python Runtime: uv binary detection + isolation env vars ──
    // uv enables Python script execution for skills, cron, hooks, and ad-hoc use.
    // uv is downloaded on first use by the SKILL.md bootstrap check (not by Rust).
    // Here we just detect if it's already available and set isolation env vars.
    let app_data = dirs::data_dir()
        .unwrap_or_else(|| std::env::temp_dir())
        .join("com.orionagent.app");

    // Pre-create app data subdirectories so uv/python don't fail on first use.
    // mkdir_all is idempotent — safe to call every launch.
    for subdir in &[
        "bin",
        "uv-cache",
        "python",
        "fastembed",
        "sdk-sessions",
        "context",
        "runtime",
        "skill-venvs",
        "skill-node",
        "tools",
    ] {
        let dir = app_data.join(subdir);
        if let Err(e) = std::fs::create_dir_all(&dir) {
            eprintln!(
                "[sidecar] Warning: failed to create {}: {}",
                dir.display(),
                e
            );
        }
    }

    // Explicit app data dir env var — handler.mjs uses this instead of deriving from UV_CACHE_DIR
    cmd.env("ORION_APP_DATA_DIR", &app_data);

    // Skill venv isolation: redirect UV_PROJECT_ENVIRONMENT to writable app data
    // so skill venvs don't pollute source tree or fail on read-only bundle paths.
    cmd.env("ORION_SKILL_VENVS_DIR", app_data.join("skill-venvs"));
    // Node.js skill packages: persistent, writable location for npm packages
    cmd.env("ORION_SKILL_NODE_DIR", app_data.join("skill-node"));

    // Check for uv: 1) App data (installed by bootstrap), 2) System PATH
    let uv_bin_dir = app_data.join("bin");
    let uv_binary_name = if cfg!(windows) { "uv.exe" } else { "uv" };
    let uv_app_path = uv_bin_dir.join(uv_binary_name);

    let uv_found = if uv_app_path.exists() {
        cmd.env("ORION_UV_PATH", &uv_app_path);
        if let Some(dir) = uv_app_path.parent() {
            let current_path = std::env::var("PATH").unwrap_or_default();
            let sep = if cfg!(windows) { ";" } else { ":" };
            cmd.env("PATH", format!("{}{}{}", dir.display(), sep, current_path));
        }
        eprintln!("[sidecar] uv found: {}", uv_app_path.display());
        true
    } else {
        if let Some(path) = resolve_executable_from_parent_path(uv_binary_name) {
            cmd.env("ORION_UV_PATH", &path);
            eprintln!("[sidecar] uv found on system PATH: {}", path.display());
            true
        } else {
            false
        }
    };

    if !uv_found {
        eprintln!("[sidecar] uv not available — Python skills will bootstrap on first use");
    }

    // Full uv isolation: 6 env vars (always set, even if uv not found yet — they'll
    // apply when the SKILL.md bootstrap installs uv and runs scripts)
    cmd.env("UV_PYTHON_INSTALL_DIR", app_data.join("python"));
    cmd.env("UV_CACHE_DIR", app_data.join("uv-cache"));
    cmd.env("UV_PYTHON_PREFERENCE", "only-managed");
    cmd.env("UV_PYTHON_DOWNLOADS", "automatic");
    cmd.env("UV_NO_CONFIG", "1"); // Prevents user's uv.toml from leaking
    cmd.env("UV_LINK_MODE", "copy"); // Avoid hardlink issues across volumes

    // Fastembed uses CWD-relative .fastembed_cache/ by default.
    // In packaged apps CWD may not be writable — pin to app data dir.
    cmd.env("FASTEMBED_CACHE_DIR", app_data.join("fastembed"));

    // Agent-browser binary path (optional — browser automation)
    if let Some(ab_path) = resolve_agent_browser_binary() {
        cmd.env("AGENT_BROWSER_PATH", &ab_path);
    }

    // Prepend bundled Node.js bin dir, sidecar bin dir (for `orion` CLI), and
    // optionally agent-browser dir to PATH so SDK Bash tool subprocesses can find
    // the correct binaries. This must come AFTER the uv PATH setup — the last
    // cmd.env("PATH") wins, so we rebuild the full PATH here.
    if let Ok(node_binary) = resolve_node_binary() {
        cmd.env("ORION_NODE_BINARY", &node_binary);
        if let Some(node_bin_dir) = node_binary.parent() {
            let base_path = std::env::var("PATH").unwrap_or_default();
            let sep = if cfg!(windows) { ";" } else { ":" };
            let mut parts = vec![node_bin_dir.to_string_lossy().to_string()];
            // Include sidecar/bin/ so `orion` CLI wrapper is on PATH
            let sidecar_bin = sidecar_dir.join("bin");
            parts.push(sidecar_bin.to_string_lossy().to_string());
            // Re-include uv bin dir (cmd.env doesn't update std::env::var, so
            // the uv PATH prepend only set the child env which we're now
            // overwriting — must re-add it here)
            if uv_found && uv_app_path.parent().is_some() {
                parts.push(uv_app_path.parent().unwrap().to_string_lossy().to_string());
            }
            // Include agent-browser dir if available
            if let Some(ab_path) = resolve_agent_browser_binary() {
                if let Some(ab_dir) = ab_path.parent() {
                    let ab_dir_str = ab_dir.to_string_lossy().to_string();
                    if !parts.contains(&ab_dir_str) {
                        parts.push(ab_dir_str);
                    }
                }
            }
            // Include app_data/tools/ so installed CLI tools are on PATH
            let tools_dir = app_data.join("tools");
            parts.push(tools_dir.to_string_lossy().to_string());
            // Include the npm managed-prefix bin so npm-installed CLIs (Shopify
            // CLI, UCP CLI — install_method NpmPackage) run by bare name. The
            // bins land at {app_data}/cli-npm/node_modules/.bin/<binary>.
            let npm_bin_dir = app_data.join("cli-npm").join("node_modules").join(".bin");
            parts.push(npm_bin_dir.to_string_lossy().to_string());

            parts.push(base_path);
            // APPEND the user's login-shell PATH entries (deduped, order
            // preserved) so brew/npm-installed delegation CLIs are visible to
            // GUI-launched apps. Orion-managed dirs above remain FIRST so
            // bundled binaries always win. When the login shell can't be
            // probed (Windows / timeout / failure) this is a no-op.
            let login_path = resolve_login_shell_path();
            cmd.env(
                "PATH",
                merge_login_shell_path(&parts.join(sep), login_path.as_deref()),
            );
        }
    }
    Ok(google_selected_source)
}

pub(crate) fn configure_sidecar_env(
    cmd: &mut Command,
    role: HostLaunchRole,
    auth_config: &SdkAuthConfig,
    proxy_config: Option<&ProxyConfigResponse>,
    db_path: Option<&str>,
) -> Result<HostCredentialExecutionViewV1, String> {
    let active_database_publication = crate::db::get_active_database_publication()?;
    let published_path = active_database_publication.authority.database_path.as_str();
    if db_path.is_some_and(|legacy_path| legacy_path != published_path) {
        return Err("Host database path conflicts with active publication".to_string());
    }
    configure_sidecar_env_with_publication(
        cmd,
        role,
        auth_config,
        proxy_config,
        active_database_publication,
    )
}

fn configure_sidecar_env_with_publication(
    cmd: &mut Command,
    role: HostLaunchRole,
    auth_config: &SdkAuthConfig,
    proxy_config: Option<&ProxyConfigResponse>,
    active_database_publication: crate::db::ProfileDatabasePublicationV1,
) -> Result<HostCredentialExecutionViewV1, String> {
    let published_path = active_database_publication.authority.database_path.as_str();
    if matches!(
        &role,
        HostLaunchRole::Cron { db_path, .. } if db_path != published_path
    ) {
        return Err("Host database path conflicts with active publication".to_string());
    }
    let protocol_role = role.protocol_role();
    let local_vercel = std::env::var("AI_GATEWAY_API_KEY").ok();
    let local_azure_key = std::env::var("AZURE_OPENAI_API_KEY").ok();
    let local_azure_base_url = std::env::var("AZURE_OPENAI_BASE_URL").ok();
    let unsupported_azure_present = [
        "AZURE_OPENAI_RESOURCE_NAME",
        "AZURE_OPENAI_API_VERSION",
        "AZURE_OPENAI_DEPLOYMENT_NAME_MAP",
    ]
    .iter()
    .any(|key| std::env::var_os(key).is_some());

    let mut candidate = Command::new("orion-trusted-host-environment-view");
    let google_selected_source = populate_sidecar_env_candidate(
        &mut candidate,
        auth_config,
        proxy_config,
        Some(published_path),
    )?;
    for key in [
        "HOME",
        "USERPROFILE",
        "TMPDIR",
        "TEMP",
        "TMP",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "CODEX_HOME",
    ] {
        if let Some(value) = std::env::var_os(key) {
            candidate.env(key, value);
        }
    }
    for (key, value) in role.fields() {
        if matches!(
            key,
            "ORION_ACTIVE_DATABASE_PUBLICATION_V1"
                | "ORION_HOST_ROLE"
                | "ORION_PROCESS_GENERATION"
                | "ORION_DB_PATH"
        ) {
            return Err(format!(
                "host role attempted to override reserved birth field: {key}"
            ));
        }
        candidate.env(key, value);
    }

    let worker_keys = proxy_config.and_then(|config| config.pi_provider_keys.as_ref());
    match classify_worker_candidate(worker_keys.and_then(|keys| keys.vercel_ai_gateway.as_ref())) {
        WorkerCandidateClass::Valid => {
            candidate.env(
                "AI_GATEWAY_API_KEY",
                worker_keys
                    .and_then(|keys| keys.vercel_ai_gateway.as_ref())
                    .expect("validated Vercel candidate disappeared"),
            );
        }
        WorkerCandidateClass::Invalid => {
            candidate.env_remove("AI_GATEWAY_API_KEY");
        }
        WorkerCandidateClass::Absent => match local_vercel.as_deref() {
            Some(key) if validate_opaque_provider_key(key) => {
                candidate.env("AI_GATEWAY_API_KEY", key);
            }
            _ => {
                candidate.env_remove("AI_GATEWAY_API_KEY");
            }
        },
    }

    let azure_worker = worker_keys.and_then(|keys| keys.azure_openai.as_ref());
    if classify_worker_candidate(azure_worker) != WorkerCandidateClass::Absent {
        candidate.env_remove("AZURE_OPENAI_API_KEY");
        candidate.env_remove("AZURE_OPENAI_BASE_URL");
    } else if !unsupported_azure_present {
        match (local_azure_key.as_deref(), local_azure_base_url.as_deref()) {
            (Some(key), Some(base_url)) if validate_opaque_provider_key(key) => {
                if let Some(origin) = normalize_azure_openai_base_url(base_url) {
                    candidate.env("AZURE_OPENAI_API_KEY", key);
                    candidate.env("AZURE_OPENAI_BASE_URL", origin);
                } else {
                    candidate.env_remove("AZURE_OPENAI_API_KEY");
                    candidate.env_remove("AZURE_OPENAI_BASE_URL");
                }
            }
            _ => {
                candidate.env_remove("AZURE_OPENAI_API_KEY");
                candidate.env_remove("AZURE_OPENAI_BASE_URL");
            }
        }
    } else {
        candidate.env_remove("AZURE_OPENAI_API_KEY");
        candidate.env_remove("AZURE_OPENAI_BASE_URL");
    }

    // Spec 7 (C2/M14 — OQ2): allocate the host generation ONCE and thread it
    // to the child env; the execution view records the SAME value.
    let host_generation = next_host_generation()?;
    let birth =
        HostBirthSnapshotV1::new(active_database_publication, protocol_role, host_generation)?;
    stage_host_birth_env(&mut candidate, &birth);

    let mut fields = BTreeMap::new();
    for (key, value) in candidate.as_std().get_envs() {
        let key = key
            .to_str()
            .ok_or_else(|| "trusted host environment contains a non-UTF-8 key".to_string())?;
        let Some(value) = value else {
            continue;
        };
        if !is_manifest_host_field(key) {
            return Err(format!(
                "trusted host environment field is not in frozen manifest: {key}"
            ));
        }
        if fields
            .insert(key.to_string(), value.to_os_string())
            .is_some()
        {
            return Err(format!(
                "trusted host environment field classified more than once: {key}"
            ));
        }
    }
    let secret_keys = fields
        .keys()
        .filter(|key| SECRET_HOST_FIELDS.contains(&key.as_str()) || is_connector_host_field(key))
        .cloned()
        .collect();
    let mut selected_source_version_digests = BTreeMap::new();
    {
        use sha2::Digest;
        let material =
            format!("GoogleGeminiCredential:v1:{google_selected_source}:pi_google+media");
        selected_source_version_digests.insert(
            "GoogleGeminiCredential".to_string(),
            format!("{:x}", sha2::Sha256::digest(material.as_bytes())),
        );
    }
    let view = HostCredentialExecutionViewV1 {
        birth,
        fields,
        secret_keys,
        credential_classes: collect_credential_class_metadata(),
        selected_source_version_digests,
    };
    cmd.env_clear();
    cmd.envs(view.fields.iter().map(|(key, value)| (key, value)));
    Ok(view)
}

pub(crate) fn zero_grant_discovery_command(program: impl AsRef<OsStr>) -> std::process::Command {
    let mut command = std::process::Command::new(program);
    command.env_clear();
    command
}

pub(crate) fn isolate_host_process_group(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.as_std_mut().process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
}

#[cfg(unix)]
#[derive(Clone, Copy, PartialEq, Eq)]
enum HostProcessGroupState {
    Present,
    Absent,
}

#[cfg(unix)]
fn signal_host_process_group(pgid: i32, signal: i32) -> Result<HostProcessGroupState, String> {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    const ESRCH: i32 = 3;
    if unsafe { kill(-pgid, signal) } == 0 {
        return Ok(HostProcessGroupState::Present);
    }
    let error = std::io::Error::last_os_error();
    if error.raw_os_error() == Some(ESRCH) {
        Ok(HostProcessGroupState::Absent)
    } else {
        Err(format!("signal host process group {pgid}: {error}"))
    }
}

#[cfg(unix)]
async fn wait_for_host_process_group_absence(
    child: &mut tokio::process::Child,
    pgid: i32,
    deadline: tokio::time::Instant,
) -> Result<bool, String> {
    let mut leader_reaped = false;
    loop {
        if !leader_reaped {
            leader_reaped = child
                .try_wait()
                .map_err(|error| format!("wait for host process-group leader: {error}"))?
                .is_some();
        }
        let group_absent = signal_host_process_group(pgid, 0)? == HostProcessGroupState::Absent;
        if leader_reaped && group_absent {
            return Ok(true);
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Ok(false);
        }
        tokio::time::sleep(std::cmp::min(
            std::time::Duration::from_millis(20),
            deadline.saturating_duration_since(now),
        ))
        .await;
    }
}

pub(crate) async fn terminate_host_process_group(
    child: &mut tokio::process::Child,
) -> Result<(), String> {
    #[cfg(unix)]
    {
        const SIGTERM: i32 = 15;
        const SIGKILL: i32 = 9;
        let pgid = child
            .id()
            .map(|pid| pid as i32)
            .ok_or_else(|| "host process-group id unavailable for termination proof".to_string())?;
        let _ = signal_host_process_group(pgid, SIGTERM)?;
        let term_deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        if wait_for_host_process_group_absence(child, pgid, term_deadline).await? {
            return Ok(());
        }

        let _ = signal_host_process_group(pgid, SIGKILL)?;
        let kill_deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        if wait_for_host_process_group_absence(child, pgid, kill_deadline).await? {
            return Ok(());
        }
        return Err(format!(
            "host process group {pgid} remained live after SIGKILL deadline"
        ));
    }
    #[cfg(windows)]
    {
        if let Some(pid) = child.id() {
            let system_root = std::env::var_os("SYSTEMROOT")
                .ok_or_else(|| "SYSTEMROOT unavailable for process-tree cleanup".to_string())?;
            let taskkill = std::path::PathBuf::from(system_root)
                .join("System32")
                .join("taskkill.exe")
                .canonicalize()
                .map_err(|error| format!("canonical taskkill unavailable: {error}"))?;
            let mut cleanup = zero_grant_discovery_command(taskkill);
            let status = cleanup
                .args(["/T", "/F", "/PID", &pid.to_string()])
                .status()
                .map_err(|error| format!("taskkill process tree: {error}"))?;
            if !status.success() {
                return Err(format!("taskkill process tree failed: {status}"));
            }
        }
        child
            .wait()
            .await
            .map_err(|error| format!("wait for host process tree: {error}"))?;
        Ok(())
    }
}

fn resolve_executable_from_parent_path(name: &str) -> Option<std::path::PathBuf> {
    for directory in std::env::split_paths(&std::env::var_os("PATH")?) {
        if !directory.is_absolute() {
            continue;
        }
        let Ok(candidate) = directory.join(name).canonicalize() else {
            continue;
        };
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn resolve_bundled_node_from_root(
    project_root: &std::path::Path,
    node_name: &str,
) -> Result<std::path::PathBuf, String> {
    let bundled = project_root.join("node").join("bin").join(node_name);
    if bundled.is_file() && path_resolves_within(project_root, &bundled) {
        return Ok(bundled);
    }
    Err(format!(
        "Bundled Node.js not found inside selected runtime root: {}",
        bundled.display(),
    ))
}

/// Resolve the path to the Node.js binary. An installed/bundled runtime must
/// use its contained `node/bin/node`; only a real development root may fall
/// back to a version-checked system PATH.
pub(crate) fn resolve_node_binary() -> Result<std::path::PathBuf, String> {
    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let project_root = resolve_project_root()?;
    let resources_root = resolve_resources_dir();
    let bundled_runtime = resources_root.as_ref() == Some(&project_root);
    if bundled_runtime {
        let bundled = resolve_bundled_node_from_root(&project_root, node_name)?;
        eprintln!(
            "[sidecar] Using bundled Node.js (resources): {}",
            bundled.display()
        );
        return Ok(bundled);
    }

    // Development only: one canonical PATH candidate, then a zero-grant
    // version probe. Production root selection can never reach this branch.
    if let Some(path) = resolve_executable_from_parent_path(node_name) {
        let mut version_command = zero_grant_discovery_command(&path);
        let version = version_command
            .arg("--version")
            .output()
            .map_err(|error| format!("failed to validate Node.js version: {error}"))?;
        let text = String::from_utf8_lossy(&version.stdout);
        let major = text
            .trim()
            .strip_prefix('v')
            .and_then(|value| value.split('.').next())
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(0);
        if !version.status.success() || major < 20 {
            return Err(format!(
                "Node.js {} found but Orion requires v20+.",
                text.trim()
            ));
        }
        eprintln!(
            "[sidecar] Using validated system Node.js: {}",
            path.display()
        );
        return Ok(path);
    }

    Err("Unable to start AI engine — Node.js not found.\n\
         This will be resolved in a future update. For now, please install Node.js from:\n\
         https://nodejs.org/en/download"
        .to_string())
}

/// Resolve the path to the agent-browser binary (optional).
///
/// Priority:
///   1. Bundled binary next to exe (Windows/Linux prod)
///   2. Bundled binary in Contents/Resources (macOS prod)
///   3. System PATH (development fallback)
///
/// Returns None if not found — browser automation is simply unavailable.
pub(crate) fn resolve_agent_browser_binary() -> Option<std::path::PathBuf> {
    let binary_name = if cfg!(windows) {
        "agent-browser-win32-x64.exe"
    } else if cfg!(target_os = "macos") && cfg!(target_arch = "aarch64") {
        "agent-browser-darwin-arm64"
    } else if cfg!(target_os = "macos") {
        "agent-browser-darwin-x64"
    } else {
        // Linux or other unsupported platform — fall through to system PATH
        eprintln!("[sidecar] agent-browser: no bundled binary for this platform, checking PATH...");
        if let Some(path) = resolve_executable_from_parent_path("agent-browser") {
            eprintln!(
                "[sidecar] Using validated system agent-browser: {}",
                path.display()
            );
            return Some(path);
        }
        eprintln!("[sidecar] agent-browser not found (optional — browser automation unavailable)");
        return None;
    };

    if let Ok(exe) = std::env::current_exe() {
        // 1. Next to executable (Windows/Linux prod layout)
        if let Some(exe_dir) = exe.parent() {
            let bundled = exe_dir.join("agent-browser").join("bin").join(binary_name);
            if bundled.exists() {
                eprintln!(
                    "[sidecar] Using bundled agent-browser: {}",
                    bundled.display()
                );
                return Some(bundled);
            }
        }

        // 2. Resources directory (macOS prod)
        if let Some(resources_dir) = resolve_resources_dir() {
            let bundled = resources_dir
                .join("agent-browser")
                .join("bin")
                .join(binary_name);
            if bundled.exists() {
                eprintln!(
                    "[sidecar] Using bundled agent-browser (resources): {}",
                    bundled.display()
                );
                return Some(bundled);
            }
        }
    }

    // 3. Dev fallback: system PATH
    if let Some(path) = resolve_executable_from_parent_path("agent-browser") {
        eprintln!(
            "[sidecar] Using validated system agent-browser: {}",
            path.display()
        );
        return Some(path);
    }

    eprintln!("[sidecar] agent-browser not found (optional — browser automation unavailable)");
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_profile_publication() -> crate::db::ProfileDatabasePublicationV1 {
        crate::db::ProfileDatabasePublicationV1 {
            schema_version: 1,
            profile_generation: "17".to_string(),
            authority: crate::sidecar::types::ActiveDatabaseAuthority {
                schema_version: 1,
                database_path: "/vault/orion.db".to_string(),
                file_identity: crate::sidecar::types::DatabaseFileIdentityV1 {
                    kind: "node-stat-v1".to_string(),
                    dev: "1".to_string(),
                    ino: "2".to_string(),
                },
                database_instance_id: "a".repeat(64),
            },
        }
    }

    fn configure_test_sidecar_env(
        command: &mut Command,
        role: HostLaunchRole,
        auth_config: &SdkAuthConfig,
        proxy_config: Option<&ProxyConfigResponse>,
        db_path: Option<&str>,
    ) -> Result<HostCredentialExecutionViewV1, String> {
        let publication = sample_profile_publication();
        if db_path.is_some_and(|path| path != publication.authority.database_path) {
            return Err("Host database path conflicts with active publication".to_string());
        }
        configure_sidecar_env_with_publication(
            command,
            role,
            auth_config,
            proxy_config,
            publication,
        )
    }

    #[test]
    fn host_birth_snapshot_stages_one_exact_publication_and_attestation() {
        let birth =
            HostBirthSnapshotV1::new(sample_profile_publication(), HostProtocolRole::Registry, 42)
                .expect("valid host birth");
        let mut command = Command::new("node");
        stage_host_birth_env(&mut command, &birth);
        let env = staged_env(&command);

        let expected_publication = "{\"schemaVersion\":1,\"profileGeneration\":\"17\",\"authority\":{\"schemaVersion\":1,\"databasePath\":\"/vault/orion.db\",\"fileIdentity\":{\"kind\":\"node-stat-v1\",\"dev\":\"1\",\"ino\":\"2\"},\"databaseInstanceId\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\"}}";
        assert_eq!(
            env.get("ORION_ACTIVE_DATABASE_PUBLICATION_V1")
                .cloned()
                .flatten()
                .as_deref(),
            Some(expected_publication)
        );
        assert_eq!(
            env.get("ORION_DB_PATH").cloned().flatten().as_deref(),
            Some("/vault/orion.db")
        );
        assert_eq!(
            env.get("ORION_HOST_ROLE").cloned().flatten().as_deref(),
            Some("registry")
        );
        assert_eq!(
            env.get("ORION_PROCESS_GENERATION")
                .cloned()
                .flatten()
                .as_deref(),
            Some("42")
        );
        assert_eq!(birth.profile_generation(), "17");
        assert_eq!(
            birth.active_database_publication_digest,
            "1b88b704079ea930103cda2c3c49eadb814746e1d9a54fa5361da78bd285e9b1"
        );

        let debug = format!("{birth:?}");
        assert!(!debug.contains("/vault/orion.db"));
        assert!(!debug.contains(expected_publication));
        assert!(!debug.contains(&"a".repeat(64)));
    }

    #[test]
    fn closed_manifest_launch_view_projects_only_the_exact_publication_path() {
        let mut command = Command::new("node");
        let auth = SdkAuthConfig::Proxy {
            base_url: "https://proxy.example.com".to_string(),
            device_id: "device-host-birth".to_string(),
        };
        let mismatch = configure_sidecar_env_with_publication(
            &mut command,
            HostLaunchRole::Cron {
                db_path: "/wrong/legacy-caller.db".to_string(),
                node_binary: std::path::PathBuf::from("/usr/bin/node"),
                project_dir: std::path::PathBuf::from("/tmp/orion-project"),
            },
            &auth,
            None,
            sample_profile_publication(),
        )
        .expect_err("conflicting legacy path must fail closed");
        assert_eq!(
            mismatch,
            "Host database path conflicts with active publication"
        );

        let view = configure_sidecar_env_with_publication(
            &mut command,
            HostLaunchRole::Cron {
                db_path: "/vault/orion.db".to_string(),
                node_binary: std::path::PathBuf::from("/usr/bin/node"),
                project_dir: std::path::PathBuf::from("/tmp/orion-project"),
            },
            &auth,
            None,
            sample_profile_publication(),
        )
        .expect("configure exact host birth");
        let env = staged_env(&command);

        assert_eq!(
            env.get("ORION_DB_PATH").cloned().flatten().as_deref(),
            Some("/vault/orion.db")
        );
        assert_eq!(
            env.get("ORION_HOST_ROLE").cloned().flatten().as_deref(),
            Some("cron")
        );
        assert_eq!(
            env.get("ORION_ACTIVE_DATABASE_PUBLICATION_V1")
                .cloned()
                .flatten()
                .as_deref(),
            Some(view.birth.serialized_active_database_publication.as_str())
        );
        assert_eq!(view.birth.profile_generation(), "17");
        assert_eq!(view.birth.role, HostProtocolRole::Cron);
        let debug = format!("{view:?}");
        assert!(!debug.contains("/vault/orion.db"));
        assert!(!debug.contains("device-host-birth"));
        assert!(!debug.contains(&view.birth.serialized_active_database_publication));
    }

    #[test]
    fn host_generation_allocator_is_strictly_monotonic() {
        let first = next_host_generation().expect("first host generation");
        let second = next_host_generation().expect("second host generation");
        let third = next_host_generation().expect("third host generation");
        assert!(first < second && second < third);
    }

    #[test]
    fn host_generation_allocator_accepts_max_safe_once_then_fails_permanently() {
        const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
        let allocator = AtomicU64::new(MAX_SAFE_INTEGER - 1);

        assert_eq!(
            next_host_generation_from(&allocator).expect("MAX_SAFE - 1 must be valid"),
            MAX_SAFE_INTEGER - 1
        );
        assert_eq!(
            next_host_generation_from(&allocator).expect("MAX_SAFE must be valid exactly once"),
            MAX_SAFE_INTEGER
        );
        assert!(next_host_generation_from(&allocator).is_err());
        assert!(next_host_generation_from(&allocator).is_err());
        assert_eq!(allocator.load(Ordering::SeqCst), MAX_SAFE_INTEGER + 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn host_process_group_cleanup_terminates_a_term_resistant_descendant() {
        struct ProcessGroupCleanup {
            pgid: i32,
            armed: bool,
        }

        impl Drop for ProcessGroupCleanup {
            fn drop(&mut self) {
                if self.armed {
                    const SIGKILL: i32 = 9;
                    let _ = signal_host_process_group(self.pgid, SIGKILL);
                }
            }
        }

        let root = tempfile::tempdir().unwrap();
        let descendant_pid_path = root.path().join("descendant.pid");
        let descendant_ready_path = root.path().join("descendant.ready");
        let mut command = Command::new("/bin/sh");
        command
            .env_clear()
            .arg("-c")
            .arg(
                "(trap '' TERM; echo ready > \"$2\"; while :; do sleep 30; done) & \
                 echo $! > \"$1\"; wait",
            )
            .arg("orion-process-group-test")
            .arg(&descendant_pid_path)
            .arg(&descendant_ready_path)
            .kill_on_drop(true);
        isolate_host_process_group(&mut command);
        let mut leader = command.spawn().unwrap();
        let mut cleanup = ProcessGroupCleanup {
            pgid: leader.id().expect("leader PID") as i32,
            armed: true,
        };

        let descendant_pid = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let pid = std::fs::read_to_string(&descendant_pid_path).ok();
                let ready = std::fs::read_to_string(&descendant_ready_path)
                    .is_ok_and(|value| value.trim() == "ready");
                if let Some(pid) = pid.filter(|pid| !pid.trim().is_empty() && ready) {
                    break pid.trim().to_string();
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("TERM-resistant descendant must publish PID and readiness before cleanup");

        terminate_host_process_group(&mut leader).await.unwrap();
        cleanup.armed = false;
        assert!(
            leader.try_wait().unwrap().is_some(),
            "group leader must be reaped"
        );

        let descendant_gone = tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                let exists = zero_grant_discovery_command("/bin/kill")
                    .args(["-0", descendant_pid.as_str()])
                    .status()
                    .map(|status| status.success())
                    .unwrap_or(false);
                if !exists {
                    break true;
                }
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap_or(false);
        assert!(
            descendant_gone,
            "descendant must exit with its isolated host group"
        );
    }

    /// `profile_db_path_for` derives EXACTLY `{app_data}/profiles/{uid}/orion.db`
    /// — the same shape as `vault::paths::resolve_vault_paths` and
    /// `CronServiceManager::resolve_vault_db_path`. Pure (no global state).
    #[test]
    fn profile_db_path_for_derives_app_data_profiles_uid_orion_db() {
        let app_data = std::path::PathBuf::from("/tmp/orion-test-appdata/com.orionagent.app");
        let got = profile_db_path_for("uid_ABC123", &app_data);

        let want = app_data
            .join("profiles")
            .join("uid_ABC123")
            .join(DB_FILENAME)
            .to_string_lossy()
            .to_string();
        assert_eq!(got, want, "must be app_data/profiles/<uid>/orion.db");

        // And crucially NOT the legacy ROOT db (app_data/orion.db) — the stale
        // path the boot-race used to freeze ORION_DB_PATH at.
        let root = app_data.join(DB_FILENAME).to_string_lossy().to_string();
        assert_ne!(got, root, "must never resolve to the legacy ROOT db");
    }

    #[test]
    fn launch_hint_allows_this_profiles_published_db() {
        let derived = "/data/profiles/uid123/orion.db";
        let root = "/data/orion.db";
        assert_eq!(
            launch_db_path_hint_inner(derived, root, Ok(derived.to_string())),
            Some(derived.to_string())
        );
    }

    #[test]
    fn launch_hint_allows_the_legacy_root_publication() {
        // Pre-vault-activation (first sign-in on a legacy-root boot): the
        // published root DB is the DB of record — hosts launch against it and
        // the BYOK snapshot resolves from where the creds actually live.
        let derived = "/data/profiles/uid123/orion.db";
        let root = "/data/orion.db";
        assert_eq!(
            launch_db_path_hint_inner(derived, root, Ok(root.to_string())),
            Some(root.to_string())
        );
    }

    #[test]
    fn launch_hint_withholds_another_profiles_publication() {
        // Account-switch window: user B's hosts must never launch against
        // user A's still-published profile DB.
        let derived = "/data/profiles/uid-b/orion.db";
        let root = "/data/orion.db";
        assert_eq!(
            launch_db_path_hint_inner(derived, root, Ok("/data/profiles/uid-a/orion.db".into())),
            None
        );
    }

    #[test]
    fn launch_hint_withholds_without_a_publication() {
        let derived = "/data/profiles/uid123/orion.db";
        let root = "/data/orion.db";
        assert_eq!(
            launch_db_path_hint_inner(derived, root, Err("unavailable".into())),
            None
        );
    }

    #[test]
    fn publication_gate_defers_when_publication_is_another_db() {
        // Regression: first sign-in on a machine still booted on the legacy
        // root DB (Spec 9 Ticket 3B aftermath). Background hosts must defer,
        // not launch with a path `configure_sidecar_env` will refuse — pre-fix
        // that failed the whole credential transaction and deadlocked sign-in
        // against the vault migration UI, which only renders after auth.
        let derived = "/data/profiles/uid123/orion.db".to_string();
        let published = Ok("/data/orion.db".to_string());
        assert_eq!(
            publication_gated_profile_db_path_inner(derived, published),
            None
        );
    }

    #[test]
    fn publication_gate_defers_without_a_publication() {
        let derived = "/data/profiles/uid123/orion.db".to_string();
        let published = Err("Database temporarily unavailable".to_string());
        assert_eq!(
            publication_gated_profile_db_path_inner(derived, published),
            None
        );
    }

    #[test]
    fn publication_gate_launches_on_the_published_profile_db() {
        let derived = "/data/profiles/uid123/orion.db".to_string();
        let published = Ok(derived.clone());
        assert_eq!(
            publication_gated_profile_db_path_inner(derived.clone(), published),
            Some(derived)
        );
    }

    #[test]
    fn derived_profile_db_path_uses_publication_coordinates_when_dir_exists() {
        // Published paths have a canonicalized parent; the derived path must
        // match those coordinates (macOS tempdirs: /var/… vs /private/var/…).
        let temp = tempfile::tempdir().expect("tempdir");
        let profile_dir = temp.path().join("profiles").join("uid123");
        std::fs::create_dir_all(&profile_dir).expect("profile dir");
        let derived = derived_profile_db_path(temp.path(), "uid123");
        let expected = profile_dir
            .canonicalize()
            .expect("canonicalize")
            .join(DB_FILENAME)
            .to_string_lossy()
            .to_string();
        assert_eq!(derived, expected);
    }

    #[test]
    fn derived_profile_db_path_stays_raw_when_profile_dir_is_missing() {
        // A missing profile dir cannot be canonicalized — and can never match
        // a live publication, so background hosts correctly defer in that state.
        let temp = tempfile::tempdir().expect("tempdir");
        let derived = derived_profile_db_path(temp.path(), "uid123");
        assert_eq!(
            derived,
            temp.path()
                .join("profiles")
                .join("uid123")
                .join(DB_FILENAME)
                .to_string_lossy()
                .to_string()
        );
    }

    /// Boot-race regression (the core of this fix): when a UID is live, the
    /// PROFILE db derived from it wins over a stale ROOT static + env — even
    /// though both are populated (exactly the boot-race state: lib.rs published
    /// ROOT to the static/env, `set_active_vault` hasn't corrected it yet).
    /// Pure (`resolve_db_path_inner`) → no global state, parallel-safe.
    #[test]
    fn resolve_db_path_inner_prefers_live_uid_over_stale_static() {
        let app_data = std::path::PathBuf::from("/tmp/orion-test-appdata/com.orionagent.app");
        let stale_root = app_data.join(DB_FILENAME).to_string_lossy().to_string();

        let resolved = resolve_db_path_inner(
            Some("race_uid_777"),
            Some(app_data.clone()),
            Some(stale_root.clone()), // stale static present...
            Some("/tmp/stale-env/orion.db".to_string()), // ...and stale env present...
            Some(stale_root.clone()),
        )
        .expect("returns Some when a UID is live");

        assert_eq!(
            resolved,
            profile_db_path_for("race_uid_777", &app_data),
            "live UID must win over the stale ROOT static/env"
        );
        assert_ne!(
            resolved, stale_root,
            "must NOT return the stale boot-time ROOT db"
        );
    }

    /// No UID (unsigned / boot before sign-in): precedence falls through to the
    /// static → env → legacy chain, preserving the original behavior.
    #[test]
    fn resolve_db_path_inner_falls_through_when_no_uid() {
        let app_data = std::path::PathBuf::from("/tmp/orion-test-appdata/com.orionagent.app");

        // static wins when present
        assert_eq!(
            resolve_db_path_inner(
                None,
                Some(app_data.clone()),
                Some("/static/orion.db".to_string()),
                Some("/env/orion.db".to_string()),
                Some("/legacy/orion.db".to_string()),
            ),
            Some("/static/orion.db".to_string()),
        );
        // env wins when no static
        assert_eq!(
            resolve_db_path_inner(
                None,
                Some(app_data.clone()),
                None,
                Some("/env/orion.db".to_string()),
                Some("/legacy/orion.db".to_string()),
            ),
            Some("/env/orion.db".to_string()),
        );
        // legacy is the last resort
        assert_eq!(
            resolve_db_path_inner(
                None,
                Some(app_data),
                None,
                None,
                Some("/legacy/orion.db".to_string())
            ),
            Some("/legacy/orion.db".to_string()),
        );
    }

    /// Defensive: a live UID but unresolvable app_data falls through rather than
    /// fabricating a bogus path.
    #[test]
    fn resolve_db_path_inner_uid_without_app_data_falls_through() {
        assert_eq!(
            resolve_db_path_inner(
                Some("uid_x"),
                None, // app_data unresolvable
                Some("/static/orion.db".to_string()),
                None,
                None,
            ),
            Some("/static/orion.db".to_string()),
            "UID with no app_data must fall through to the static, not fabricate"
        );
    }

    #[test]
    fn resolve_resources_dir_returns_some() {
        // In test context, exe is the test binary — resources dir won't exist
        // but the function should still return a path (not panic)
        let result = resolve_resources_dir();
        assert!(
            result.is_some(),
            "resolve_resources_dir() should return Some even if dir doesn't exist"
        );

        let path = result.unwrap();
        #[cfg(target_os = "macos")]
        assert!(
            path.ends_with("Resources"),
            "macOS should end with Resources"
        );

        #[cfg(not(target_os = "macos"))]
        assert_eq!(path, std::env::current_exe().unwrap().parent().unwrap());
    }

    #[test]
    fn cargo_output_detection_distinguishes_dev_binary_from_installed_app() {
        let root = tempfile::tempdir().unwrap();
        let cargo_dir = root.path().join("target").join("debug");
        let cargo_executable = cargo_dir.join("orion-butler");
        std::fs::create_dir_all(&cargo_dir).unwrap();
        std::fs::write(cargo_dir.join(".cargo-lock"), "").unwrap();
        std::fs::write(&cargo_executable, "binary").unwrap();

        let deps_dir = cargo_dir.join("deps");
        let test_executable = deps_dir.join("orion_butler_tests");
        std::fs::create_dir_all(&deps_dir).unwrap();
        std::fs::write(&test_executable, "binary").unwrap();

        let release_dir = root.path().join("target").join("release");
        let release_executable = release_dir.join("orion-butler");
        std::fs::create_dir_all(&release_dir).unwrap();
        std::fs::write(release_dir.join(".cargo-lock"), "").unwrap();
        std::fs::write(&release_executable, "binary").unwrap();
        let release_deps_dir = release_dir.join("deps");
        let release_test_executable = release_deps_dir.join("orion_butler_release_tests");
        std::fs::create_dir_all(&release_deps_dir).unwrap();
        std::fs::write(&release_test_executable, "binary").unwrap();

        let cross_dir = root
            .path()
            .join("target")
            .join("aarch64-unknown-linux-gnu")
            .join("release");
        let cross_executable = cross_dir.join("orion-butler");
        std::fs::create_dir_all(&cross_dir).unwrap();
        std::fs::write(cross_dir.join(".cargo-lock"), "").unwrap();
        std::fs::write(&cross_executable, "binary").unwrap();

        let installed_executable = root
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("MacOS")
            .join("Orion");
        std::fs::create_dir_all(installed_executable.parent().unwrap()).unwrap();
        std::fs::write(&installed_executable, "binary").unwrap();

        assert!(executable_is_cargo_output(&cargo_executable));
        assert!(executable_is_cargo_output(&test_executable));
        assert!(executable_is_cargo_output(&release_executable));
        assert!(executable_is_cargo_output(&release_test_executable));
        assert!(executable_is_cargo_output(&cross_executable));
        assert!(!executable_is_cargo_output(&installed_executable));
        assert_eq!(
            classify_cargo_output(&cargo_executable),
            Some(CargoOutputKind::ProfileExecutable),
        );
        assert_eq!(
            classify_cargo_output(&test_executable),
            Some(CargoOutputKind::TestHarness),
        );
        assert_eq!(
            classify_cargo_output(&release_test_executable),
            Some(CargoOutputKind::TestHarness),
        );
        assert_eq!(classify_cargo_output(&installed_executable), None);
        assert!(uses_development_resource_authority(
            Some(CargoOutputKind::ProfileExecutable),
            true,
        ));
        assert!(!uses_development_resource_authority(
            Some(CargoOutputKind::ProfileExecutable),
            false,
        ));
        assert!(uses_development_resource_authority(
            Some(CargoOutputKind::TestHarness),
            false,
        ));
        assert!(!uses_development_resource_authority(None, true));
        assert!(!requires_packaged_resource_authority(true));
        assert!(requires_packaged_resource_authority(false));

        let cargo_resource_root = cargo_executable.parent().unwrap();
        assert!(validate_resource_root_candidate(cargo_resource_root, None).is_ok());

        #[cfg(target_os = "macos")]
        {
            assert_eq!(expected_macos_resource_root(&cargo_executable), None);
            assert_eq!(
                expected_macos_resource_root(&installed_executable),
                Some(
                    root.path()
                        .join("Orion.app")
                        .join("Contents")
                        .join("Resources")
                ),
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn resource_root_validation_rejects_a_symlinked_root() {
        use std::os::unix::fs::symlink;

        let root = tempfile::tempdir().unwrap();
        let real_resources = root.path().join("source-checkout-resources");
        let linked_resources = root.path().join("Resources");
        std::fs::create_dir_all(&real_resources).unwrap();
        symlink(&real_resources, &linked_resources).unwrap();

        assert!(validate_resource_root_candidate(&linked_resources, None).is_err());
    }

    #[test]
    fn project_root_selection_prefers_bundled_resources_over_a_live_source_checkout() {
        let root = tempfile::tempdir().unwrap();
        let resources = root
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let development = root.path().join("source-checkout");
        std::fs::create_dir_all(resources.join("prompts").join("agents")).unwrap();
        std::fs::create_dir_all(development.join("prompts").join("agents")).unwrap();

        let (selected, source) = select_project_root(
            Some(resources.as_path()),
            Some(development.as_path()),
            root.path(),
            false,
        )
        .unwrap();

        assert_eq!(selected, resources);
        assert_eq!(source, ProjectRootSource::BundledResources);
    }

    #[test]
    fn project_root_selection_keeps_development_fallback_without_a_bundle() {
        let root = tempfile::tempdir().unwrap();
        let missing_resources = root.path().join("missing-resources");
        let development = root.path().join("source-checkout");
        std::fs::create_dir_all(development.join("prompts").join("agents")).unwrap();

        let (selected, source) = select_project_root(
            Some(missing_resources.as_path()),
            Some(development.as_path()),
            root.path(),
            false,
        )
        .unwrap();

        assert_eq!(selected, development);
        assert_eq!(source, ProjectRootSource::Development);
    }

    #[test]
    fn packaged_dotenv_candidates_never_fall_back_to_checkout_files() {
        let root = tempfile::tempdir().unwrap();
        let resources = root
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let executable = root.path().join("Orion.app").join("Contents").join("MacOS");
        let development = root.path().join("source-checkout");
        std::fs::create_dir_all(resources.join("sidecar")).unwrap();
        std::fs::create_dir_all(&executable).unwrap();
        std::fs::create_dir_all(&development).unwrap();

        let candidates = dotenv_candidate_paths(
            Some(resources.as_path()),
            Some(development.as_path()),
            Some(development.as_path()),
            Some(executable.as_path()),
            false,
        );

        assert!(candidates.contains(&resources.join(".env.bundle")));
        assert!(candidates.contains(&resources.join(".env")));
        assert_eq!(candidates.first(), Some(&resources.join(".env.bundle")));
        assert!(!candidates.contains(&executable.join(".env")));
        assert!(candidates.iter().all(|path| path.starts_with(&resources)));
        assert!(candidates
            .iter()
            .all(|path| !path.starts_with(&development)));
    }

    #[test]
    fn production_resolution_never_escapes_an_empty_resource_root_to_checkout() {
        let root = tempfile::tempdir().unwrap();
        let resources = root
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let development = root.path().join("source-checkout");
        std::fs::create_dir_all(&resources).unwrap();
        std::fs::create_dir_all(development.join("prompts").join("agents")).unwrap();

        let (selected, source) = select_project_root(
            Some(resources.as_path()),
            Some(development.as_path()),
            root.path(),
            true,
        )
        .unwrap();
        let dotenv = dotenv_candidate_paths(
            Some(resources.as_path()),
            Some(development.as_path()),
            Some(development.as_path()),
            None,
            true,
        );

        assert_eq!(selected, resources);
        assert_eq!(source, ProjectRootSource::BundledResources);
        assert!(dotenv.iter().all(|path| path.starts_with(&selected)));
        assert!(dotenv.iter().all(|path| !path.starts_with(&development)));
    }

    #[test]
    fn installed_debug_empty_resources_never_fall_back_to_compile_time_checkout() {
        let root = tempfile::tempdir().unwrap();
        let resources = root
            .path()
            .join("Debug Orion.app")
            .join("Contents")
            .join("Resources");
        let development = root.path().join("source-checkout");
        std::fs::create_dir_all(&resources).unwrap();
        std::fs::create_dir_all(development.join("prompts").join("agents")).unwrap();

        let packaged_authority = requires_packaged_resource_authority(false);
        let (selected, source) = select_project_root(
            Some(resources.as_path()),
            Some(development.as_path()),
            development.as_path(),
            packaged_authority,
        )
        .unwrap();

        assert!(packaged_authority);
        assert_eq!(selected, resources);
        assert_eq!(source, ProjectRootSource::BundledResources);
    }

    #[test]
    fn production_resolution_fails_closed_when_resources_are_unavailable() {
        let root = tempfile::tempdir().unwrap();
        let development = root.path().join("source-checkout");
        std::fs::create_dir_all(development.join("prompts").join("agents")).unwrap();

        let selected = select_project_root(
            None,
            Some(development.as_path()),
            development.as_path(),
            true,
        );
        let dotenv = dotenv_candidate_paths(
            None,
            Some(development.as_path()),
            Some(development.as_path()),
            Some(development.as_path()),
            true,
        );

        assert!(selected.is_err());
        assert!(dotenv.is_empty());
    }

    #[test]
    fn selected_runtime_root_bounds_sidecar_entry_resolution() {
        let root = tempfile::tempdir().unwrap();
        let resources = root
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let bundled_entry = resources.join("sidecar").join("sdk-runner.mjs");
        std::fs::create_dir_all(bundled_entry.parent().unwrap()).unwrap();
        std::fs::write(&bundled_entry, "// bundled\n").unwrap();

        assert_eq!(resolve_sidecar_entry(&resources).unwrap(), bundled_entry);
    }

    #[test]
    fn selected_runtime_root_bounds_background_service_entry_resolution() {
        let root = tempfile::tempdir().unwrap();
        let resources = root
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let relative = std::path::Path::new("cron").join("cron-service.mjs");
        let bundled_entry = resources.join("sidecar").join(&relative);
        std::fs::create_dir_all(bundled_entry.parent().unwrap()).unwrap();
        std::fs::write(&bundled_entry, "// bundled cron\n").unwrap();

        assert_eq!(
            resolve_sidecar_file(&resources, &relative).unwrap(),
            bundled_entry,
        );
    }

    #[test]
    fn selected_runtime_root_bounds_bundled_node_resolution() {
        let root = tempfile::tempdir().unwrap();
        let resources = root
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let bundled_node = resources.join("node").join("bin").join("node");
        std::fs::create_dir_all(bundled_node.parent().unwrap()).unwrap();
        std::fs::write(&bundled_node, "bundled node\n").unwrap();

        assert_eq!(
            resolve_bundled_node_from_root(&resources, "node").unwrap(),
            bundled_node,
        );
    }

    #[cfg(unix)]
    #[test]
    fn selected_runtime_root_rejects_sidecar_and_dotenv_symlinks_that_escape() {
        use std::os::unix::fs::symlink;

        let root = tempfile::tempdir().unwrap();
        let resources = root
            .path()
            .join("Orion.app")
            .join("Contents")
            .join("Resources");
        let outside = root.path().join("source-checkout");
        let outside_entry = outside.join("sdk-runner.mjs");
        let outside_env = outside.join(".env");
        let outside_node = outside.join("node");
        std::fs::create_dir_all(resources.join("sidecar")).unwrap();
        std::fs::create_dir_all(resources.join("node").join("bin")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(&outside_entry, "// source\n").unwrap();
        std::fs::write(&outside_env, "SECRET=source\n").unwrap();
        std::fs::write(&outside_node, "source node\n").unwrap();
        let bundled_entry = resources.join("sidecar").join("sdk-runner.mjs");
        let bundled_env = resources.join(".env.bundle");
        let bundled_node = resources.join("node").join("bin").join("node");
        symlink(&outside_entry, &bundled_entry).unwrap();
        symlink(&outside_env, &bundled_env).unwrap();
        symlink(&outside_node, &bundled_node).unwrap();

        assert!(resolve_sidecar_entry(&resources).is_err());
        assert!(!path_resolves_within(&resources, &bundled_env));
        assert!(resolve_bundled_node_from_root(&resources, "node").is_err());
    }

    /// `login_path = None` must be an exact passthrough — Windows and any
    /// probe failure (timeout, missing shell) keep today's behavior verbatim.
    #[test]
    fn merge_login_shell_path_none_is_exact_passthrough() {
        assert_eq!(
            merge_login_shell_path("/a/bin:/b/bin", None),
            "/a/bin:/b/bin"
        );
        assert_eq!(merge_login_shell_path("", None), "");
    }

    /// Login-shell entries are APPENDED (never prepended) so Orion-managed
    /// dirs (bundled node, tools dir, ...) always win binary resolution.
    #[cfg(unix)]
    #[test]
    fn merge_login_shell_path_appends_after_orion_dirs() {
        let root = std::env::temp_dir().join(format!("orion-login-path-{}", uuid::Uuid::new_v4()));
        let homebrew = root.join("homebrew-bin");
        let local = root.join("local-bin");
        std::fs::create_dir_all(&homebrew).unwrap();
        std::fs::create_dir_all(&local).unwrap();
        let login = format!("{}:{}", homebrew.display(), local.display());
        let merged = merge_login_shell_path("/orion/node/bin:/orion/tools:/usr/bin", Some(&login));
        let homebrew = homebrew.canonicalize().unwrap();
        let local = local.canonicalize().unwrap();
        assert_eq!(
            merged,
            format!(
                "/orion/node/bin:/orion/tools:/usr/bin:{}:{}",
                homebrew.display(),
                local.display()
            )
        );
        assert!(
            merged.starts_with("/orion/node/bin"),
            "Orion-managed dirs must remain FIRST"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Entries already present in the Orion PATH are not duplicated; login
    /// PATH order is preserved for the genuinely-new entries; duplicates
    /// WITHIN the login PATH collapse to their first occurrence; empty
    /// segments (`::`) are skipped.
    #[cfg(unix)]
    #[test]
    fn merge_login_shell_path_dedupes_and_preserves_order() {
        let root = std::env::temp_dir().join(format!("orion-login-path-{}", uuid::Uuid::new_v4()));
        let first = root.join("first");
        let second = root.join("second");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        let login = format!(
            "{}:{}::relative:{}:{}",
            first.display(),
            second.display(),
            root.join("missing").display(),
            first.display()
        );
        let merged = merge_login_shell_path("/orion/bin:/usr/bin", Some(&login));
        let first = first.canonicalize().unwrap();
        let second = second.canonicalize().unwrap();
        assert_eq!(
            merged,
            format!(
                "/orion/bin:/usr/bin:{}:{}",
                first.display(),
                second.display()
            )
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    /// Smoke test: the login-shell probe must not panic and must be stable
    /// across calls (OnceLock cache). The value itself is environment-
    /// dependent — Some on a normal unix dev box, None is also legal.
    #[cfg(unix)]
    #[test]
    fn resolve_login_shell_path_is_cached_and_does_not_panic() {
        let first = resolve_login_shell_path();
        let second = resolve_login_shell_path();
        assert_eq!(first, second, "OnceLock cache must return a stable value");
    }

    #[test]
    fn resolve_agent_browser_binary_returns_none_gracefully() {
        // In test context, no bundled binary exists — should return None, not panic
        let result = resolve_agent_browser_binary();
        // Result could be Some (if agent-browser is on dev machine PATH) or None — both are valid.
        // The key assertion is that it doesn't panic.
        let _ = result;
    }

    /// Collect the env vars a `tokio::process::Command` has staged.
    /// `std::process::Command::get_envs()` yields `(key, Option<value>)` —
    /// `None` means the var was explicitly removed via `env_remove`.
    fn staged_env(cmd: &Command) -> std::collections::HashMap<String, Option<String>> {
        cmd.as_std()
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().into_owned(),
                    v.map(|val| val.to_string_lossy().into_owned()),
                )
            })
            .collect()
    }

    #[test]
    fn registry_host_env_binds_exact_conversation_and_generation() {
        let mut cmd = Command::new("node");
        let auth = SdkAuthConfig::Proxy {
            base_url: "https://proxy.example.com".to_string(),
            device_id: "device-registry-binding".to_string(),
        };
        let view = configure_test_sidecar_env(
            &mut cmd,
            HostLaunchRole::Registry {
                conversation_id: "conversation-bound-123".to_string(),
            },
            &auth,
            None,
            None,
        )
        .unwrap();

        let env = staged_env(&cmd);
        let expected_generation = view.generation.to_string();
        assert_eq!(
            env.get("ORION_BOUND_CONVERSATION_ID")
                .cloned()
                .flatten()
                .as_deref(),
            Some("conversation-bound-123")
        );
        assert_eq!(
            env.get("ORION_PROCESS_GENERATION")
                .cloned()
                .flatten()
                .as_deref(),
            Some(expected_generation.as_str()),
            "the process env and execution view must carry the same generation"
        );
    }

    #[test]
    fn non_registry_host_envs_never_bind_a_conversation() {
        let auth = SdkAuthConfig::Proxy {
            base_url: "https://proxy.example.com".to_string(),
            device_id: "device-non-registry-binding".to_string(),
        };
        let roles = [
            HostLaunchRole::Manager,
            HostLaunchRole::Cron {
                db_path: "/vault/orion.db".to_string(),
                node_binary: std::path::PathBuf::from("/usr/bin/node"),
                project_dir: std::path::PathBuf::from("/tmp/orion-project"),
            },
            HostLaunchRole::Bot {
                project_dir: std::path::PathBuf::from("/tmp/orion-project"),
                vault_root: std::path::PathBuf::from("/tmp/orion-vault"),
            },
        ];

        for role in roles {
            let mut cmd = Command::new("node");
            let role_name = role.protocol_role().as_str();
            configure_test_sidecar_env(&mut cmd, role, &auth, None, None).unwrap();
            assert!(
                !staged_env(&cmd).contains_key("ORION_BOUND_CONVERSATION_ID"),
                "{role_name} hosts must not be conversation-bound"
            );
        }
    }

    /// H5 / VAL-010: Proxy mode must NOT set a dummy `ANTHROPIC_API_KEY`.
    /// `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` alone are the complete
    /// proxy-mode pair. A dummy key short-circuits the SDK's BYOK/OAuth
    /// credential resolution (`s2()` early-return in headless mode).
    #[test]
    fn proxy_mode_does_not_set_anthropic_api_key() {
        let mut cmd = Command::new("node");
        let auth = SdkAuthConfig::Proxy {
            base_url: "https://proxy.example.com".to_string(),
            device_id: "device-abcdef123456".to_string(),
        };
        configure_test_sidecar_env(&mut cmd, HostLaunchRole::Manager, &auth, None, None).unwrap();

        let env = staged_env(&cmd);

        assert_eq!(
            env.get("ANTHROPIC_BASE_URL").cloned().flatten().as_deref(),
            Some("https://proxy.example.com"),
            "proxy mode must set ANTHROPIC_BASE_URL to base_url"
        );
        assert_eq!(
            env.get("ANTHROPIC_AUTH_TOKEN")
                .cloned()
                .flatten()
                .as_deref(),
            Some("device-abcdef123456"),
            "proxy mode must set ANTHROPIC_AUTH_TOKEN to device_id"
        );
        // The core guarantee of the H5/VAL-010 deletion: no API key in proxy mode.
        assert!(
            !env.contains_key("ANTHROPIC_API_KEY"),
            "proxy mode must NOT stage ANTHROPIC_API_KEY (deleted in H5/VAL-010 —              a dummy key blocks the SDK's BYOK/OAuth credential resolution)"
        );
    }

    #[test]
    fn configure_sidecar_env_forwards_orion_dev_flag() {
        let mut cmd = Command::new("node");
        let auth = SdkAuthConfig::Proxy {
            base_url: "https://proxy.example.com".to_string(),
            device_id: "device-abcdef123456".to_string(),
        };
        configure_test_sidecar_env(&mut cmd, HostLaunchRole::Manager, &auth, None, None).unwrap();

        let env = staged_env(&cmd);
        let expected = if cfg!(debug_assertions) { "1" } else { "0" };

        assert_eq!(
            env.get("ORION_DEV").cloned().flatten().as_deref(),
            Some(expected),
            "all sidecar spawn sites must receive the debug/release dev-mode gate"
        );
    }

    /// Inverse: DirectApi mode is unchanged — it still sets `ANTHROPIC_API_KEY`.
    #[test]
    fn direct_api_mode_still_sets_anthropic_api_key() {
        let mut cmd = Command::new("node");
        let auth = SdkAuthConfig::DirectApi {
            api_key: "sk-ant-real-key-xyz".to_string(),
        };
        configure_test_sidecar_env(&mut cmd, HostLaunchRole::Manager, &auth, None, None).unwrap();

        let env = staged_env(&cmd);

        assert_eq!(
            env.get("ANTHROPIC_API_KEY").cloned().flatten().as_deref(),
            Some("sk-ant-real-key-xyz"),
            "DirectApi mode must still set ANTHROPIC_API_KEY (behavior unchanged)"
        );
    }

    // -------------------------------------------------------------------------
    // VAL-011 — BYOK credential resolution
    //
    // These exercise `configure_sidecar_env` directly with a synthetic
    // `SdkAuthConfig` and `db_path: None` (so the BYOK snapshot is the empty
    // default — no keychain access in the unit-test binary). The Anthropic-BYOK
    // injection is proven via the `DirectApi` branch, since `get_sdk_auth_config`
    // produces `DirectApi` exactly when an Anthropic BYOK key is present.
    // -------------------------------------------------------------------------

    /// VAL-011: Anthropic BYOK → `DirectApi` branch must inject `ANTHROPIC_API_KEY`
    /// and make the Worker proxy pair unreachable. The child is `env_clear()`ed
    /// and the candidate harvest drops removal markers, so a "removed"
    /// `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` is simply ABSENT from
    /// `get_envs()` (an explicit `(key, None)` marker would also be acceptable
    /// if the staging mechanism changed back). The invariant asserted is
    /// representation-independent: no VALUE may be staged for either var.
    #[test]
    fn anthropic_byok_directapi_removes_proxy_vars() {
        let mut cmd = Command::new("node");
        let auth = SdkAuthConfig::DirectApi {
            api_key: "sk-ant-byok-user-key".to_string(),
        };
        configure_test_sidecar_env(&mut cmd, HostLaunchRole::Manager, &auth, None, None).unwrap();

        let env = staged_env(&cmd);

        assert_eq!(
            env.get("ANTHROPIC_API_KEY").cloned().flatten().as_deref(),
            Some("sk-ant-byok-user-key"),
            "Anthropic BYOK must inject ANTHROPIC_API_KEY with the BYOK key"
        );
        // The child is env_clear()ed and the candidate harvest drops removal
        // markers, so a "removed" var is simply ABSENT from get_envs() (it may
        // also surface as an explicit (key, None) marker if the staging
        // mechanism changes back). Either way, the invariant is: no VALUE is
        // staged — the proxy pair must be unreachable in BYOK mode.
        assert!(
            env.get("ANTHROPIC_BASE_URL")
                .is_none_or(|value| value.is_none()),
            "Anthropic BYOK must not stage an ANTHROPIC_BASE_URL value (proxy unreachable)"
        );
        assert!(
            env.get("ANTHROPIC_AUTH_TOKEN")
                .is_none_or(|value| value.is_none()),
            "Anthropic BYOK must not stage an ANTHROPIC_AUTH_TOKEN value (proxy unreachable)"
        );
    }

    /// VAL-011: Orion-Credits (no BYOK) — proxy mode is unchanged. No
    /// `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`/`AUTH_TOKEN` set to the proxy
    /// pair, and `ORION_PI_BYOK` is NOT staged when no Pi provider is BYOK.
    #[test]
    fn orion_credits_proxy_mode_leaves_pi_byok_unset() {
        let mut cmd = Command::new("node");
        let auth = SdkAuthConfig::Proxy {
            base_url: "https://proxy.example.com".to_string(),
            device_id: "device-aaaaaaaa1111".to_string(),
        };
        configure_test_sidecar_env(&mut cmd, HostLaunchRole::Manager, &auth, None, None).unwrap();

        let env = staged_env(&cmd);

        assert!(
            !env.contains_key("ANTHROPIC_API_KEY"),
            "Orion-Credits proxy mode must not stage ANTHROPIC_API_KEY"
        );
        assert_eq!(
            env.get("ANTHROPIC_BASE_URL").cloned().flatten().as_deref(),
            Some("https://proxy.example.com"),
            "Orion-Credits proxy mode keeps ANTHROPIC_BASE_URL"
        );
        // No Pi provider is BYOK (empty snapshot) → ORION_PI_BYOK must not be set.
        assert!(
            !env.contains_key("ORION_PI_BYOK"),
            "ORION_PI_BYOK must be unset when no Pi provider is in BYOK mode"
        );
    }

    /// Credits mode must stage DEVICE_ID for the child — the Pi engine's
    /// proxied registrations and the orion-anthropic identity-agreement check
    /// read it (alongside the media proxy).
    #[test]
    fn credits_mode_stages_device_id() {
        let mut cmd = Command::new("node");
        let auth = SdkAuthConfig::Proxy {
            base_url: "https://proxy.example.com".to_string(),
            device_id: "device-abcdef123456".to_string(),
        };
        configure_test_sidecar_env(&mut cmd, HostLaunchRole::Manager, &auth, None, None).unwrap();

        let env = staged_env(&cmd);
        let staged_device = env.get("DEVICE_ID").cloned().flatten();
        assert!(
            staged_device
                .as_deref()
                .is_some_and(|value| !value.is_empty()),
            "Credits mode must stage a non-empty DEVICE_ID"
        );
    }

    /// Identity agreement — in Credits mode the staged ANTHROPIC_AUTH_TOKEN
    /// and DEVICE_ID must be the SAME identity.
    /// Production builds the Proxy auth config from get_or_create_device_id()
    /// (the same source `cmd.env("DEVICE_ID", …)` stages), so this encodes
    /// the invariant the Node-side ORION_ANTHROPIC_IDENTITY_MISMATCH check
    /// relies on. The test constructs the auth config from that same source.
    #[test]
    fn credits_mode_auth_token_agrees_with_device_id() {
        let device_id = get_or_create_device_id();
        let mut cmd = Command::new("node");
        let auth = SdkAuthConfig::Proxy {
            base_url: "https://proxy.example.com".to_string(),
            device_id: device_id.clone(),
        };
        configure_test_sidecar_env(&mut cmd, HostLaunchRole::Manager, &auth, None, None).unwrap();

        let env = staged_env(&cmd);
        let auth_token = env.get("ANTHROPIC_AUTH_TOKEN").cloned().flatten();
        let staged_device = env.get("DEVICE_ID").cloned().flatten();
        assert_eq!(
            auth_token, staged_device,
            "Credits mode must stage ANTHROPIC_AUTH_TOKEN == DEVICE_ID (one identity)"
        );
        assert_eq!(
            auth_token.as_deref(),
            Some(device_id.as_str()),
            "the staged Credits identity must be the machine device id"
        );
    }

    /// VAL-011: `CredentialSnapshot::pi_byok_slugs` produces the comma-separated
    /// billing-skip signal worker M1-E reads. Pure function — unit-testable
    /// without keychain access.
    #[test]
    fn pi_byok_slugs_joins_provider_list() {
        let snapshot = CredentialSnapshot {
            anthropic: None,
            pi_byok: vec![
                ("openrouter".to_string(), "or-key".to_string()),
                ("google".to_string(), "g-key".to_string()),
            ],
            connectors: vec![],
        };
        assert_eq!(snapshot.pi_byok_slugs(), "openrouter,google");
        assert_eq!(snapshot.pi_key("google"), Some("g-key"));
        assert_eq!(snapshot.pi_key("openai"), None);

        // Empty snapshot → empty slug list.
        let empty = CredentialSnapshot::default();
        assert_eq!(empty.pi_byok_slugs(), "");
    }

    /// VAL-011 (Google BYOK env-injection): drives `configure_sidecar_env`'s Pi
    /// loop directly with a hand-built snapshot to prove a Google BYOK key
    /// lands on `GEMINI_API_KEY` and the slug appears in `ORION_PI_BYOK`.
    ///
    /// This bypasses the keychain by reusing the snapshot path: we cannot
    /// inject a snapshot through `configure_sidecar_env`'s public signature, so
    /// this test asserts the contract at the `pi_key` / `pi_byok_slugs` seam
    /// (the exact values `configure_sidecar_env` forwards) — see the
    /// `pi_byok_slugs_joins_provider_list` test for the join, and this test for
    /// the env-var NAME mapping invariant against `PI_PROVIDER_ENV`.
    #[test]
    fn pi_provider_env_maps_google_to_gemini_api_key() {
        // The Rust mirror must map `google` → `GEMINI_API_KEY` (the name Pi's
        // model registry reads AND the `@google/genai` SDK convention).
        let google = PI_PROVIDER_ENV
            .iter()
            .find(|(slug, _)| *slug == "google")
            .expect("PI_PROVIDER_ENV must contain google");
        assert_eq!(
            google.1, "GEMINI_API_KEY",
            "google must map to GEMINI_API_KEY (Pi registry + @google/genai)"
        );
        // anthropic must NOT be in the generic Pi provider-key map; Pi handles
        // it through the dedicated Anthropic auth path instead.
        assert!(
            !PI_PROVIDER_ENV.iter().any(|(slug, _)| *slug == "anthropic"),
            "anthropic must never appear in PI_PROVIDER_ENV / ORION_PI_BYOK"
        );
    }

    #[test]
    fn provider_key_validation_is_exact_visible_ascii() {
        assert!(validate_opaque_provider_key("A-z_09.~!"));
        assert!(!validate_opaque_provider_key(""));
        assert!(!validate_opaque_provider_key(" leading"));
        assert!(!validate_opaque_provider_key("trailing "));
        assert!(!validate_opaque_provider_key("line\nbreak"));
        assert!(!validate_opaque_provider_key("non-ascii-\u{00a0}"));
        assert!(!validate_opaque_provider_key(&"a".repeat(8193)));
    }

    #[test]
    fn worker_absence_classifier_does_not_treat_unicode_space_as_absent() {
        assert_eq!(
            classify_worker_candidate(None),
            WorkerCandidateClass::Absent
        );
        for value in ["", " ", "\t\r\n"] {
            assert_eq!(
                classify_worker_candidate(Some(&value.to_string())),
                WorkerCandidateClass::Absent
            );
        }
        assert_eq!(
            classify_worker_candidate(Some(&"\u{00a0}".to_string())),
            WorkerCandidateClass::Invalid
        );
        assert_eq!(
            classify_worker_candidate(Some(&"valid-key".to_string())),
            WorkerCandidateClass::Valid
        );
    }

    #[test]
    fn azure_base_url_normalization_is_fail_closed() {
        for valid in [
            "https://resource.openai.azure.com",
            "https://resource.openai.azure.com:443/",
            "https://team.resource.cognitiveservices.azure.com/",
            "https://r-1.ai.azure.com/",
        ] {
            assert!(
                normalize_azure_openai_base_url(valid).is_some(),
                "expected valid Azure origin: {valid}"
            );
        }
        for invalid in [
            "http://resource.openai.azure.com/",
            "https://openai.azure.com/",
            "https://evilopenai.azure.com/",
            "https://resource.openai.azure.com:444/",
            "https://resource.openai.azure.com/path",
            "https://resource.openai.azure.com/?query=1",
            "https://user@resource.openai.azure.com/",
            "https://-bad.openai.azure.com/",
            "https://bad-.openai.azure.com/",
            "https://a..openai.azure.com/",
        ] {
            assert_eq!(
                normalize_azure_openai_base_url(invalid),
                None,
                "expected rejected Azure origin: {invalid}"
            );
        }
    }

    // -------------------------------------------------------------------------
    // G1 — connector BYO-key env forwarding
    // -------------------------------------------------------------------------

    /// The slug→env-var transform is uppercase + `-`→`_`, prefixed
    /// `ORION_CONNECTOR_`. This is the CONTRACT the catalog's `${VAR}` ref must
    /// match (mcp-loader expands the var by name).
    #[test]
    fn connector_env_var_uppercases_and_underscores() {
        assert_eq!(connector_env_var("notion"), "ORION_CONNECTOR_NOTION");
        assert_eq!(
            connector_env_var("microsoft-365"),
            "ORION_CONNECTOR_MICROSOFT_365"
        );
        assert_eq!(
            connector_env_var("cdata-connect-ai"),
            "ORION_CONNECTOR_CDATA_CONNECT_AI"
        );
    }

    /// `forward_connector_keys` stages each `(slug, key)` as its derived var on
    /// the command. This is the seam `configure_sidecar_env` calls (the snapshot
    /// itself is keychain-resolved, so this helper is the unit-testable point).
    #[test]
    fn forward_connector_keys_stages_each_as_orion_connector_var() {
        let mut cmd = Command::new("node");
        let connectors = vec![
            ("notion".to_string(), "secret_notion_key".to_string()),
            ("microsoft-365".to_string(), "ms365key".to_string()),
        ];
        forward_connector_keys(&mut cmd, &connectors);

        let env = staged_env(&cmd);
        assert_eq!(
            env.get("ORION_CONNECTOR_NOTION")
                .cloned()
                .flatten()
                .as_deref(),
            Some("secret_notion_key")
        );
        assert_eq!(
            env.get("ORION_CONNECTOR_MICROSOFT_365")
                .cloned()
                .flatten()
                .as_deref(),
            Some("ms365key")
        );
    }

    /// An empty connector list stages no `ORION_CONNECTOR_*` var.
    #[test]
    fn no_connectors_stages_no_connector_var() {
        let mut cmd = Command::new("node");
        forward_connector_keys(&mut cmd, &[]);
        let env = staged_env(&cmd);
        assert!(
            !env.keys().any(|k| k.starts_with("ORION_CONNECTOR_")),
            "empty connector snapshot must stage no ORION_CONNECTOR_* var"
        );
    }
}
