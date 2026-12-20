use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read as IoRead, Write as IoWrite};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

// ── Sensitive env vars meant to be kept out of PTY children (pty_spawn does
// not strip them today; see the note in pty_spawn) ─────────────────────
const SENSITIVE_VARS: &[&str] = &[
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "LANGFUSE_PUBLIC_KEY",
    "LANGFUSE_SECRET_KEY",
    "LANGFUSE_BASE_URL",
    "DEVICE_ID",
    "ORION_PROXY_URL",
];

// ── Event payloads ─────────────────────────────────────────────────────
#[derive(Clone, Serialize)]
struct PtyDataPayload {
    id: u32,
    data: String,
}

#[derive(Clone, Serialize)]
struct PtyExitPayload {
    id: u32,
    #[serde(rename = "exitCode")]
    exit_code: i32,
}

// ── Managed state ──────────────────────────────────────────────────────
pub struct PtySession {
    pub writer: Box<dyn IoWrite + Send>,
    pub child: Box<dyn portable_pty::Child + Send>,
    pub master: Box<dyn portable_pty::MasterPty + Send>,
}

pub struct PtyState {
    pub sessions: Mutex<HashMap<u32, PtySession>>,
    pub next_id: Mutex<u32>,
}

impl Default for PtyState {
    fn default() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
            next_id: Mutex::new(1),
        }
    }
}

// Terminal uses the real vault path as cwd — no filesystem normalization needed.

// ── Commands ───────────────────────────────────────────────────────────

/// Spawn a new PTY process. Returns the handle ID.
#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: tauri::State<'_, PtyState>,
    shell: String,
    args: Vec<String>,
    cwd: String,
    cols: u16,
    rows: u16,
) -> Result<u32, String> {
    // Guard: max 10 concurrent PTY sessions to prevent unbounded process accumulation
    {
        let sessions = state.sessions.lock().map_err(|e| format!("Lock error: {}", e))?;
        if sessions.len() >= 10 {
            return Err(
                "Too many PTY sessions (max 10). Close existing terminals first.".to_string(),
            );
        }
    }

    let pty_system = native_pty_system();
    let effective_cwd = cwd;

    let size = PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    };

    let pair = pty_system
        .openpty(size)
        .map_err(|e| format!("Failed to open PTY: {}", e))?;

    // Build command (the environment is NOT sanitized; see the note below)
    let mut cmd = CommandBuilder::new(&shell);
    for arg in &args {
        cmd.arg(arg);
    }
    cmd.cwd(&effective_cwd);

    // NOTE: CommandBuilder::new already seeds the full process env, so this
    // loop does not remove SENSITIVE_VARS from the child (that needs env_remove).
    for (key, value) in std::env::vars() {
        if !SENSITIVE_VARS.contains(&key.as_str()) {
            cmd.env(key, value);
        }
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("Failed to spawn PTY child: {}", e))?;

    // Get reader for stdout thread
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| format!("Failed to clone PTY reader: {}", e))?;

    // Get writer for stdin
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| format!("Failed to take PTY writer: {}", e))?;

    // Allocate ID
    let id = {
        let mut next_id = state
            .next_id
            .lock()
            .map_err(|e| format!("Lock error: {}", e))?;
        let id = *next_id;
        *next_id = next_id.wrapping_add(1);
        id
    };

    // Insert session
    {
        let mut sessions = state
            .sessions
            .lock()
            .map_err(|e| format!("Lock error: {}", e))?;
        sessions.insert(
            id,
            PtySession {
                writer,
                child,
                master: pair.master,
            },
        );
    }

    // Spawn reader thread that emits events to the frontend
    let app_handle = app.clone();
    let pty_id = id;
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => {
                    // EOF — process exited
                    break;
                }
                Ok(n) => {
                    let data = String::from_utf8_lossy(&buf[..n]).to_string();
                    let _ = app_handle.emit("pty:data", PtyDataPayload { id: pty_id, data });
                }
                Err(e) => {
                    eprintln!("[pty] Reader error for id {}: {}", pty_id, e);
                    break;
                }
            }
        }

        // Try to get exit code from the child
        let exit_code = if let Some(state) = app_handle.try_state::<PtyState>() {
            if let Ok(mut sessions) = state.sessions.lock() {
                if let Some(session) = sessions.get_mut(&pty_id) {
                    // Try to wait for the child to get exit status
                    match session.child.try_wait() {
                        Ok(Some(status)) => {
                            if status.success() {
                                0
                            } else {
                                1
                            }
                        }
                        _ => -1,
                    }
                } else {
                    -1
                }
            } else {
                -1
            }
        } else {
            -1
        };

        let _ = app_handle.emit(
            "pty:exit",
            PtyExitPayload {
                id: pty_id,
                exit_code,
            },
        );

        // Clean up session from state
        if let Some(state) = app_handle.try_state::<PtyState>() {
            if let Ok(mut sessions) = state.sessions.lock() {
                sessions.remove(&pty_id);
            }
        }
    });

    Ok(id)
}

/// Write data to a PTY's stdin.
#[tauri::command]
pub fn pty_write(state: tauri::State<'_, PtyState>, id: u32, data: String) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|e| format!("Lock error: {}", e))?;

    let session = sessions
        .get_mut(&id)
        .ok_or_else(|| format!("PTY session {} not found", id))?;

    session
        .writer
        .write_all(data.as_bytes())
        .map_err(|e| format!("Write error: {}", e))?;

    session
        .writer
        .flush()
        .map_err(|e| format!("Flush error: {}", e))?;

    Ok(())
}

/// Resize a PTY.
#[tauri::command]
pub fn pty_resize(
    state: tauri::State<'_, PtyState>,
    id: u32,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    let sessions = state
        .sessions
        .lock()
        .map_err(|e| format!("Lock error: {}", e))?;

    let session = sessions
        .get(&id)
        .ok_or_else(|| format!("PTY session {} not found", id))?;

    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("Resize error: {}", e))?;

    Ok(())
}

/// Kill ALL PTY processes. Called on app shutdown.
pub fn pty_kill_all(state: &PtyState) {
    if let Ok(mut sessions) = state.sessions.lock() {
        let ids: Vec<u32> = sessions.keys().copied().collect();
        for id in ids {
            if let Some(mut session) = sessions.remove(&id) {
                let _ = session.child.kill();
                let _ = session.child.wait();
                eprintln!("[pty] Killed session {} on shutdown", id);
            }
        }
    }
}

/// Kill a PTY process and clean up the session.
#[tauri::command]
pub fn pty_kill(state: tauri::State<'_, PtyState>, id: u32) -> Result<(), String> {
    let mut sessions = state
        .sessions
        .lock()
        .map_err(|e| format!("Lock error: {}", e))?;

    if let Some(mut session) = sessions.remove(&id) {
        // Kill the child process
        let _ = session.child.kill();
        // Wait to reap the child so we don't leave zombies
        let _ = session.child.wait();
        Ok(())
    } else {
        // Already cleaned up (e.g., process exited naturally) — not an error
        Ok(())
    }
}
