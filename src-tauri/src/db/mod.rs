//! Database Module
//!
//! Story 3.1: SQLite Database Initialization
//! Story 3.7/3.8: Atomic Transaction Support
//!
//! Handles database initialization, migrations, and health checks.
//! Uses rusqlite for atomic transactions (tauri-plugin-sql lacks transaction API).
//!
//! Architecture (pre-mortem mitigation):
//! - Schema creation: TypeScript via tauri-plugin-sql (src/db/index.ts)
//! - Atomic transactions: Rust via rusqlite (this module)
//! - Rust also ensures critical tables exist (migration 0002 for tool_permission_memory)
//!
//! The dormant profile-publication envelope is deliberately private:
//! ```compile_fail,E0603
//! use orion_butler_lib::db::active_database_publication::ProfileDatabasePublicationV1;
//! ```

use crate::memory::schema;
use crate::sidecar::types::{ActiveDatabaseAuthority, DatabaseFileIdentityV1};
pub(crate) use active_database_publication::ProfileDatabasePublicationV1;
#[cfg(test)]
use active_database_publication::{snapshot_for_test, ActiveDatabasePublicationState};
use active_database_publication::{PublishedActiveDatabaseAuthority, ACTIVE_DATABASE_AUTHORITY};
use rusqlite::{Connection, OpenFlags};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, RwLock};

mod active_database_publication;

// ---------------------------------------------------------------------------
// Global active DB path (Phase 1: Task Architecture Reform)
// ---------------------------------------------------------------------------

#[derive(Debug)]
struct ActiveDbFileIdentity {
    path: String,
    handle: same_file::Handle,
    file_identity: DatabaseFileIdentityV1,
}

#[derive(Debug)]
struct CandidateActiveDatabaseAuthority {
    authority: ActiveDatabaseAuthority,
    handle: same_file::Handle,
}

/// Linearizes profile-bound query dispatch against vault reconnect. A query
/// reserves its sidecar channel asynchronously, then holds this gate for the
/// synchronous open-handle read + serialization + permit fulfillment. A
/// reconnect holds it exclusively from path publication through connection
/// swap, so a dispatched payload belongs wholly to the old or new profile.
static ACTIVE_DB_DISPATCH_GATE: RwLock<()> = RwLock::new(());

#[cfg(test)]
static FORCE_ACTIVE_DB_ROLLBACK_FAILURE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(test)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ActiveDatabasePublicationGateEvent {
    Contended,
    Acquired,
}

#[cfg(test)]
std::thread_local! {
    static ACTIVE_DB_AFTER_MISSING_OPEN_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static ACTIVE_DB_AFTER_PUBLICATION_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static ACTIVE_DB_AFTER_CONNECTION_SWAP_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static ACTIVE_DB_PUBLICATION_GATE_EVENT_HOOK: std::cell::RefCell<Option<Box<dyn FnMut(ActiveDatabasePublicationGateEvent)>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn run_active_db_after_publication_hook() {
    ACTIVE_DB_AFTER_PUBLICATION_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().take() {
            hook();
        }
    });
}

#[cfg(test)]
fn run_active_db_after_connection_swap_hook() {
    ACTIVE_DB_AFTER_CONNECTION_SWAP_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().take() {
            hook();
        }
    });
}

#[cfg(test)]
fn run_active_db_publication_gate_event(event: ActiveDatabasePublicationGateEvent) {
    ACTIVE_DB_PUBLICATION_GATE_EVENT_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().as_mut() {
            hook(event);
        }
    });
}

#[cfg(test)]
fn run_active_db_publication_gate_acquired_event(_guard: &std::sync::RwLockReadGuard<'_, ()>) {
    run_active_db_publication_gate_event(ActiveDatabasePublicationGateEvent::Acquired);
}

fn rollback_active_connection(conn: &Connection) -> Result<(), rusqlite::Error> {
    #[cfg(test)]
    if FORCE_ACTIVE_DB_ROLLBACK_FAILURE.swap(false, std::sync::atomic::Ordering::SeqCst) {
        return Err(rusqlite::Error::InvalidQuery);
    }

    conn.execute_batch("ROLLBACK")
}

fn invalid_active_db_path(path: &str) -> rusqlite::Error {
    rusqlite::Error::InvalidPath(PathBuf::from(path))
}

fn resolve_active_db_path(db_path: &str) -> Result<String, rusqlite::Error> {
    let path = PathBuf::from(db_path);
    let file_name = path
        .file_name()
        .ok_or_else(|| invalid_active_db_path(db_path))?;
    let parent = path
        .parent()
        .filter(|candidate| !candidate.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    let canonical_parent = parent
        .canonicalize()
        .map_err(|_| invalid_active_db_path(db_path))?;
    canonical_parent
        .join(file_name)
        .into_os_string()
        .into_string()
        .map_err(|_| invalid_active_db_path(db_path))
}

#[cfg(unix)]
fn sqlite_connection_file_matches(conn: &Connection, _expected: &same_file::Handle) -> bool {
    let mut moved: std::os::raw::c_int = 1;
    // SAFETY: conn is borrowed for this synchronous call, so conn.handle() is
    // live. "main" is a static NUL-terminated name and `moved` is a writable,
    // aligned c_int. SQLite consumes both pointers without retaining them.
    let result = unsafe {
        rusqlite::ffi::sqlite3_file_control(
            conn.handle(),
            c"main".as_ptr(),
            rusqlite::ffi::SQLITE_FCNTL_HAS_MOVED,
            std::ptr::addr_of_mut!(moved).cast(),
        )
    };
    result == rusqlite::ffi::SQLITE_OK && moved == 0
}

#[cfg(windows)]
fn sqlite_connection_file_matches(conn: &Connection, expected: &same_file::Handle) -> bool {
    use std::ffi::c_void;
    use std::fs::File;
    use std::os::windows::io::{BorrowedHandle, RawHandle};

    let mut raw: RawHandle = std::ptr::null_mut();
    // SAFETY: conn remains live throughout this synchronous call; `raw` is a
    // writable RawHandle out-slot, whose address SQLite does not retain.
    let result = unsafe {
        rusqlite::ffi::sqlite3_file_control(
            conn.handle(),
            c"main".as_ptr(),
            rusqlite::ffi::SQLITE_FCNTL_WIN32_GET_HANDLE,
            std::ptr::addr_of_mut!(raw).cast::<c_void>(),
        )
    };
    if result != rusqlite::ffi::SQLITE_OK || raw.is_null() {
        return false;
    }

    // SAFETY: SQLite returned a non-null SQLite-owned HANDLE for the live
    // connection. This borrow never closes it; it is immediately duplicated,
    // and File::from below owns and closes only that independent duplicate.
    let borrowed = unsafe { BorrowedHandle::borrow_raw(raw) };
    let Ok(duplicate) = borrowed.try_clone_to_owned() else {
        return false;
    };
    let Ok(actual) = same_file::Handle::from_file(File::from(duplicate)) else {
        return false;
    };
    actual == *expected
}

#[cfg(not(any(unix, windows)))]
fn sqlite_connection_file_matches(_conn: &Connection, _expected: &same_file::Handle) -> bool {
    false
}

#[cfg(any(test, windows))]
fn windows_file_identity_components(
    volume_serial_number: u32,
    file_index_high: u32,
    file_index_low: u32,
) -> DatabaseFileIdentityV1 {
    let file_index = ((file_index_high as u64) << 32) | file_index_low as u64;
    DatabaseFileIdentityV1 {
        kind: "node-stat-v1".to_string(),
        dev: (volume_serial_number as u64).to_string(),
        ino: file_index.to_string(),
    }
}

#[cfg(any(test, windows))]
fn windows_filesystem_supports_node_stat_v1(filesystem_name: &str) -> bool {
    // BY_HANDLE_FILE_INFORMATION exposes only a 64-bit file index. That is the
    // complete NTFS identifier, but ReFS uses a 128-bit identifier and would be
    // truncated. Unknown filesystems are rejected rather than assumed safe.
    filesystem_name.eq_ignore_ascii_case("NTFS")
}

#[cfg(unix)]
fn database_file_identity_from_handle(
    handle: &same_file::Handle,
) -> Result<DatabaseFileIdentityV1, rusqlite::Error> {
    use std::os::unix::fs::MetadataExt;

    let metadata = handle
        .as_file()
        .metadata()
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    Ok(DatabaseFileIdentityV1 {
        kind: "node-stat-v1".to_string(),
        dev: metadata.dev().to_string(),
        ino: metadata.ino().to_string(),
    })
}

#[cfg(windows)]
fn database_file_identity_from_handle(
    handle: &same_file::Handle,
) -> Result<DatabaseFileIdentityV1, rusqlite::Error> {
    use std::mem::MaybeUninit;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, GetVolumeInformationByHandleW, BY_HANDLE_FILE_INFORMATION,
    };

    let raw_handle = handle.as_file().as_raw_handle() as _;
    let mut filesystem_name = [0_u16; 32];
    // SAFETY: the retained same-file handle is live for this synchronous call.
    // Only the filesystem-name out-buffer is requested; Windows does not retain
    // the handle or any pointer after the call returns.
    let volume_result = unsafe {
        GetVolumeInformationByHandleW(
            raw_handle,
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            filesystem_name.as_mut_ptr(),
            filesystem_name.len() as u32,
        )
    };
    if volume_result == 0 {
        return Err(rusqlite::Error::InvalidQuery);
    }
    let filesystem_name_length = filesystem_name
        .iter()
        .position(|code_unit| *code_unit == 0)
        .unwrap_or(filesystem_name.len());
    let filesystem_name = String::from_utf16(&filesystem_name[..filesystem_name_length])
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    if !windows_filesystem_supports_node_stat_v1(&filesystem_name) {
        return Err(rusqlite::Error::InvalidQuery);
    }

    let mut information = MaybeUninit::<BY_HANDLE_FILE_INFORMATION>::uninit();
    // SAFETY: the retained same-file handle is live for this synchronous call,
    // and `information` is a writable out-slot initialized by a successful API
    // return. Windows does not retain either pointer.
    let result = unsafe { GetFileInformationByHandle(raw_handle, information.as_mut_ptr()) };
    if result == 0 {
        return Err(rusqlite::Error::InvalidQuery);
    }
    // SAFETY: a nonzero GetFileInformationByHandle result initializes the full
    // BY_HANDLE_FILE_INFORMATION structure.
    let information = unsafe { information.assume_init() };
    Ok(windows_file_identity_components(
        information.dwVolumeSerialNumber,
        information.nFileIndexHigh,
        information.nFileIndexLow,
    ))
}

#[cfg(not(any(unix, windows)))]
fn database_file_identity_from_handle(
    _handle: &same_file::Handle,
) -> Result<DatabaseFileIdentityV1, rusqlite::Error> {
    Err(rusqlite::Error::InvalidQuery)
}

fn is_valid_database_instance_id(instance_id: &str) -> bool {
    instance_id.len() == 64
        && instance_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}

pub(crate) fn read_database_instance_id(conn: &Connection) -> Result<String, rusqlite::Error> {
    let mut statement = conn
        .prepare("SELECT singleton, instance_id FROM orion_database_identity ORDER BY singleton")?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else {
        return Err(rusqlite::Error::InvalidQuery);
    };
    let singleton = row.get::<_, i64>(0)?;
    let instance_id = row.get::<_, String>(1)?;
    if rows.next()?.is_some() || singleton != 1 || !is_valid_database_instance_id(&instance_id) {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(instance_id)
}

const DATABASE_IDENTITY_TRIGGER_DEFINITIONS: [(&str, &str); 3] = [
    (
        "trg_orion_database_identity_insert_immutable",
        r#"CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_insert_immutable
           BEFORE INSERT ON orion_database_identity
           FOR EACH ROW
           WHEN EXISTS (SELECT 1 FROM orion_database_identity)
           BEGIN
             SELECT RAISE(ABORT, 'Orion database identity is immutable');
           END;"#,
    ),
    (
        "trg_orion_database_identity_update_immutable",
        r#"CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_update_immutable
           BEFORE UPDATE ON orion_database_identity
           FOR EACH ROW
           BEGIN
             SELECT RAISE(ABORT, 'Orion database identity is immutable');
           END;"#,
    ),
    (
        "trg_orion_database_identity_delete_immutable",
        r#"CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_delete_immutable
           BEFORE DELETE ON orion_database_identity
           FOR EACH ROW
           BEGIN
             SELECT RAISE(ABORT, 'Orion database identity is immutable');
           END;"#,
    ),
];

#[derive(Clone, Copy, Eq, PartialEq)]
enum SqlCanonicalizationState {
    Normal,
    SingleQuote,
    DoubleQuote,
    Backtick,
    Bracket,
    LineComment,
    BlockComment,
}

fn is_sql_whitespace(character: char) -> bool {
    matches!(
        character,
        ' ' | '\t' | '\n' | '\r' | '\u{000b}' | '\u{000c}'
    )
}

fn canonicalize_database_identity_trigger_sql(sql: &str) -> String {
    let characters = sql.chars().collect::<Vec<_>>();
    let mut state = SqlCanonicalizationState::Normal;
    let mut output = String::with_capacity(sql.len());
    let mut pending_whitespace = false;
    let mut index = 0;

    while index < characters.len() {
        let character = characters[index];
        let next = characters.get(index + 1).copied();

        if state == SqlCanonicalizationState::Normal {
            if is_sql_whitespace(character) {
                pending_whitespace = true;
                index += 1;
                continue;
            }
            if pending_whitespace && !output.is_empty() {
                output.push(' ');
            }
            pending_whitespace = false;
            match (character, next) {
                ('\'', _) => state = SqlCanonicalizationState::SingleQuote,
                ('"', _) => state = SqlCanonicalizationState::DoubleQuote,
                ('`', _) => state = SqlCanonicalizationState::Backtick,
                ('[', _) => state = SqlCanonicalizationState::Bracket,
                ('-', Some('-')) => {
                    output.push_str("--");
                    index += 2;
                    state = SqlCanonicalizationState::LineComment;
                    continue;
                }
                ('/', Some('*')) => {
                    output.push_str("/*");
                    index += 2;
                    state = SqlCanonicalizationState::BlockComment;
                    continue;
                }
                _ => {}
            }
            output.push(character);
            index += 1;
            continue;
        }

        output.push(character);
        if state == SqlCanonicalizationState::LineComment {
            if matches!(character, '\n' | '\r') {
                state = SqlCanonicalizationState::Normal;
            }
            index += 1;
            continue;
        }
        if state == SqlCanonicalizationState::BlockComment {
            if character == '*' && next == Some('/') {
                output.push('/');
                index += 2;
                state = SqlCanonicalizationState::Normal;
            } else {
                index += 1;
            }
            continue;
        }

        let closing_delimiter = match state {
            SqlCanonicalizationState::SingleQuote => '\'',
            SqlCanonicalizationState::DoubleQuote => '"',
            SqlCanonicalizationState::Backtick => '`',
            SqlCanonicalizationState::Bracket => ']',
            SqlCanonicalizationState::Normal
            | SqlCanonicalizationState::LineComment
            | SqlCanonicalizationState::BlockComment => unreachable!(),
        };
        if character == closing_delimiter {
            if next == Some(closing_delimiter) {
                output.push(closing_delimiter);
                index += 2;
                continue;
            }
            state = SqlCanonicalizationState::Normal;
        }
        index += 1;
    }

    let mut canonical = output.trim_matches(is_sql_whitespace).to_string();
    const CONDITIONAL_PREFIX: &str = "CREATE TRIGGER IF NOT EXISTS ";
    if let Some(suffix) = canonical.strip_prefix(CONDITIONAL_PREFIX) {
        canonical = format!("CREATE TRIGGER {suffix}");
    }
    if canonical.ends_with(';') {
        canonical.pop();
        canonical = canonical.trim_matches(is_sql_whitespace).to_string();
    }
    canonical
}

fn attest_canonical_database_identity_triggers(
    conn: &Connection,
    expected_instance_id: &str,
) -> Result<(), rusqlite::Error> {
    let mut statement = conn.prepare(
        "SELECT name, tbl_name, sql
         FROM sqlite_master
         WHERE type = 'trigger'
           AND (
             tbl_name = 'orion_database_identity' OR
             name IN (
               'trg_orion_database_identity_insert_immutable',
               'trg_orion_database_identity_update_immutable',
               'trg_orion_database_identity_delete_immutable'
             )
           )
         ORDER BY name",
    )?;
    let triggers = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    if triggers.len() != DATABASE_IDENTITY_TRIGGER_DEFINITIONS.len() {
        return Err(rusqlite::Error::InvalidQuery);
    }
    for (expected_name, expected_sql) in DATABASE_IDENTITY_TRIGGER_DEFINITIONS {
        let Some((_, table_name, Some(actual_sql))) = triggers
            .iter()
            .find(|(actual_name, _, _)| actual_name == expected_name)
        else {
            return Err(rusqlite::Error::InvalidQuery);
        };
        if table_name != "orion_database_identity"
            || canonicalize_database_identity_trigger_sql(actual_sql)
                != canonicalize_database_identity_trigger_sql(expected_sql)
        {
            return Err(rusqlite::Error::InvalidQuery);
        }
    }
    if read_database_instance_id(conn)? != expected_instance_id {
        return Err(rusqlite::Error::InvalidQuery);
    }
    Ok(())
}

fn verify_database_identity_is_immutable(
    conn: &Connection,
    expected_instance_id: &str,
) -> Result<(), rusqlite::Error> {
    let mutations = [
        (
            "update",
            "UPDATE orion_database_identity
             SET instance_id = lower(hex(randomblob(32)))
             WHERE singleton = 1;",
        ),
        (
            "delete",
            "DELETE FROM orion_database_identity WHERE singleton = 1;",
        ),
        (
            "replace",
            "INSERT OR REPLACE INTO orion_database_identity (singleton, instance_id)
             VALUES (1, lower(hex(randomblob(32))));",
        ),
    ];

    for (name, sql) in mutations {
        let savepoint = format!("orion_identity_{name}_probe");
        conn.execute_batch(&format!("SAVEPOINT {savepoint};"))?;
        let rejected = conn.execute_batch(sql).is_err();
        conn.execute_batch(&format!(
            "ROLLBACK TO SAVEPOINT {savepoint}; RELEASE SAVEPOINT {savepoint};"
        ))?;
        if !rejected || read_database_instance_id(conn)? != expected_instance_id {
            return Err(rusqlite::Error::InvalidQuery);
        }
    }
    Ok(())
}

fn connection_matches_identity(conn: &Connection, expected: &ActiveDbFileIdentity) -> bool {
    let Ok(before) = capture_existing_active_db_handle(&expected.path) else {
        return false;
    };
    let Ok(before_identity) = database_file_identity_from_handle(&before) else {
        return false;
    };
    if before != expected.handle
        || before_identity != expected.file_identity
        || !sqlite_connection_file_matches(conn, &expected.handle)
    {
        return false;
    }
    capture_existing_active_db_handle(&expected.path).is_ok_and(|after| {
        after == expected.handle
            && database_file_identity_from_handle(&after)
                .is_ok_and(|identity| identity == expected.file_identity)
    })
}

fn connection_matches_published_authority(
    conn: &Connection,
    expected: &PublishedActiveDatabaseAuthority,
) -> bool {
    let authority = &expected.envelope.authority;
    connection_matches_authority_parts(conn, authority, &expected.handle)
}

fn connection_matches_candidate_authority(
    conn: &Connection,
    expected: &CandidateActiveDatabaseAuthority,
) -> bool {
    connection_matches_authority_parts(conn, &expected.authority, &expected.handle)
}

fn connection_matches_authority_parts(
    conn: &Connection,
    authority: &ActiveDatabaseAuthority,
    handle: &same_file::Handle,
) -> bool {
    let Ok(before) = capture_existing_active_db_handle(&authority.database_path) else {
        return false;
    };
    let Ok(before_identity) = database_file_identity_from_handle(&before) else {
        return false;
    };
    if before != *handle
        || before_identity != authority.file_identity
        || !sqlite_connection_file_matches(conn, handle)
        || read_database_instance_id(conn).ok().as_deref()
            != Some(authority.database_instance_id.as_str())
    {
        return false;
    }
    capture_existing_active_db_handle(&authority.database_path).is_ok_and(|after| {
        after == *handle
            && database_file_identity_from_handle(&after)
                .is_ok_and(|identity| identity == authority.file_identity)
    })
}

#[cfg(test)]
fn active_db_file_identity_matches(active_db_path: &str) -> bool {
    let Ok(candidate) = capture_existing_active_db_handle(active_db_path) else {
        return false;
    };
    let publication = ACTIVE_DATABASE_AUTHORITY.lock().ok();
    publication
        .as_ref()
        .and_then(|state| state.current.as_ref())
        .is_some_and(|expected| {
            expected.envelope.authority.database_path == active_db_path
                && expected.handle == candidate
        })
}

fn repair_non_autocommit_connection(conn: &Connection) -> Result<(), String> {
    for _ in 0..2 {
        if conn.is_autocommit() {
            return Ok(());
        }
        let _ = rollback_active_connection(conn);
    }
    if conn.is_autocommit() {
        Ok(())
    } else {
        Err("Database temporarily unavailable".to_string())
    }
}

fn commit_verified_active_db_publication(
    conn: &Connection,
    candidate: CandidateActiveDatabaseAuthority,
    _dispatch_guard: &std::sync::RwLockWriteGuard<'_, ()>,
) -> Result<ProfileDatabasePublicationV1, rusqlite::Error> {
    // Lock order is part of the profile authority contract:
    // dispatch gate -> connection mutex (reconnect only) -> publication.
    let mut state = ACTIVE_DATABASE_AUTHORITY
        .lock()
        .map_err(|_| rusqlite::Error::InvalidQuery)?;
    if let Some(current) = state.current.as_ref() {
        if current.envelope.authority == candidate.authority {
            if !connection_matches_published_authority(conn, current) {
                return Err(invalid_active_db_path(&candidate.authority.database_path));
            }
            return Ok(current.envelope.clone());
        }
    }

    // Reserve before verification. A failed candidate may consume a number,
    // but the high-water mark is never decremented or reused.
    let profile_generation = state.reserve_generation()?;

    #[cfg(test)]
    run_active_db_after_publication_hook();

    let candidate_path = candidate.authority.database_path.clone();
    if !connection_matches_candidate_authority(conn, &candidate) {
        return Err(invalid_active_db_path(&candidate_path));
    }

    let envelope = ProfileDatabasePublicationV1 {
        schema_version: 1,
        profile_generation: profile_generation.to_string(),
        authority: candidate.authority,
    };
    // Environment is a compatibility projection of the already-verified
    // publication. Neither it nor `current` changes before verification.
    std::env::set_var("ORION_DB_PATH", &candidate_path);
    state.current = Some(PublishedActiveDatabaseAuthority {
        envelope: envelope.clone(),
        handle: candidate.handle,
    });
    Ok(envelope)
}

fn build_active_database_publication(
    conn: &Connection,
    identity: ActiveDbFileIdentity,
) -> Result<CandidateActiveDatabaseAuthority, rusqlite::Error> {
    let database_instance_id = read_database_instance_id(conn)?;
    let ActiveDbFileIdentity {
        path,
        handle,
        file_identity,
    } = identity;
    Ok(CandidateActiveDatabaseAuthority {
        authority: ActiveDatabaseAuthority {
            schema_version: 1,
            database_path: path,
            file_identity,
            database_instance_id,
        },
        handle,
    })
}

/// Compatibility publisher for legacy tests/callers. Unlike the old path-only
/// setter, this publishes only after constructing and verifying a complete
/// database authority from a live connection.
pub fn set_active_db_path(path: &str) -> Result<(), String> {
    let resolved_path =
        resolve_active_db_path(path).map_err(|_| "Database temporarily unavailable".to_string())?;
    let (conn, identity) = prepare_verified_active_connection(&resolved_path)
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    DbState::ensure_required_tables(&conn)
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    let publication = build_active_database_publication(&conn, identity)
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    let dispatch_guard = ACTIVE_DB_DISPATCH_GATE
        .write()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    commit_verified_active_db_publication(&conn, publication, &dispatch_guard)
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    Ok(())
}

/// Snapshot the exact active profile publication for one host birth or query.
/// The shared read gate linearizes the snapshot against reconnect's exclusive
/// publication-and-connection swap.
pub(crate) fn get_active_database_publication() -> Result<ProfileDatabasePublicationV1, String> {
    #[cfg(test)]
    if matches!(
        ACTIVE_DB_DISPATCH_GATE.try_read(),
        Err(std::sync::TryLockError::WouldBlock)
    ) {
        run_active_db_publication_gate_event(ActiveDatabasePublicationGateEvent::Contended);
    }
    let _dispatch_guard = ACTIVE_DB_DISPATCH_GATE
        .read()
        .map_err(|_| "Database temporarily unavailable".to_string())?;
    #[cfg(test)]
    run_active_db_publication_gate_acquired_event(&_dispatch_guard);
    active_database_publication::snapshot()
}

#[cfg(test)]
fn clear_active_database_authority() {
    if let Ok(mut state) = ACTIVE_DATABASE_AUTHORITY.lock() {
        state.current = None;
    }
}

/// Get the active DB path from the atomic publication, then fall back to the
/// process-environment compatibility path for legacy raw-SQL consumers.
pub fn get_active_db_path() -> Result<String, String> {
    {
        let guard = ACTIVE_DATABASE_AUTHORITY
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        if let Some(published) = guard.current.as_ref() {
            return Ok(published.envelope.authority.database_path.clone());
        }
    }
    // Fallback to env var (set at boot, before vault activation)
    std::env::var("ORION_DB_PATH").map_err(|_| "No active DB path set".to_string())
}

/// Database configuration constants
pub mod config {
    /// Database filename
    pub const DB_FILENAME: &str = "orion.db";
}

/// Open a database connection with standard PRAGMAs (WAL, busy_timeout, synchronous).
///
/// Use this instead of bare `Connection::open()` to ensure all connections
/// have busy_timeout set. Without it, concurrent writes fail instantly with
/// "database is locked".
///
/// busy_timeout MUST stay BELOW the 8s memory-invoke ceiling in
/// `sidecar/registry/routing.rs` (the `timeout(Duration::from_secs(8), ...)`
/// wrapping every InvokeMemoryRequest). If it exceeds the ceiling, a
/// lock-contended PARA/memory write waits past 8s and is guillotined with an
/// opaque "Memory invoke timed out after 8s" instead of resolving (or returning
/// a clean SQLITE_BUSY) within budget. 6s leaves ~2s headroom for the query
/// under the 8s ceiling, and is still far above any realistic WAL lock hold.
fn apply_standard_pragmas(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "busy_timeout", 6000)?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    Ok(())
}

pub fn open_with_pragmas(db_path: &str) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open(db_path)?;
    apply_standard_pragmas(&conn)?;
    Ok(conn)
}

fn open_existing_active_connection(db_path: &str) -> Result<Connection, rusqlite::Error> {
    Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
}

#[cfg(test)]
fn open_existing_with_pragmas(db_path: &str) -> Result<Connection, rusqlite::Error> {
    let conn = open_existing_active_connection(db_path)?;
    apply_standard_pragmas(&conn)?;
    Ok(conn)
}

fn active_db_open_options(create_new: bool) -> std::fs::OpenOptions {
    let mut options = std::fs::OpenOptions::new();
    options.read(true).write(true).create_new(create_new);

    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }

    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }

    options
}

fn active_db_file_is_safe(file: &std::fs::File) -> bool {
    let Ok(metadata) = file.metadata() else {
        return false;
    };
    if !metadata.is_file() {
        return false;
    }

    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
        {
            return false;
        }
    }

    true
}

fn open_active_db_identity_file(
    db_path: &str,
    create_new: bool,
) -> Result<std::fs::File, rusqlite::Error> {
    let file = active_db_open_options(create_new)
        .open(db_path)
        .map_err(|_| invalid_active_db_path(db_path))?;
    validate_active_db_identity_file(db_path, file)
}

fn validate_active_db_identity_file(
    db_path: &str,
    file: std::fs::File,
) -> Result<std::fs::File, rusqlite::Error> {
    if !active_db_file_is_safe(&file) {
        return Err(invalid_active_db_path(db_path));
    }
    Ok(file)
}

fn capture_existing_active_db_handle(db_path: &str) -> Result<same_file::Handle, rusqlite::Error> {
    let file = open_active_db_identity_file(db_path, false)?;
    same_file::Handle::from_file(file).map_err(|_| invalid_active_db_path(db_path))
}

fn capture_or_create_active_db_identity(
    db_path: &str,
) -> Result<ActiveDbFileIdentity, rusqlite::Error> {
    let file = match active_db_open_options(false).open(db_path) {
        Ok(file) => validate_active_db_identity_file(db_path, file)?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            #[cfg(test)]
            ACTIVE_DB_AFTER_MISSING_OPEN_HOOK.with(|slot| {
                if let Some(hook) = slot.borrow_mut().take() {
                    hook();
                }
            });
            open_active_db_identity_file(db_path, true)?
        }
        Err(_) => return Err(invalid_active_db_path(db_path)),
    };
    let handle = same_file::Handle::from_file(file).map_err(|_| invalid_active_db_path(db_path))?;
    let file_identity =
        database_file_identity_from_handle(&handle).map_err(|_| invalid_active_db_path(db_path))?;
    Ok(ActiveDbFileIdentity {
        path: db_path.to_string(),
        handle,
        file_identity,
    })
}

fn prepare_verified_active_connection(
    db_path: &str,
) -> Result<(Connection, ActiveDbFileIdentity), rusqlite::Error> {
    let resolved_path = resolve_active_db_path(db_path)?;
    let identity = capture_or_create_active_db_identity(&resolved_path)?;
    let conn = open_existing_active_connection(&resolved_path)?;
    if !connection_matches_identity(&conn, &identity) {
        return Err(invalid_active_db_path(&resolved_path));
    }
    apply_standard_pragmas(&conn)?;
    if !connection_matches_identity(&conn, &identity) {
        return Err(invalid_active_db_path(&resolved_path));
    }
    Ok((conn, identity))
}

/// Rust-side early ensure for migration 0063. Tauri commands can execute
/// before the TypeScript migration runner completes, so the immutable identity
/// and all guards must exist before any active authority is published.
fn ensure_active_database_identity(conn: &Connection) -> Result<String, rusqlite::Error> {
    let has_migration_table = conn.query_row(
        "SELECT EXISTS(
           SELECT 1 FROM sqlite_master
           WHERE type = 'table' AND name = 'schema_migrations'
         )",
        [],
        |row| row.get::<_, bool>(0),
    )?;
    let stamped = has_migration_table
        && conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = 63)",
            [],
            |row| row.get::<_, bool>(0),
        )?;

    // A version-63 stamp is a claim that the durable identity already exists.
    // Validate it before any CREATE/INSERT so boot or reconnect cannot silently
    // mint a replacement identity for a corrupted stamped database.
    if stamped {
        read_database_instance_id(conn)?;
    } else {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS orion_database_identity (
              singleton INTEGER PRIMARY KEY NOT NULL
                CHECK (singleton = 1),
              instance_id TEXT NOT NULL UNIQUE
                CHECK (
                  length(instance_id) = 64 AND
                  instance_id = lower(instance_id) AND
                  instance_id NOT GLOB '*[^0-9a-f]*'
                )
            ) WITHOUT ROWID;

            INSERT INTO orion_database_identity (singleton, instance_id)
            SELECT 1, lower(hex(randomblob(32)))
            WHERE NOT EXISTS (SELECT 1 FROM orion_database_identity);
            "#,
        )?;
    }

    let instance_id = read_database_instance_id(conn)?;
    for (_, trigger_sql) in DATABASE_IDENTITY_TRIGGER_DEFINITIONS {
        conn.execute_batch(trigger_sql)?;
    }

    // Read the durable definitions before executing rollback-only probes. The
    // catalog rejects conditional, squatted, wrong-table, and extra guards;
    // same-connection mutation probes remain defense in depth.
    attest_canonical_database_identity_triggers(conn, &instance_id)?;
    verify_database_identity_is_immutable(conn, &instance_id)?;
    Ok(instance_id)
}

/// Open a read-only database connection with busy_timeout.
///
/// Same as `open_with_pragmas` but with SQLITE_OPEN_READ_ONLY flag.
/// Used by query-only commands (e.g., PARA search).
pub fn open_readonly_with_pragmas(db_path: &str) -> Result<Connection, rusqlite::Error> {
    let conn = Connection::open_with_flags(
        db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.pragma_update(None, "busy_timeout", 15000)?;
    Ok(conn)
}

/// Database state for atomic transactions (Story 3.8)
///
/// Ensures critical tables exist that Rust commands depend on.
/// TypeScript also runs migrations, but Rust ensures its dependencies are met.
pub struct DbState {
    pub conn: Arc<Mutex<Connection>>,
}

impl DbState {
    /// Open database connection with WAL mode and ensure required tables exist
    ///
    /// Creates tables needed by Rust commands if they don't exist.
    /// This handles the race condition where Rust commands may be called
    /// before TypeScript migrations complete.
    pub fn new(db_path: &str) -> Result<Self, rusqlite::Error> {
        // Register sqlite-vec extension BEFORE opening connection (Epic 6)
        // Uses sqlite3_auto_extension so all future connections get vec0.
        schema::register_sqlite_vec();

        let (conn, identity) = prepare_verified_active_connection(db_path)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;

        // Ensure tables required by Rust commands exist
        Self::ensure_required_tables(&conn)?;

        // Create memory tables (Epic 6, Phase 0)
        if let Err(e) = schema::ensure_memory_tables(&conn) {
            eprintln!("[DB] Memory tables init failed (non-fatal): {}", e);
        }

        if !connection_matches_identity(&conn, &identity) {
            return Err(invalid_active_db_path(db_path));
        }
        let publication = build_active_database_publication(&conn, identity)?;
        let dispatch_guard = ACTIVE_DB_DISPATCH_GATE
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        commit_verified_active_db_publication(&conn, publication, &dispatch_guard)?;
        drop(dispatch_guard);

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    /// Ensure tables required by Rust commands exist
    ///
    /// Migration 0002: tool_permission_memory table
    /// Retained read-only for the one-release permission rollback window.
    fn ensure_required_tables(conn: &Connection) -> Result<(), rusqlite::Error> {
        // Create schema_migrations table if it doesn't exist
        conn.execute(
            r#"
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL DEFAULT (datetime('now'))
            )
            "#,
            [],
        )?;

        ensure_active_database_identity(conn)?;

        // #587 Phase B (D3): the Unrestricted consent gate in send_message reads
        // this table on every query, so Rust creates it defensively (same DDL
        // as migration 0064; both IF NOT EXISTS).
        crate::unrestricted_consent::ensure_table(conn)?;

        // #587 Phase C2 (D2): operation-bound path grants ride in every query
        // authority; created defensively (same DDL as migration 0065).
        crate::path_grants::ensure_table(conn)?;

        // Migration 0002: tool_permission_memory table
        // This is idempotent - IF NOT EXISTS makes it safe to run multiple times
        conn.execute(
            r#"
            CREATE TABLE IF NOT EXISTS tool_permission_memory (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tool_name TEXT NOT NULL,
                input_pattern TEXT,
                decision TEXT NOT NULL CHECK (decision IN ('allow', 'deny')),
                scope TEXT NOT NULL CHECK (scope IN ('session', 'permanent')),
                session_id TEXT,
                created_at TEXT DEFAULT (datetime('now')),
                updated_at TEXT DEFAULT (datetime('now')),
                UNIQUE(tool_name, scope, session_id)
            )
            "#,
            [],
        )?;

        // Create index for fast lookups
        conn.execute(
            r#"
            CREATE INDEX IF NOT EXISTS idx_tool_memory_lookup
                ON tool_permission_memory(tool_name, session_id)
            "#,
            [],
        )?;

        // Record migration version (idempotent)
        conn.execute(
            "INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (2, datetime('now'))",
            [],
        )?;

        eprintln!("[DB] Ensured tool_permission_memory table exists");

        // Migration: mcp_tool_permissions table (IMPL-8)
        // Uses '__global__' sentinel instead of NULL for project_path so that
        // the UNIQUE constraint works correctly with SQLite's UPSERT
        // (SQLite treats NULL != NULL, breaking ON CONFLICT for global perms).
        conn.execute(
            r#"
            CREATE TABLE IF NOT EXISTS mcp_tool_permissions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                server_name TEXT NOT NULL,
                tool_name TEXT NOT NULL,
                permission TEXT NOT NULL DEFAULT 'ask' CHECK (permission IN ('allow', 'ask', 'block')),
                project_path TEXT NOT NULL DEFAULT '__global__',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(server_name, tool_name, project_path)
            )
            "#,
            [],
        )?;

        // IMPL-2 migration: backfill NULL project_path → '__global__'
        // Safe to run repeatedly — UPDATE WHERE ... IS NULL is idempotent
        conn.execute(
            "UPDATE mcp_tool_permissions SET project_path = '__global__' WHERE project_path IS NULL",
            [],
        )?;

        conn.execute(
            r#"
            CREATE INDEX IF NOT EXISTS idx_tool_perm_server
                ON mcp_tool_permissions(server_name)
            "#,
            [],
        )?;

        conn.execute(
            r#"
            CREATE INDEX IF NOT EXISTS idx_tool_perm_server_tool
                ON mcp_tool_permissions(server_name, tool_name)
            "#,
            [],
        )?;

        eprintln!("[DB] Ensured mcp_tool_permissions table exists");

        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS tool_access_rules (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tool_key TEXT NOT NULL,
                decision TEXT NOT NULL CHECK (decision IN ('allow', 'block')),
                scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'global')),
                project_path TEXT NOT NULL,
                state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('pending', 'active', 'disabled')),
                request_id TEXT,
                source TEXT NOT NULL DEFAULT 'migrated' CHECK (source IN ('migrated', 'prompt', 'settings')),
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(tool_key, project_path),
                UNIQUE(request_id)
            );
            CREATE INDEX IF NOT EXISTS idx_tool_access_lookup
                ON tool_access_rules(tool_key, project_path, state);
            CREATE INDEX IF NOT EXISTS idx_tool_access_scope
                ON tool_access_rules(scope_kind, project_path, state);
            CREATE INDEX IF NOT EXISTS idx_tool_access_effective_snapshot
                ON tool_access_rules(project_path, state, tool_key);
            "#,
        )?;

        let has_access_rule_source = {
            let mut stmt = conn.prepare("PRAGMA table_info(tool_access_rules)")?;
            let columns = stmt.query_map([], |row| row.get::<_, String>(1))?;
            let found = columns.filter_map(Result::ok).any(|name| name == "source");
            found
        };
        if !has_access_rule_source {
            conn.execute(
                "ALTER TABLE tool_access_rules ADD COLUMN source TEXT NOT NULL DEFAULT 'migrated' CHECK (source IN ('migrated', 'prompt', 'settings'))",
                [],
            )?;
        }

        Ok(())
    }

    /// Run one synchronous dispatch-critical operation against the exact
    /// active connection and path while vault reconnect is excluded.
    /// Callers must complete all async channel reservation before entering and
    /// must not await inside `operation`.
    #[cfg(test)]
    pub(crate) fn with_stable_active_connection<T>(
        &self,
        operation: impl FnOnce(&Connection, &str) -> Result<T, String>,
    ) -> Result<T, String> {
        self.with_stable_active_connection_then(
            |conn, publication| operation(conn, &publication.authority.database_path),
            Ok,
        )
    }

    /// Prepare a dispatch payload from one verified database authority, verify
    /// that same authority again after preparation, then synchronously commit
    /// (normally enqueue) while reconnect remains excluded. The commit closure
    /// is never invoked when payload preparation retargets the active path,
    /// mutates the singleton, leaks a transaction, or changes publication.
    pub(crate) fn with_stable_active_connection_then<P, T>(
        &self,
        prepare: impl FnOnce(&Connection, &ProfileDatabasePublicationV1) -> Result<P, String>,
        commit: impl FnOnce(P) -> Result<T, String>,
    ) -> Result<T, String> {
        let _dispatch_guard = ACTIVE_DB_DISPATCH_GATE
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let conn = self
            .conn
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?;
        let active_database_publication = {
            let publication = ACTIVE_DATABASE_AUTHORITY
                .lock()
                .map_err(|_| "Database temporarily unavailable".to_string())?;
            let Some(published) = publication.current.as_ref() else {
                return Err("Database temporarily unavailable".to_string());
            };
            if !connection_matches_published_authority(&conn, published) {
                return Err("Database temporarily unavailable".to_string());
            }
            published.envelope.clone()
        };
        if !conn.is_autocommit() {
            repair_non_autocommit_connection(&conn)?;
            return Err("Database temporarily unavailable".to_string());
        }

        let prepared = prepare(&conn, &active_database_publication);
        if !conn.is_autocommit() {
            repair_non_autocommit_connection(&conn)?;
            return Err("Database temporarily unavailable".to_string());
        }
        let prepared = prepared?;
        let final_authority_matches = ACTIVE_DATABASE_AUTHORITY
            .lock()
            .map_err(|_| "Database temporarily unavailable".to_string())?
            .current
            .as_ref()
            .is_some_and(|published| {
                published.envelope == active_database_publication
                    && connection_matches_published_authority(&conn, published)
            });
        if !final_authority_matches {
            return Err("Database temporarily unavailable".to_string());
        }
        commit(prepared)
    }

    /// Reconnect to a different database path (vault switching).
    ///
    /// Opens a new connection to the specified path, applies PRAGMAs,
    /// ensures required tables, and replaces the current connection.
    /// All holders of `Arc<Mutex<Connection>>` clones will see the new
    /// connection since they share the same Arc.
    pub fn reconnect(&self, db_path: &str) -> Result<(), rusqlite::Error> {
        let (new_conn, identity) = prepare_verified_active_connection(db_path)?;
        new_conn.pragma_update(None, "foreign_keys", "ON")?;

        Self::ensure_required_tables(&new_conn)?;

        if !connection_matches_identity(&new_conn, &identity) {
            return Err(invalid_active_db_path(db_path));
        }
        let publication = build_active_database_publication(&new_conn, identity)?;

        let _dispatch_guard = ACTIVE_DB_DISPATCH_GATE
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());

        // Swap the connection. unwrap_or_else recovers from a poisoned mutex —
        // safe here because we're replacing the connection entirely.
        let mut guard = self
            .conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !connection_matches_candidate_authority(&new_conn, &publication) {
            return Err(invalid_active_db_path(db_path));
        }
        let old_conn = std::mem::replace(&mut *guard, new_conn);
        #[cfg(test)]
        run_active_db_after_connection_swap_hook();
        if let Err(error) =
            commit_verified_active_db_publication(&guard, publication, &_dispatch_guard)
        {
            *guard = old_conn;
            return Err(error);
        }
        drop(old_conn);

        // Publish only after the matching connection is installed. Memory
        // schema repair can enqueue background reindex work that resolves the
        // active path independently, so it must observe the completed pair.
        if let Err(e) = schema::ensure_memory_tables(&guard) {
            eprintln!(
                "[DB] Memory tables init failed during reconnect (non-fatal): {}",
                e
            );
        }

        eprintln!("[DB] Reconnected to vault database: {}", db_path);
        Ok(())
    }
}

#[cfg(test)]
mod active_db_dispatch_tests {
    use super::*;
    use std::sync::{mpsc, Arc, Mutex};
    use std::time::Duration;

    static TEST_MUTEX: Mutex<()> = Mutex::new(());

    fn restore_active_db_state(saved_active_path: Option<String>, saved_env_path: Option<String>) {
        match saved_active_path {
            Some(path) => set_active_db_path(&path).expect("restore active database publication"),
            None => clear_active_database_authority(),
        }
        match saved_env_path {
            Some(path) => std::env::set_var("ORION_DB_PATH", path),
            None => std::env::remove_var("ORION_DB_PATH"),
        }
    }

    #[derive(Clone, Copy, Debug)]
    enum StampedIdentityCorruption {
        MissingTable,
        EmptyTable,
        NoOpGuards,
        ConditionalUpdateGuard,
        WrongTableAndExtraGuard,
    }

    #[test]
    fn identity_trigger_canonicalizer_preserves_quoted_bytes_and_doubled_delimiters() {
        let cases = [
            ("SELECT 'a  ''b'", "SELECT 'a ''b'"),
            ("SELECT 'a\nb'", "SELECT 'a b'"),
            ("SELECT \"a  \"\"b\"", "SELECT \"a \"\"b\""),
            ("SELECT `a  ``b`", "SELECT `a ``b`"),
            ("SELECT [a  ]]b]", "SELECT [a ]]b]"),
        ];
        for (preserved, changed) in cases {
            let wrap = |body: &str| {
                format!(
                    "CREATE TRIGGER IF NOT EXISTS quoted_guard BEFORE UPDATE ON guarded BEGIN {body}; END;"
                )
            };
            let canonical = canonicalize_database_identity_trigger_sql(&wrap(preserved));
            assert!(canonical.contains(preserved));
            assert_ne!(
                canonical,
                canonicalize_database_identity_trigger_sql(&wrap(changed))
            );
        }
        assert_eq!(
            canonicalize_database_identity_trigger_sql(
                "  CREATE   TRIGGER IF NOT EXISTS guard BEFORE  UPDATE ON guarded BEGIN SELECT 1; END;  "
            ),
            canonicalize_database_identity_trigger_sql(
                "CREATE TRIGGER guard BEFORE UPDATE ON guarded BEGIN SELECT 1; END"
            )
        );
    }

    #[test]
    fn identity_trigger_canonicalizer_preserves_comments_and_extra_tokens() {
        let canonical = "CREATE TRIGGER guard BEFORE UPDATE ON guarded BEGIN SELECT 1; END;";
        let expected = canonicalize_database_identity_trigger_sql(canonical);
        assert_ne!(
            canonicalize_database_identity_trigger_sql(
                "CREATE TRIGGER guard BEFORE UPDATE ON guarded BEGIN /* keep  bytes */ SELECT 1; END;"
            ),
            expected
        );
        assert_ne!(
            canonicalize_database_identity_trigger_sql(&format!(
                "{canonical} -- trailing  comment"
            )),
            expected
        );
        assert_ne!(
            canonicalize_database_identity_trigger_sql(&format!("{canonical} extra")),
            expected
        );
    }

    fn create_stamped_identity_fixture(
        database_path: &std::path::Path,
        corruption: StampedIdentityCorruption,
    ) {
        let conn = Connection::open(database_path).expect("open stamped identity fixture");
        conn.execute_batch(
            "CREATE TABLE schema_migrations (
               version INTEGER PRIMARY KEY,
               applied_at TEXT NOT NULL DEFAULT (datetime('now'))
             );
             INSERT INTO schema_migrations (version) VALUES (63);",
        )
        .expect("stamp identity fixture");

        if matches!(corruption, StampedIdentityCorruption::MissingTable) {
            return;
        }

        conn.execute_batch(
            "CREATE TABLE orion_database_identity (
               singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
               instance_id TEXT NOT NULL UNIQUE
             ) WITHOUT ROWID;",
        )
        .expect("create identity fixture table");

        if matches!(corruption, StampedIdentityCorruption::EmptyTable) {
            return;
        }

        conn.execute(
            "INSERT INTO orion_database_identity (singleton, instance_id) VALUES (1, ?1)",
            ["a".repeat(64)],
        )
        .expect("seed valid identity fixture");
        match corruption {
            StampedIdentityCorruption::NoOpGuards => conn
                .execute_batch(
                    "CREATE TRIGGER trg_orion_database_identity_insert_immutable
                     BEFORE INSERT ON orion_database_identity BEGIN SELECT 1; END;
                     CREATE TRIGGER trg_orion_database_identity_update_immutable
                     BEFORE UPDATE ON orion_database_identity BEGIN SELECT 1; END;
                     CREATE TRIGGER trg_orion_database_identity_delete_immutable
                     BEFORE DELETE ON orion_database_identity BEGIN SELECT 1; END;",
                )
                .expect("create no-op identity guards"),
            StampedIdentityCorruption::ConditionalUpdateGuard => conn
                .execute_batch(&format!(
                    "CREATE TRIGGER trg_orion_database_identity_insert_immutable
                     BEFORE INSERT ON orion_database_identity
                     FOR EACH ROW
                     WHEN EXISTS (SELECT 1 FROM orion_database_identity)
                     BEGIN
                       SELECT RAISE(ABORT, 'Orion database identity is immutable');
                     END;
                     CREATE TRIGGER trg_orion_database_identity_update_immutable
                     BEFORE UPDATE ON orion_database_identity
                     FOR EACH ROW
                     WHEN NEW.instance_id <> '{}'
                     BEGIN
                       SELECT RAISE(ABORT, 'Orion database identity is immutable');
                     END;
                     CREATE TRIGGER trg_orion_database_identity_delete_immutable
                     BEFORE DELETE ON orion_database_identity
                     FOR EACH ROW
                     BEGIN
                       SELECT RAISE(ABORT, 'Orion database identity is immutable');
                     END;",
                    "b".repeat(64)
                ))
                .expect("create conditional identity guards"),
            StampedIdentityCorruption::WrongTableAndExtraGuard => conn
                .execute_batch(
                    "CREATE TABLE identity_guard_decoy (value TEXT);
                     CREATE TRIGGER trg_orion_database_identity_insert_immutable
                     BEFORE INSERT ON identity_guard_decoy
                     FOR EACH ROW
                     WHEN EXISTS (SELECT 1 FROM orion_database_identity)
                     BEGIN
                       SELECT RAISE(ABORT, 'Orion database identity is immutable');
                     END;
                     CREATE TRIGGER trg_orion_database_identity_update_immutable
                     BEFORE UPDATE ON orion_database_identity
                     FOR EACH ROW
                     BEGIN
                       SELECT RAISE(ABORT, 'Orion database identity is immutable');
                     END;
                     CREATE TRIGGER trg_orion_database_identity_delete_immutable
                     BEFORE DELETE ON orion_database_identity
                     FOR EACH ROW
                     BEGIN
                       SELECT RAISE(ABORT, 'Orion database identity is immutable');
                     END;
                     CREATE TRIGGER extra_orion_database_identity_insert_immutable
                     BEFORE INSERT ON orion_database_identity
                     FOR EACH ROW
                     WHEN EXISTS (SELECT 1 FROM orion_database_identity)
                     BEGIN
                       SELECT RAISE(ABORT, 'Orion database identity is immutable');
                     END;",
                )
                .expect("create wrong-table and extra identity guards"),
            StampedIdentityCorruption::MissingTable | StampedIdentityCorruption::EmptyTable => {
                unreachable!("missing and empty fixtures return before guard creation")
            }
        }
    }

    fn stamped_identity_fixture_is_unchanged(
        database_path: &std::path::Path,
        corruption: StampedIdentityCorruption,
    ) -> bool {
        let Ok(conn) = Connection::open_with_flags(
            database_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        ) else {
            return false;
        };
        match corruption {
            StampedIdentityCorruption::MissingTable => conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'orion_database_identity'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .is_ok_and(|count| count == 0),
            StampedIdentityCorruption::EmptyTable => conn
                .query_row("SELECT COUNT(*) FROM orion_database_identity", [], |row| {
                    row.get::<_, i64>(0)
                })
                .is_ok_and(|count| count == 0),
            StampedIdentityCorruption::NoOpGuards
            | StampedIdentityCorruption::ConditionalUpdateGuard
            | StampedIdentityCorruption::WrongTableAndExtraGuard => conn
                .query_row(
                    "SELECT instance_id FROM orion_database_identity WHERE singleton = 1",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .is_ok_and(|identity| identity == "a".repeat(64)),
        }
    }

    fn published_authority_matches(
        expected_authority: &ActiveDatabaseAuthority,
        expected_handle: &same_file::Handle,
    ) -> bool {
        ACTIVE_DATABASE_AUTHORITY
            .lock()
            .ok()
            .and_then(|state| {
                state.current.as_ref().map(|published| {
                    published.envelope.authority == *expected_authority
                        && published.handle == *expected_handle
                })
            })
            .unwrap_or(false)
    }

    fn assert_stamped_corruption_fails_boot(corruption: StampedIdentityCorruption) {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("stamped boot tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let active_path = temp_root.join("active.db");
        let candidate_path = temp_root.join("candidate.db");
        let active_path_string = active_path.to_string_lossy().into_owned();
        let candidate_path_string = candidate_path.to_string_lossy().into_owned();

        let active = DbState::new(&active_path_string).expect("open original database");
        active
            .with_stable_active_connection(|conn, _| {
                conn.execute_batch(
                    "CREATE TABLE active_profile_marker (value TEXT NOT NULL);
                     INSERT INTO active_profile_marker (value) VALUES ('old')",
                )
                .map_err(|_| "mark original database failed".to_string())
            })
            .expect("mark original database");
        let original_authority = get_active_database_publication()
            .expect("original authority")
            .authority;
        let original_handle = capture_existing_active_db_handle(&active_path_string)
            .expect("capture original handle");
        std::env::set_var("ORION_DB_PATH", &active_path_string);
        create_stamped_identity_fixture(&candidate_path, corruption);

        let result = DbState::new(&candidate_path_string);
        let rejected = result.is_err();
        let authority_preserved =
            published_authority_matches(&original_authority, &original_handle);
        let env_preserved =
            std::env::var("ORION_DB_PATH").ok().as_deref() == Some(active_path_string.as_str());
        let connection_preserved = active
            .with_stable_active_connection(|conn, active_path| {
                if active_path != active_path_string {
                    return Err("old path changed".to_string());
                }
                conn.query_row("SELECT value FROM active_profile_marker", [], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(|_| "old connection marker probe failed".to_string())
            })
            .is_ok_and(|marker| marker == "old");
        let candidate_unchanged =
            stamped_identity_fixture_is_unchanged(&candidate_path, corruption);

        drop(result);
        if !authority_preserved {
            set_active_db_path(&active_path_string)
                .expect("restore active path after failed stamped boot");
        }
        drop(active);
        restore_active_db_state(saved_active_path, saved_env_path);

        assert!(rejected, "stamped {corruption:?} boot must fail closed");
        assert!(
            authority_preserved,
            "stamped {corruption:?} boot must preserve the full publication"
        );
        assert!(
            env_preserved,
            "stamped {corruption:?} boot must preserve ORION_DB_PATH"
        );
        assert!(
            connection_preserved,
            "stamped {corruption:?} boot must preserve the active connection"
        );
        assert!(
            candidate_unchanged,
            "stamped {corruption:?} boot must not repair or rotate the candidate"
        );
    }

    fn assert_stamped_corruption_fails_reconnect(corruption: StampedIdentityCorruption) {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("stamped reconnect tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let active_path = temp_root.join("active.db");
        let candidate_path = temp_root.join("candidate.db");
        let active_path_string = active_path.to_string_lossy().into_owned();
        let candidate_path_string = candidate_path.to_string_lossy().into_owned();

        let db = DbState::new(&active_path_string).expect("open original database");
        db.with_stable_active_connection(|conn, _| {
            conn.execute_batch(
                "CREATE TABLE active_profile_marker (value TEXT NOT NULL);
                 INSERT INTO active_profile_marker (value) VALUES ('old')",
            )
            .map_err(|_| "mark original database failed".to_string())
        })
        .expect("mark original database");
        let original_authority = get_active_database_publication()
            .expect("original authority")
            .authority;
        let original_handle = capture_existing_active_db_handle(&active_path_string)
            .expect("capture original handle");
        std::env::set_var("ORION_DB_PATH", &active_path_string);
        create_stamped_identity_fixture(&candidate_path, corruption);

        let result = db.reconnect(&candidate_path_string);
        let rejected = result.is_err();
        let authority_preserved =
            published_authority_matches(&original_authority, &original_handle);
        let env_preserved =
            std::env::var("ORION_DB_PATH").ok().as_deref() == Some(active_path_string.as_str());
        let connection_preserved = db
            .with_stable_active_connection(|conn, active_path| {
                if active_path != active_path_string {
                    return Err("old path changed".to_string());
                }
                conn.query_row("SELECT value FROM active_profile_marker", [], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(|_| "old connection marker probe failed".to_string())
            })
            .is_ok_and(|marker| marker == "old");
        let candidate_unchanged =
            stamped_identity_fixture_is_unchanged(&candidate_path, corruption);

        if !authority_preserved {
            db.reconnect(&active_path_string)
                .expect("restore original database after rejected regression");
        }
        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);

        assert!(
            rejected,
            "stamped {corruption:?} reconnect must fail closed"
        );
        assert!(
            authority_preserved,
            "stamped {corruption:?} reconnect must preserve the full publication"
        );
        assert!(
            env_preserved,
            "stamped {corruption:?} reconnect must preserve ORION_DB_PATH"
        );
        assert!(
            connection_preserved,
            "stamped {corruption:?} reconnect must preserve the active connection"
        );
        assert!(
            candidate_unchanged,
            "stamped {corruption:?} reconnect must not repair or rotate the candidate"
        );
    }

    #[test]
    fn stamped_missing_identity_table_fails_boot_without_replacing_active_database() {
        assert_stamped_corruption_fails_boot(StampedIdentityCorruption::MissingTable);
    }

    #[test]
    fn stamped_empty_identity_table_fails_boot_without_replacing_active_database() {
        assert_stamped_corruption_fails_boot(StampedIdentityCorruption::EmptyTable);
    }

    #[test]
    fn stamped_no_op_identity_guards_fail_boot_without_replacing_active_database() {
        assert_stamped_corruption_fails_boot(StampedIdentityCorruption::NoOpGuards);
    }

    #[test]
    fn stamped_conditional_update_guard_fails_boot_without_replacing_active_database() {
        assert_stamped_corruption_fails_boot(StampedIdentityCorruption::ConditionalUpdateGuard);
    }

    #[test]
    fn stamped_wrong_table_and_extra_guard_fails_boot_without_replacing_active_database() {
        assert_stamped_corruption_fails_boot(StampedIdentityCorruption::WrongTableAndExtraGuard);
    }

    #[test]
    fn stamped_missing_identity_table_fails_reconnect_without_replacing_active_database() {
        assert_stamped_corruption_fails_reconnect(StampedIdentityCorruption::MissingTable);
    }

    #[test]
    fn stamped_empty_identity_table_fails_reconnect_without_replacing_active_database() {
        assert_stamped_corruption_fails_reconnect(StampedIdentityCorruption::EmptyTable);
    }

    #[test]
    fn stamped_no_op_identity_guards_fail_reconnect_without_replacing_active_database() {
        assert_stamped_corruption_fails_reconnect(StampedIdentityCorruption::NoOpGuards);
    }

    #[test]
    fn stamped_conditional_update_guard_fails_reconnect_without_replacing_active_database() {
        assert_stamped_corruption_fails_reconnect(
            StampedIdentityCorruption::ConditionalUpdateGuard,
        );
    }

    #[test]
    fn stamped_wrong_table_and_extra_guard_fails_reconnect_without_replacing_active_database() {
        assert_stamped_corruption_fails_reconnect(
            StampedIdentityCorruption::WrongTableAndExtraGuard,
        );
    }

    #[test]
    fn fresh_dbstate_new_publishes_usable_active_identity() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        clear_active_database_authority();

        let temp_dir = tempfile::tempdir().expect("fresh-dbstate tempdir");
        let database_path = temp_dir
            .path()
            .canonicalize()
            .expect("canonical fresh-dbstate tempdir")
            .join("fresh.db");
        let database_path = database_path.to_string_lossy().into_owned();
        assert!(!std::path::Path::new(&database_path).exists());
        std::env::set_var("ORION_DB_PATH", &database_path);

        let db = DbState::new(&database_path).expect("create first-run database");
        assert!(std::path::Path::new(&database_path).is_file());
        assert_eq!(get_active_db_path().unwrap(), database_path);
        assert_eq!(std::env::var("ORION_DB_PATH").unwrap(), database_path);
        db.with_stable_active_connection(|conn, active_path| {
            assert_eq!(active_path, database_path);
            assert_eq!(conn.path(), Some(database_path.as_str()));
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|_| "required table probe failed".to_string())
        })
        .and_then(|count| {
            if count == 1 {
                Ok(())
            } else {
                Err("required table was not initialized".to_string())
            }
        })
        .expect("fresh database must be immediately dispatchable");

        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn profile_publication_generation_is_idempotent_for_exact_authority_and_advances_for_aba() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        clear_active_database_authority();

        let temp_dir = tempfile::tempdir().expect("profile-generation tempdir");
        let root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let first_path = root.join("first.db").to_string_lossy().into_owned();
        let second_path = root.join("second.db").to_string_lossy().into_owned();

        let first = DbState::new(&first_path).expect("publish A");
        let first_publication = snapshot_for_test().expect("first profile publication");
        let redundant = DbState::new(&first_path).expect("republish exact A");
        assert_eq!(
            snapshot_for_test()
                .expect("idempotent A publication")
                .profile_generation,
            first_publication.profile_generation
        );

        let second = DbState::new(&second_path).expect("publish B");
        let second_publication = snapshot_for_test().expect("second profile publication");
        assert!(
            second_publication
                .profile_generation
                .parse::<u64>()
                .unwrap()
                > first_publication.profile_generation.parse::<u64>().unwrap()
        );

        first.reconnect(&first_path).expect("republish A after B");
        let restored_publication = snapshot_for_test().expect("restored A publication");
        assert_eq!(restored_publication.authority, first_publication.authority);
        assert!(
            restored_publication
                .profile_generation
                .parse::<u64>()
                .unwrap()
                > second_publication
                    .profile_generation
                    .parse::<u64>()
                    .unwrap()
        );

        clear_active_database_authority();
        let after_clear = DbState::new(&first_path).expect("republish A after clear");
        assert!(
            snapshot_for_test()
                .expect("publication after clear")
                .profile_generation
                .parse::<u64>()
                .unwrap()
                > restored_publication
                    .profile_generation
                    .parse::<u64>()
                    .unwrap()
        );

        drop(after_clear);
        drop(second);
        drop(redundant);
        drop(first);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn profile_publication_generation_starts_at_one_and_u64_max_is_terminal() {
        let mut state = ActiveDatabasePublicationState::empty();
        assert_eq!(state.reserve_generation().expect("first generation"), 1);

        state.last_issued_generation = u64::MAX - 1;
        assert_eq!(
            state.reserve_generation().expect("u64 max exactly once"),
            u64::MAX
        );
        assert!(state.reserve_generation().is_err());
        assert!(state.reserve_generation().is_err());
        assert_eq!(state.last_issued_generation, u64::MAX);
    }

    #[cfg(unix)]
    #[test]
    fn verified_public_publisher_detects_same_path_replacement_and_advances_generation() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        clear_active_database_authority();

        let temp_dir = tempfile::tempdir().expect("same-path publisher tempdir");
        let root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let active_path = root.join("active.db");
        let displaced_path = root.join("active-a.db");
        let replacement_path = root.join("replacement-b.db");
        let active_path_string = active_path.to_string_lossy().into_owned();

        let active = DbState::new(&active_path_string).expect("publish database A");
        let publication_a = snapshot_for_test().expect("database A publication");
        let replacement = Connection::open(&replacement_path).expect("create database B");
        replacement
            .execute_batch(
                "CREATE TABLE orion_database_identity (
                   singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
                   instance_id TEXT NOT NULL UNIQUE
                     CHECK (
                       length(instance_id) = 64 AND
                       instance_id = lower(instance_id) AND
                       instance_id NOT GLOB '*[^0-9a-f]*'
                     )
                 ) WITHOUT ROWID;
                 INSERT INTO orion_database_identity (singleton, instance_id)
                 VALUES (1, 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff');",
            )
            .expect("seed deterministic database B identity");
        DbState::ensure_required_tables(&replacement).expect("initialize database B identity");
        assert_eq!(
            read_database_instance_id(&replacement).expect("read database B identity"),
            "f".repeat(64)
        );
        assert_ne!(
            read_database_instance_id(&replacement).expect("re-read database B identity"),
            publication_a.authority.database_instance_id
        );
        drop(replacement);
        // Close A before the rename so its WAL sidecars cannot be associated
        // with B when B takes over the same main-database pathname.
        drop(active);

        std::fs::rename(&active_path, &displaced_path).expect("displace database A");
        std::fs::rename(&replacement_path, &active_path).expect("place database B");
        set_active_db_path(&active_path_string).expect("publish database B");
        let publication_b = snapshot_for_test().expect("database B publication");

        assert_eq!(
            publication_b.authority.database_path,
            publication_a.authority.database_path
        );
        assert_ne!(
            publication_b.authority.file_identity,
            publication_a.authority.file_identity
        );
        assert_ne!(
            publication_b.authority.database_instance_id,
            publication_a.authority.database_instance_id
        );
        assert!(
            publication_b.profile_generation.parse::<u64>().unwrap()
                > publication_a.profile_generation.parse::<u64>().unwrap()
        );

        clear_active_database_authority();
        std::fs::remove_file(&active_path).expect("remove database B");
        std::fs::rename(&displaced_path, &active_path).expect("restore database A path");
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn verified_public_publisher_propagates_failure_without_mutating_current_publication() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        clear_active_database_authority();

        let temp_dir = tempfile::tempdir().expect("publisher failure tempdir");
        let root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let active_path = root.join("active.db").to_string_lossy().into_owned();
        let missing_path = root
            .join("missing-parent")
            .join("missing.db")
            .to_string_lossy()
            .into_owned();
        let active = DbState::new(&active_path).expect("publish active database");
        let publication_before = snapshot_for_test().expect("publication before failure");
        let env_before = std::env::var("ORION_DB_PATH").expect("environment before failure");

        assert_eq!(
            set_active_db_path(&missing_path).unwrap_err(),
            "Database temporarily unavailable"
        );
        assert_eq!(
            snapshot_for_test().expect("publication after failure"),
            publication_before
        );
        assert_eq!(
            std::env::var("ORION_DB_PATH").expect("environment after failure"),
            env_before
        );

        drop(active);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn rust_bootstrap_creates_one_immutable_instance_id_per_database() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("database-instance-id tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let first_path = temp_root.join("first.db");
        let second_path = temp_root.join("second.db");

        let first = DbState::new(first_path.to_string_lossy().as_ref()).expect("open first db");
        let first_authority = get_active_database_publication()
            .expect("first authority")
            .authority;
        assert!(first_authority
            .database_instance_id
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase()));
        assert_eq!(first_authority.database_instance_id.len(), 64);
        {
            let conn = first.conn.lock().expect("first db lock");
            assert!(
                conn.is_autocommit(),
                "identity guard probes must release every savepoint"
            );
            let persisted: String = conn
                .query_row(
                    "SELECT instance_id FROM orion_database_identity WHERE singleton = 1",
                    [],
                    |row| row.get(0),
                )
                .expect("persisted first identity");
            assert_eq!(persisted, first_authority.database_instance_id);
            assert!(conn
                .execute(
                    "UPDATE orion_database_identity SET instance_id = ?1 WHERE singleton = 1",
                    ["b".repeat(64)],
                )
                .is_err());
            assert!(conn
                .execute(
                    "DELETE FROM orion_database_identity WHERE singleton = 1",
                    []
                )
                .is_err());
            assert!(conn
                .execute(
                    "INSERT OR REPLACE INTO orion_database_identity (singleton, instance_id) VALUES (1, ?1)",
                    ["c".repeat(64)],
                )
                .is_err());
        }

        let reopened =
            DbState::new(first_path.to_string_lossy().as_ref()).expect("reopen first db");
        assert_eq!(
            get_active_database_publication()
                .expect("reopened authority")
                .authority
                .database_instance_id,
            first_authority.database_instance_id
        );
        drop(reopened);

        let second = DbState::new(second_path.to_string_lossy().as_ref()).expect("open second db");
        assert_ne!(
            get_active_database_publication()
                .expect("second authority")
                .authority
                .database_instance_id,
            first_authority.database_instance_id
        );
        drop(second);
        drop(first);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[cfg(unix)]
    #[test]
    fn published_authority_uses_canonical_path_and_lossless_unix_file_tuple() {
        use std::os::unix::fs::MetadataExt;

        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("authority-tuple tempdir");
        let canonical_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let database_path = canonical_root.join("authority.db");
        let database_path_string = database_path.to_string_lossy().into_owned();

        let db = DbState::new(&database_path_string).expect("open authority database");
        let authority = get_active_database_publication()
            .expect("published authority")
            .authority;
        let metadata = std::fs::metadata(&database_path).expect("database metadata");
        assert_eq!(authority.schema_version, 1);
        assert_eq!(authority.database_path, database_path_string);
        assert_eq!(authority.file_identity.kind, "node-stat-v1");
        assert_eq!(authority.file_identity.dev, metadata.dev().to_string());
        assert_eq!(authority.file_identity.ino, metadata.ino().to_string());

        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn windows_file_identity_mapping_preserves_the_full_64_bit_index() {
        let identity = windows_file_identity_components(u32::MAX, 0x1234_5678, 0x9abc_def0);
        assert_eq!(identity.dev, u32::MAX.to_string());
        assert_eq!(
            identity.ino,
            (((0x1234_5678_u64) << 32) | 0x9abc_def0_u64).to_string()
        );
        assert!(identity.ino.parse::<u64>().unwrap() > 9_007_199_254_740_992);
    }

    #[test]
    fn windows_filesystem_classification_fails_closed_for_refs_and_unknown_filesystems() {
        assert!(windows_filesystem_supports_node_stat_v1("NTFS"));
        assert!(windows_filesystem_supports_node_stat_v1("ntfs"));
        assert!(!windows_filesystem_supports_node_stat_v1("ReFS"));
        assert!(!windows_filesystem_supports_node_stat_v1("FutureFS"));
        assert!(!windows_filesystem_supports_node_stat_v1(""));
    }

    #[cfg(unix)]
    #[test]
    fn final_authority_check_prevents_enqueue_after_payload_preparation_retargets_path() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("final-authority-check tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let database_path = temp_root.join("active.db");
        let displaced_path = temp_root.join("active-original.db");
        let alternate_path = temp_root.join("alternate.db");
        let database_path_string = database_path.to_string_lossy().into_owned();
        let db = DbState::new(&database_path_string).expect("open active database");
        drop(Connection::open(&alternate_path).expect("create alternate database"));
        let committed = std::cell::Cell::new(false);

        let result = db.with_stable_active_connection_then(
            |_, publication| {
                assert_eq!(publication.authority.database_path, database_path_string);
                std::fs::rename(&database_path, &displaced_path)
                    .map_err(|_| "retarget setup failed".to_string())?;
                std::fs::rename(&alternate_path, &database_path)
                    .map_err(|_| "retarget setup failed".to_string())?;
                Ok("prepared payload")
            },
            |prepared| {
                assert_eq!(prepared, "prepared payload");
                committed.set(true);
                Ok(())
            },
        );

        assert_eq!(result.unwrap_err(), "Database temporarily unavailable");
        assert!(
            !committed.get(),
            "commit/enqueue must not run after retarget"
        );
        std::fs::remove_file(&database_path).expect("remove alternate active path");
        std::fs::rename(&displaced_path, &database_path).expect("restore original active path");
        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn first_boot_publication_window_rejects_a_replaced_database() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        clear_active_database_authority();
        std::env::remove_var("ORION_DB_PATH");
        let generation_before = ACTIVE_DATABASE_AUTHORITY
            .lock()
            .unwrap()
            .last_issued_generation;

        let temp_dir = tempfile::tempdir().expect("publication-window tempdir");
        let database_path = temp_dir.path().join("active.db");
        let displaced_path = temp_dir.path().join("displaced.db");
        let database_path_string = database_path.to_string_lossy().into_owned();
        ACTIVE_DB_AFTER_PUBLICATION_HOOK.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move || {
                std::fs::rename(&database_path, &displaced_path)
                    .expect("move verified database after publication");
                std::fs::File::create(&database_path)
                    .expect("replace verified database after publication");
            }));
        });

        let result = DbState::new(&database_path_string);
        let rejected = result.is_err();
        let observed_path = get_active_db_path().ok();
        let observed_identity = ACTIVE_DATABASE_AUTHORITY.lock().unwrap().current.is_some();
        let observed_env = std::env::var("ORION_DB_PATH").ok();
        let generation_after_failure = ACTIVE_DATABASE_AUTHORITY
            .lock()
            .unwrap()
            .last_issued_generation;
        drop(result);
        let next_path = temp_dir.path().join("next.db");
        let next = DbState::new(next_path.to_string_lossy().as_ref())
            .expect("next valid publication after rejected candidate");
        let next_generation = snapshot_for_test()
            .expect("next profile publication")
            .profile_generation
            .parse::<u64>()
            .unwrap();
        clear_active_database_authority();
        drop(next);
        restore_active_db_state(saved_active_path, saved_env_path);

        assert!(
            rejected,
            "constructor must reject a post-publication replacement"
        );
        assert_eq!(observed_path, None);
        assert!(!observed_identity);
        assert_eq!(observed_env, None);
        assert_eq!(generation_after_failure, generation_before + 1);
        assert_eq!(next_generation, generation_after_failure + 1);
    }

    #[cfg(unix)]
    #[test]
    fn active_database_identity_rejects_a_fifo_before_sqlite() {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;

        let temp_dir = tempfile::tempdir().expect("fifo-identity tempdir");
        let fifo_path = temp_dir.path().join("orion.db");
        let fifo_c_path =
            CString::new(fifo_path.as_os_str().as_bytes()).expect("FIFO path has no interior NUL");
        // SAFETY: fifo_c_path is a live NUL-terminated pathname and mode contains
        // only permission bits accepted by mkfifo.
        let created = unsafe { libc::mkfifo(fifo_c_path.as_ptr(), 0o600) };
        assert_eq!(created, 0, "create FIFO fixture");

        let result = capture_or_create_active_db_identity(fifo_path.to_string_lossy().as_ref());
        assert!(result.is_err(), "non-regular files must not reach SQLite");
    }

    #[cfg(windows)]
    #[test]
    fn active_database_identity_rejects_a_final_reparse_point() {
        let temp_dir = tempfile::tempdir().expect("reparse-identity tempdir");
        let target_path = temp_dir.path().join("target.db");
        let link_path = temp_dir.path().join("orion.db");
        std::fs::File::create(&target_path).expect("create reparse target");
        std::os::windows::fs::symlink_file(&target_path, &link_path)
            .expect("create final database symlink fixture");

        let result = capture_or_create_active_db_identity(link_path.to_string_lossy().as_ref());
        assert!(
            result.is_err(),
            "final database reparse point must be rejected"
        );
    }

    #[cfg(unix)]
    #[test]
    fn active_database_resolves_ancestor_symlinks_but_not_the_final_entry() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("ancestor-symlink tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let real_parent = temp_root.join("real-parent");
        let alias_parent = temp_root.join("alias-parent");
        std::fs::create_dir(&real_parent).expect("create real DB parent");
        std::os::unix::fs::symlink(&real_parent, &alias_parent).expect("create parent alias");
        let aliased_path = alias_parent.join("active.db");
        let expected_path = real_parent.join("active.db");
        let expected_path = expected_path.to_string_lossy().into_owned();

        let db = DbState::new(aliased_path.to_string_lossy().as_ref())
            .expect("ancestor alias must resolve before NOFOLLOW open");
        assert_eq!(get_active_db_path().unwrap(), expected_path);
        db.with_stable_active_connection(|conn, active_path| {
            assert_eq!(active_path, expected_path);
            assert_eq!(conn.path(), Some(expected_path.as_str()));
            Ok(())
        })
        .expect("resolved active database is dispatchable");

        let symlink_target = real_parent.join("symlink-target.db");
        let final_symlink = real_parent.join("final-link.db");
        drop(Connection::open(&symlink_target).expect("create final-symlink target"));
        std::os::unix::fs::symlink(&symlink_target, &final_symlink)
            .expect("create final database symlink");
        assert!(
            DbState::new(final_symlink.to_string_lossy().as_ref()).is_err(),
            "NOFOLLOW must reject a final database symlink"
        );
        assert_eq!(get_active_db_path().unwrap(), expected_path);
        db.with_stable_active_connection(|_, _| Ok(()))
            .expect("final-symlink rejection preserves prior active database");

        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn competing_first_run_creation_preserves_the_previous_active_database() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("competing-create tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let first_path = temp_root.join("first.db");
        let candidate_path = temp_root.join("candidate.db");
        let first_path_string = first_path.to_string_lossy().into_owned();
        let candidate_path_string = candidate_path.to_string_lossy().into_owned();

        let active = DbState::new(&first_path_string).expect("open previous active database");
        active
            .with_stable_active_connection(|conn, _| {
                conn.execute_batch(
                    "CREATE TABLE active_profile_marker (value TEXT NOT NULL);
                     INSERT INTO active_profile_marker (value) VALUES ('previous')",
                )
                .map_err(|_| "mark previous database failed".to_string())
            })
            .expect("mark previous active database");

        let competing_path = candidate_path.clone();
        ACTIVE_DB_AFTER_MISSING_OPEN_HOOK.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move || {
                std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&competing_path)
                    .expect("competing creator wins exclusive claim");
            }));
        });
        assert!(
            DbState::new(&candidate_path_string).is_err(),
            "losing first-run creator must fail without publication"
        );

        assert_eq!(get_active_db_path().unwrap(), first_path_string);
        assert_eq!(std::env::var("ORION_DB_PATH").unwrap(), first_path_string);
        let marker = active
            .with_stable_active_connection(|conn, _| {
                conn.query_row("SELECT value FROM active_profile_marker", [], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(|_| "previous database marker probe failed".to_string())
            })
            .expect("previous active connection remains usable");
        assert_eq!(marker, "previous");

        drop(active);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn existing_reopen_never_creates_a_missing_database() {
        let temp_dir = tempfile::tempdir().expect("missing-reopen tempdir");
        let missing_path = temp_dir.path().join("missing.db");
        assert!(open_existing_with_pragmas(missing_path.to_string_lossy().as_ref()).is_err());
        assert!(!missing_path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn stable_dispatch_rejects_an_aba_restored_path_bound_to_another_connection() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("connection-aba tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let active_path = temp_root.join("active.db");
        let original_path = temp_root.join("original-a.db");
        let alternate_path = temp_root.join("alternate-b.db");
        let opened_alternate_path = temp_root.join("opened-b.db");
        let active_path_string = active_path.to_string_lossy().into_owned();

        let original = Connection::open(&active_path).expect("create database A");
        original
            .execute_batch("CREATE TABLE identity_a (value TEXT NOT NULL)")
            .expect("mark database A");
        ensure_active_database_identity(&original).expect("ensure database A identity");
        let identity = capture_or_create_active_db_identity(&active_path_string)
            .expect("capture database A identity");
        let publication = build_active_database_publication(&original, identity)
            .expect("build database A publication");
        drop(original);
        let alternate = Connection::open(&alternate_path).expect("create database B");
        alternate
            .execute_batch("CREATE TABLE identity_b (value TEXT NOT NULL)")
            .expect("mark database B");
        drop(alternate);

        std::fs::rename(&active_path, &original_path).expect("displace database A");
        std::fs::rename(&alternate_path, &active_path).expect("place database B");
        let connection_b =
            open_existing_active_connection(&active_path_string).expect("open database B");
        std::fs::rename(&active_path, &opened_alternate_path).expect("displace open database B");
        std::fs::rename(&original_path, &active_path).expect("restore database A pathname");

        assert!(same_file::Handle::from_path(&active_path)
            .is_ok_and(|path_handle| path_handle == publication.handle));
        let db = DbState {
            conn: Arc::new(Mutex::new(connection_b)),
        };
        {
            let mut state = ACTIVE_DATABASE_AUTHORITY.lock().unwrap();
            let generation = state.reserve_generation().expect("reserve test generation");
            state.current = Some(PublishedActiveDatabaseAuthority {
                envelope: ProfileDatabasePublicationV1 {
                    schema_version: 1,
                    profile_generation: generation.to_string(),
                    authority: publication.authority,
                },
                handle: publication.handle,
            });
        }
        std::env::set_var("ORION_DB_PATH", &active_path_string);
        let failure = db
            .with_stable_active_connection(|_, _| Ok("must not dispatch"))
            .expect_err("connection B must not validate as restored pathname A");
        assert_eq!(failure, "Database temporarily unavailable");

        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn reconnect_waits_until_a_stable_connection_operation_finishes() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("dispatch-gate tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let first_path = temp_root.join("first.db");
        let second_path = temp_root.join("second.db");
        let first_path = first_path.to_string_lossy().into_owned();
        let second_path = second_path.to_string_lossy().into_owned();
        let db = Arc::new(DbState::new(&first_path).expect("open first database"));
        set_active_db_path(&first_path).expect("publish first database");
        std::env::set_var("ORION_DB_PATH", &first_path);

        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let query_db = Arc::clone(&db);
        let expected_first_path = first_path.clone();
        let query = std::thread::spawn(move || {
            query_db
                .with_stable_active_connection(|conn, active_path| {
                    assert_eq!(conn.path(), Some(expected_first_path.as_str()));
                    assert_eq!(active_path, expected_first_path);
                    entered_tx.send(()).unwrap();
                    release_rx.recv().unwrap();
                    Ok(())
                })
                .unwrap();
        });
        entered_rx.recv().unwrap();

        let reconnect_db = Arc::clone(&db);
        let reconnect_path = second_path.clone();
        let (attempted_tx, attempted_rx) = mpsc::channel();
        let (finished_tx, finished_rx) = mpsc::channel();
        let reconnect = std::thread::spawn(move || {
            attempted_tx.send(()).unwrap();
            let result = reconnect_db.reconnect(&reconnect_path);
            finished_tx.send(result).unwrap();
        });
        attempted_rx.recv().unwrap();
        assert!(matches!(
            finished_rx.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));

        release_tx.send(()).unwrap();
        query.join().unwrap();
        finished_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("reconnect result")
            .expect("reconnect after dispatch");
        reconnect.join().unwrap();
        assert_eq!(get_active_db_path().unwrap(), second_path);

        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[cfg(unix)]
    #[test]
    fn failed_reconnect_preserves_the_old_publication_and_connection() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("failed-reconnect tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let first_path = temp_root.join("first.db");
        let second_path = temp_root.join("second.db");
        let displaced_second_path = temp_root.join("second-displaced.db");
        let first_path_string = first_path.to_string_lossy().into_owned();
        let second_path_string = second_path.to_string_lossy().into_owned();

        let db = Arc::new(DbState::new(&first_path_string).expect("open first database"));
        db.with_stable_active_connection(|conn, _| {
            conn.execute_batch(
                "CREATE TABLE active_profile_marker (value TEXT NOT NULL);
                 INSERT INTO active_profile_marker (value) VALUES ('A')",
            )
            .map_err(|_| "mark first database failed".to_string())
        })
        .expect("mark first database");
        let second = Connection::open(&second_path).expect("create second database");
        second
            .execute_batch(
                "CREATE TABLE active_profile_marker (value TEXT NOT NULL);
                 INSERT INTO active_profile_marker (value) VALUES ('B')",
            )
            .expect("mark second database");
        drop(second);

        let dispatch_guard = ACTIVE_DB_DISPATCH_GATE
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let reconnect_db = Arc::clone(&db);
        let reconnect_path = second_path_string.clone();
        let (finished_tx, finished_rx) = mpsc::channel();
        let reconnect = std::thread::spawn(move || {
            finished_tx
                .send(reconnect_db.reconnect(&reconnect_path))
                .unwrap();
        });

        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        loop {
            let prepared = Connection::open_with_flags(
                &second_path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .and_then(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
                    [],
                    |row| row.get::<_, i64>(0),
                )
            })
            .is_ok_and(|count| count == 1);
            if prepared {
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "reconnect candidate was not prepared before timeout"
            );
            std::thread::sleep(Duration::from_millis(10));
        }

        std::fs::rename(&second_path, &displaced_second_path)
            .expect("move prepared reconnect candidate");
        drop(dispatch_guard);
        finished_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("failed reconnect result")
            .expect_err("moved reconnect candidate must fail validation");
        reconnect.join().unwrap();

        assert_eq!(get_active_db_path().unwrap(), first_path_string);
        assert_eq!(std::env::var("ORION_DB_PATH").unwrap(), first_path_string);
        let marker = db
            .with_stable_active_connection(|conn, active_path| {
                assert_eq!(active_path, first_path_string);
                conn.query_row("SELECT value FROM active_profile_marker", [], |row| {
                    row.get::<_, String>(0)
                })
                .map_err(|_| "old connection marker probe failed".to_string())
            })
            .expect("old connection remains active");
        assert_eq!(marker, "A");

        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn reconnect_publication_window_rolls_back_to_the_old_connection() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("reconnect-publication tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let first_path = temp_root.join("first.db");
        let candidate_path = temp_root.join("candidate.db");
        let displaced_path = temp_root.join("candidate-displaced.db");
        let first_path_string = first_path.to_string_lossy().into_owned();
        let candidate_path_string = candidate_path.to_string_lossy().into_owned();

        let db = DbState::new(&first_path_string).expect("open original database");
        let original_authority = get_active_database_publication()
            .expect("original authority")
            .authority;
        db.with_stable_active_connection(|conn, _| {
            conn.execute_batch(
                "CREATE TABLE active_profile_marker (value TEXT NOT NULL);
                 INSERT INTO active_profile_marker (value) VALUES ('old')",
            )
            .map_err(|_| "mark original database failed".to_string())
        })
        .expect("mark original database");
        drop(Connection::open(&candidate_path).expect("create reconnect candidate"));

        ACTIVE_DB_AFTER_PUBLICATION_HOOK.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move || {
                std::fs::rename(&candidate_path, &displaced_path)
                    .expect("move installed reconnect candidate");
                std::fs::File::create(&candidate_path)
                    .expect("replace installed reconnect candidate");
            }));
        });

        let reconnect_result = db.reconnect(&candidate_path_string);
        let rejected = reconnect_result.is_err();
        let observed_path = get_active_db_path().ok();
        let observed_env = std::env::var("ORION_DB_PATH").ok();
        let observed_authority = get_active_database_publication()
            .ok()
            .map(|publication| publication.authority);
        let marker = db.with_stable_active_connection(|conn, active_path| {
            if active_path != first_path_string {
                return Err("old path was not restored".to_string());
            }
            conn.query_row("SELECT value FROM active_profile_marker", [], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|_| "old connection marker probe failed".to_string())
        });
        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);

        assert!(
            rejected,
            "reconnect must reject a post-publication replacement"
        );
        assert_eq!(observed_path.as_deref(), Some(first_path_string.as_str()));
        assert_eq!(observed_env.as_deref(), Some(first_path_string.as_str()));
        assert_eq!(observed_authority, Some(original_authority));
        assert_eq!(marker.expect("old connection remains dispatchable"), "old");
    }

    #[test]
    fn stable_connection_fails_closed_and_repairs_leaked_transactions() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("transaction-repair tempdir");
        let database_path = temp_dir
            .path()
            .canonicalize()
            .expect("canonical tempdir")
            .join("repair.db");
        let database_path = database_path.to_string_lossy().into_owned();
        let db = DbState::new(&database_path).expect("open repair database");
        set_active_db_path(&database_path).expect("publish repair database");
        std::env::set_var("ORION_DB_PATH", &database_path);

        db.with_stable_active_connection(|conn, _| {
            conn.execute_batch(
                "CREATE TABLE repair_probe (value TEXT NOT NULL);
                 CREATE TEMP TABLE connection_probe (value TEXT NOT NULL);
                 INSERT INTO connection_probe (value) VALUES ('original-connection')",
            )
            .map_err(|_| "setup failed".to_string())?;
            Ok(())
        })
        .expect("create repair probe");

        let leaked = db
            .with_stable_active_connection(|conn, _| {
                conn.execute_batch(
                    "BEGIN DEFERRED TRANSACTION;
                     INSERT INTO repair_probe (value) VALUES ('must-roll-back')",
                )
                .map_err(|_| "leak setup failed".to_string())?;
                Ok("must not escape")
            })
            .expect_err("a leaked transaction must fail the operation");
        assert_eq!(leaked, "Database temporarily unavailable");

        let row_count = db
            .with_stable_active_connection(|conn, _| {
                assert!(conn.is_autocommit());
                conn.query_row("SELECT COUNT(*) FROM repair_probe", [], |row| {
                    row.get::<_, i64>(0)
                })
                .map_err(|_| "probe query failed".to_string())
            })
            .expect("connection remains usable after rollback");
        assert_eq!(row_count, 0);

        FORCE_ACTIVE_DB_ROLLBACK_FAILURE.store(true, std::sync::atomic::Ordering::SeqCst);
        let injected = db
            .with_stable_active_connection(|conn, _| {
                conn.execute_batch("BEGIN DEFERRED TRANSACTION")
                    .map_err(|_| "injected leak setup failed".to_string())?;
                Ok("must not escape")
            })
            .expect_err("rollback failure must fail the operation without reopening");
        assert_eq!(injected, "Database temporarily unavailable");

        db.with_stable_active_connection(|conn, active_path| {
            assert!(conn.is_autocommit());
            assert_eq!(conn.path(), Some(database_path.as_str()));
            assert_eq!(active_path, database_path);
            let count: i64 = conn
                .query_row("SELECT COUNT(*) FROM repair_probe", [], |row| row.get(0))
                .map_err(|_| "persistent rollback probe failed".to_string())?;
            assert_eq!(count, 0);
            let marker: String = conn
                .query_row("SELECT value FROM connection_probe", [], |row| row.get(0))
                .map_err(|_| "connection continuity probe failed".to_string())?;
            assert_eq!(marker, "original-connection");
            Ok(())
        })
        .expect("original connection is clean and usable");

        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[cfg(unix)]
    #[test]
    fn stable_connection_rejects_a_retargeted_active_database() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("retargeted-db tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let database_path = temp_root.join("active.db");
        let displaced_path = temp_root.join("active-original.db");
        let alternate_path = temp_root.join("alternate.db");
        let database_path_string = database_path.to_string_lossy().into_owned();
        let db = DbState::new(&database_path_string).expect("open active database");
        set_active_db_path(&database_path_string).expect("publish active database");
        std::env::set_var("ORION_DB_PATH", &database_path_string);

        db.with_stable_active_connection(|conn, _| {
            conn.execute_batch("CREATE TABLE repair_probe (value TEXT NOT NULL)")
                .map_err(|_| "setup failed".to_string())?;
            Ok(())
        })
        .expect("create active marker");
        let alternate = Connection::open(&alternate_path).expect("open alternate database");
        alternate
            .execute_batch("CREATE TABLE impostor_probe (value TEXT NOT NULL)")
            .expect("create alternate marker");
        drop(alternate);

        FORCE_ACTIVE_DB_ROLLBACK_FAILURE.store(true, std::sync::atomic::Ordering::SeqCst);
        let retargeted = db
            .with_stable_active_connection(|conn, _| {
                conn.execute_batch("BEGIN DEFERRED TRANSACTION")
                    .map_err(|_| "retarget setup failed".to_string())?;
                std::fs::rename(&database_path, &displaced_path)
                    .map_err(|_| "retarget setup failed".to_string())?;
                std::fs::rename(&alternate_path, &database_path)
                    .map_err(|_| "retarget setup failed".to_string())?;
                Ok("must not escape")
            })
            .expect_err("retargeted active path must fail closed");
        assert_eq!(retargeted, "Database temporarily unavailable");
        assert!(!active_db_file_identity_matches(&database_path_string));

        {
            let conn = db
                .conn
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            assert!(conn.is_autocommit());
            conn.query_row("SELECT COUNT(*) FROM repair_probe", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("shared handle must remain on the original database");
            assert!(conn
                .query_row("SELECT COUNT(*) FROM impostor_probe", [], |row| {
                    row.get::<_, i64>(0)
                })
                .is_err());
        }

        std::fs::remove_file(&database_path).expect("remove retargeted database");
        std::fs::rename(&displaced_path, &database_path).expect("restore original database");
        assert!(active_db_file_identity_matches(&database_path_string));

        db.with_stable_active_connection(|conn, _| {
            assert!(conn.is_autocommit());
            conn.query_row("SELECT COUNT(*) FROM repair_probe", [], |row| {
                row.get::<_, i64>(0)
            })
            .map_err(|_| "recovery probe failed".to_string())
        })
        .expect("original database remains usable after identity restoration");

        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[cfg(unix)]
    #[test]
    fn stable_connection_rejects_a_same_target_final_symlink() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("same-target-symlink tempdir");
        let active_path = temp_dir.path().join("active.db");
        let displaced_path = temp_dir.path().join("active-original.db");
        let active_path_string = active_path.to_string_lossy().into_owned();
        let db = DbState::new(&active_path_string).expect("open active database");

        std::fs::rename(&active_path, &displaced_path).expect("move active database");
        std::os::unix::fs::symlink(&displaced_path, &active_path)
            .expect("replace pathname with same-target symlink");

        let error = db
            .with_stable_active_connection(|_, _| Ok(()))
            .expect_err("final symlink must fail even when it resolves to the open file");
        assert_eq!(error, "Database temporarily unavailable");

        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);
    }

    #[test]
    fn publication_snapshot_waits_for_reconnect_commit_and_returns_matching_envelope() {
        let _test_guard = TEST_MUTEX
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let saved_active_path = get_active_db_path().ok();
        let saved_env_path = std::env::var("ORION_DB_PATH").ok();
        let temp_dir = tempfile::tempdir().expect("publication-snapshot-gate tempdir");
        let temp_root = temp_dir.path().canonicalize().expect("canonical tempdir");
        let first_path = temp_root.join("first.db").to_string_lossy().into_owned();
        let second_path = temp_root.join("second.db").to_string_lossy().into_owned();
        let db = Arc::new(DbState::new(&first_path).expect("open first database"));
        let original_publication =
            get_active_database_publication().expect("original profile publication");
        let original_generation = original_publication
            .profile_generation
            .parse::<u64>()
            .expect("canonical original profile generation");

        let (swapped_tx, swapped_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let (reconnect_finished_tx, reconnect_finished_rx) = mpsc::channel();
        let reconnect_db = Arc::clone(&db);
        let reconnect_path = second_path.clone();
        let reconnect = std::thread::spawn(move || {
            ACTIVE_DB_AFTER_CONNECTION_SWAP_HOOK.with(|slot| {
                *slot.borrow_mut() = Some(Box::new(move || {
                    swapped_tx.send(()).expect("report connection swap");
                    release_rx.recv().expect("release reconnect publication");
                }));
            });
            let result = reconnect_db.reconnect(&reconnect_path);
            reconnect_finished_tx
                .send(result)
                .expect("report reconnect result");
        });
        swapped_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("reconnect reaches swap-before-publication seam");

        let (gate_event_tx, gate_event_rx) = mpsc::channel();
        let (snapshot_tx, snapshot_rx) = mpsc::channel();
        let snapshot = std::thread::spawn(move || {
            ACTIVE_DB_PUBLICATION_GATE_EVENT_HOOK.with(|slot| {
                *slot.borrow_mut() = Some(Box::new(move |event| {
                    gate_event_tx
                        .send(event)
                        .expect("report publication gate event");
                }));
            });
            snapshot_tx
                .send(get_active_database_publication())
                .expect("report publication snapshot");
        });
        let contention_event = gate_event_rx.recv_timeout(Duration::from_secs(5));

        release_tx
            .send(())
            .expect("allow reconnect publication commit");
        let acquired_event = gate_event_rx.recv_timeout(Duration::from_secs(5));
        reconnect_finished_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("reconnect must not deadlock")
            .expect("reconnect commits matching publication");
        let observed_publication = snapshot_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("snapshot completes after reconnect commit")
            .expect("new profile publication");
        reconnect.join().expect("join reconnect thread");
        snapshot.join().expect("join publication snapshot thread");
        let final_publication =
            get_active_database_publication().expect("final profile publication");

        drop(db);
        restore_active_db_state(saved_active_path, saved_env_path);

        assert_eq!(
            contention_event.expect("snapshot reaches the held dispatch write gate"),
            ActiveDatabasePublicationGateEvent::Contended
        );
        assert_eq!(
            acquired_event.expect("snapshot acquires the dispatch read gate after reconnect"),
            ActiveDatabasePublicationGateEvent::Acquired
        );
        assert_eq!(observed_publication, final_publication);
        assert_eq!(observed_publication.authority.database_path, second_path);
        assert_ne!(
            observed_publication.authority,
            original_publication.authority
        );
        assert!(
            observed_publication
                .profile_generation
                .parse::<u64>()
                .expect("canonical new profile generation")
                > original_generation
        );
    }
}
