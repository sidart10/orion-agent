//! Sentry crash reporting IPC commands
//!
//! Stores the Sentry DSN received from the Worker /config endpoint
//! and exposes it to the frontend via IPC.

use crate::db::DbState;
use std::sync::Mutex;
use tauri::State;

/// Sentry DSN, set from check_app_config (Worker) or resolve_sentry_dsn (.env fallback).
/// Uses Mutex (not OnceLock) so a later successful fetch can overwrite an earlier None
/// (pre-mortem T1: first-launch network failure would poison OnceLock permanently).
static SENTRY_DSN: Mutex<Option<String>> = Mutex::new(None);

pub fn set_sentry_dsn(dsn: Option<String>) {
    if let Some(ref d) = dsn {
        // Only overwrite if we have a real DSN — never downgrade Some → None
        if let Ok(mut guard) = SENTRY_DSN.lock() {
            *guard = Some(d.clone());
        }
    }
}

pub fn get_sentry_dsn_value() -> Option<String> {
    SENTRY_DSN.lock().ok().and_then(|guard| guard.clone())
}

#[tauri::command]
pub fn get_sentry_dsn() -> Option<String> {
    get_sentry_dsn_value()
}

/// Telemetry is opt-IN (decision #6, PLAN-settings-v3-completion §5).
///
/// Reads the `telemetry_opt_out` user preference: a missing row or DB error
/// means opted OUT (fail private); an explicit 'true'/'false' row keeps its
/// meaning. The ORION_TELEMETRY_OPT_OUT env var remains a launch-environment
/// kill switch that always wins when set.
#[tauri::command]
pub fn get_telemetry_opt_out(db: State<'_, DbState>) -> bool {
    let env_opt_out =
        std::env::var("ORION_TELEMETRY_OPT_OUT").map_or(false, |v| v == "1" || v == "true");
    if env_opt_out {
        return true;
    }

    let conn = match db.conn.lock() {
        Ok(c) => c,
        Err(_) => return true, // DB unavailable → opted out (fail private)
    };
    let result: Result<String, _> = conn.query_row(
        "SELECT value FROM user_preferences WHERE key = 'telemetry_opt_out'",
        [],
        |row| row.get(0),
    );
    match result {
        Ok(value) => value == "true",
        Err(_) => true, // unset → opted out (opt-in default)
    }
}
