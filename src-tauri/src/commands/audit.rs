//! Audit Logging Module
//!
//! Story 2.4: Audit Logging (NFR-4.6, NFR-4.8)
//!
//! Logs all tool calls to JSONL files for audit and debugging.
//! Sanitizes sensitive data per NFR-4.7.
//!
//! Note: Infrastructure built ahead of wiring into sidecar pipeline.
//! Will be connected when audit trail is enabled in the UI.

use chrono::{Duration, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::events::AuditToolPayload;
use crate::sidecar::events::ToolSurfaceDiagnostic;

const RUNTIME_DIAGNOSTIC_RETENTION_DAYS: i64 = 14;
const RUNTIME_DIAGNOSTIC_MAX_READ: usize = 500;
const RUNTIME_DIAGNOSTIC_MAX_SCAN_BYTES: usize = 8 * 1024 * 1024;
const RUNTIME_DIAGNOSTIC_MAX_LINE_BYTES: usize = 64 * 1024;
const RUNTIME_DIAGNOSTIC_READ_CHUNK_BYTES: usize = 8 * 1024;
const RUNTIME_DIAGNOSTIC_MAX_TOOL_NAMES: usize = 32;

// =============================================================================
// Audit Logger
// =============================================================================

/// Audit logger that writes tool calls to JSONL files
pub struct AuditLogger {
    log_dir: PathBuf,
    writer: Mutex<Option<BufWriter<File>>>,
    current_date: Mutex<String>,
}

impl AuditLogger {
    /// Create a new audit logger
    ///
    /// Logs are written to `{app_data_dir}/audit/YYYY-MM-DD.jsonl`
    pub fn new(app_data_dir: PathBuf) -> Self {
        let log_dir = app_data_dir.join("audit");

        // Ensure audit directory exists
        if let Err(e) = fs::create_dir_all(&log_dir) {
            eprintln!("[audit] Failed to create audit directory: {}", e);
        }

        Self {
            log_dir,
            writer: Mutex::new(None),
            current_date: Mutex::new(String::new()),
        }
    }

    /// Log a tool call event
    pub fn log_tool_call(&self, payload: &AuditToolPayload) -> std::io::Result<()> {
        let today = Utc::now().format("%Y-%m-%d").to_string();

        // Check if we need to rotate to a new file
        let mut current_date = self.current_date.lock().unwrap();
        let mut writer_guard = self.writer.lock().unwrap();

        if *current_date != today || writer_guard.is_none() {
            // Close existing writer
            if let Some(ref mut w) = *writer_guard {
                w.flush()?;
            }

            // Open new file for today
            let log_path = self.log_dir.join(format!("{}.jsonl", today));
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&log_path)?;

            *writer_guard = Some(BufWriter::new(file));
            *current_date = today;
        }

        // Write the log entry
        if let Some(ref mut writer) = *writer_guard {
            let json = serde_json::to_string(payload)?;
            writeln!(writer, "{}", json)?;
            writer.flush()?;
        }

        Ok(())
    }

    /// Get the path to today's audit log
    pub fn get_today_log_path(&self) -> PathBuf {
        let today = Utc::now().format("%Y-%m-%d").to_string();
        self.log_dir.join(format!("{}.jsonl", today))
    }

    /// List all audit log files
    pub fn list_logs(&self) -> std::io::Result<Vec<PathBuf>> {
        let mut logs = Vec::new();

        if self.log_dir.exists() {
            for entry in fs::read_dir(&self.log_dir)? {
                let entry = entry?;
                let path = entry.path();
                if path.extension().map(|e| e == "jsonl").unwrap_or(false) {
                    logs.push(path);
                }
            }
        }

        // Sort by filename (date order)
        logs.sort();
        Ok(logs)
    }

    /// Read entries from a specific log file
    pub fn read_log(&self, date: &str) -> std::io::Result<Vec<AuditToolPayload>> {
        let log_path = self.log_dir.join(format!("{}.jsonl", date));

        if !log_path.exists() {
            return Ok(Vec::new());
        }

        let content = fs::read_to_string(&log_path)?;
        let entries: Vec<AuditToolPayload> = content
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect();

        Ok(entries)
    }

    /// Get total entry count for a date
    pub fn count_entries(&self, date: &str) -> std::io::Result<usize> {
        let log_path = self.log_dir.join(format!("{}.jsonl", date));

        if !log_path.exists() {
            return Ok(0);
        }

        let content = fs::read_to_string(&log_path)?;
        Ok(content.lines().count())
    }
}

// =============================================================================
// Singleton Instance
// =============================================================================

use std::sync::OnceLock;

static AUDIT_LOGGER: OnceLock<AuditLogger> = OnceLock::new();

/// Initialize the global audit logger
pub fn init_audit_logger(app_data_dir: PathBuf) {
    let _ = AUDIT_LOGGER.set(AuditLogger::new(app_data_dir));
}

/// Get the global audit logger
pub fn get_audit_logger() -> Option<&'static AuditLogger> {
    AUDIT_LOGGER.get()
}

/// Log a tool call (convenience function)
pub fn log_tool_call(payload: &AuditToolPayload) {
    if let Some(logger) = get_audit_logger() {
        if let Err(e) = logger.log_tool_call(payload) {
            eprintln!("[audit] Failed to log tool call: {}", e);
        }
    }
}

// =============================================================================
// Runtime diagnostics
// =============================================================================

/// A deliberately redacted record for production runtime contract failures.
/// The record excludes tool arguments/schemas, credentials, account IDs, vault
/// paths, prompts, and model responses. `request_id` is retained only to join
/// a user-visible failure to the local support bundle.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeDiagnosticRecord {
    pub timestamp: String,
    pub request_id: String,
    pub code: String,
    pub diagnostic: ToolSurfaceDiagnostic,
}

pub struct RuntimeDiagnosticLogger {
    log_dir: PathBuf,
    writer: Mutex<Option<BufWriter<File>>>,
    current_date: Mutex<String>,
}

impl RuntimeDiagnosticLogger {
    /// Runtime diagnostics are stored separately from tool-call audit data so
    /// support export can remain narrow and privacy preserving.
    pub fn new(app_data_dir: PathBuf) -> Self {
        let log_dir = app_data_dir.join("runtime-diagnostics");
        if let Err(error) = fs::create_dir_all(&log_dir) {
            eprintln!(
                "[runtime-diagnostics] Failed to create directory: {}",
                error
            );
        }

        let logger = Self {
            log_dir,
            writer: Mutex::new(None),
            current_date: Mutex::new(String::new()),
        };
        if let Err(error) = logger.prune_expired() {
            eprintln!(
                "[runtime-diagnostics] Failed to prune expired logs: {}",
                error
            );
        }
        logger
    }

    pub fn log_tool_surface_mismatch(
        &self,
        request_id: &str,
        diagnostic: &ToolSurfaceDiagnostic,
    ) -> std::io::Result<()> {
        let today = Utc::now().format("%Y-%m-%d").to_string();
        let mut current_date = self.current_date.lock().unwrap();
        let mut writer_guard = self.writer.lock().unwrap();

        if *current_date != today || writer_guard.is_none() {
            if let Some(ref mut writer) = *writer_guard {
                writer.flush()?;
            }
            self.prune_expired()?;
            let log_path = self.log_dir.join(format!("{}.jsonl", today));
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_path)?;
            *writer_guard = Some(BufWriter::new(file));
            *current_date = today;
        }

        let record = RuntimeDiagnosticRecord {
            timestamp: Utc::now().to_rfc3339(),
            request_id: truncate(request_id, 128),
            code: "PI_TOOL_SURFACE_MISMATCH".to_string(),
            diagnostic: sanitize_tool_surface_diagnostic(diagnostic),
        };
        if let Some(ref mut writer) = *writer_guard {
            writeln!(writer, "{}", serde_json::to_string(&record)?)?;
            writer.flush()?;
        }
        Ok(())
    }

    /// Return newest records first. Record and byte caps prevent a support
    /// command from loading or scanning an unbounded local log.
    pub fn read_recent(&self, limit: usize) -> std::io::Result<Vec<RuntimeDiagnosticRecord>> {
        let limit = limit.min(RUNTIME_DIAGNOSTIC_MAX_READ);
        if limit == 0 {
            return Ok(Vec::new());
        }

        let mut paths = Vec::new();
        if self.log_dir.exists() {
            for entry in fs::read_dir(&self.log_dir)? {
                let path = entry?.path();
                if path.extension().map(|ext| ext == "jsonl").unwrap_or(false) {
                    paths.push(path);
                }
            }
        }
        paths.sort_by(|a, b| b.file_name().cmp(&a.file_name()));

        let mut records = Vec::new();
        let mut remaining_byte_budget = RUNTIME_DIAGNOSTIC_MAX_SCAN_BYTES;
        for path in paths {
            read_runtime_diagnostics_file_newest_first(
                &path,
                limit,
                &mut remaining_byte_budget,
                &mut records,
            )?;
            if records.len() == limit || remaining_byte_budget == 0 {
                break;
            }
        }
        Ok(records)
    }

    fn prune_expired(&self) -> std::io::Result<()> {
        if !self.log_dir.exists() {
            return Ok(());
        }
        // Keep exactly today plus the preceding 13 calendar files (14 total).
        let cutoff = Utc::now().date_naive()
            - Duration::days(RUNTIME_DIAGNOSTIC_RETENTION_DAYS.saturating_sub(1));
        for entry in fs::read_dir(&self.log_dir)? {
            let path = entry?.path();
            let Some(stem) = path.file_stem().and_then(|value| value.to_str()) else {
                continue;
            };
            let Ok(date) = NaiveDate::parse_from_str(stem, "%Y-%m-%d") else {
                continue;
            };
            if date < cutoff {
                fs::remove_file(path)?;
            }
        }
        Ok(())
    }
}

/// Read complete JSONL records backwards without ever materializing the whole
/// file. `remaining_byte_budget` is shared across daily files so one malformed
/// or unexpectedly large file cannot make the support command unbounded.
fn read_runtime_diagnostics_file_newest_first(
    path: &Path,
    record_limit: usize,
    remaining_byte_budget: &mut usize,
    records: &mut Vec<RuntimeDiagnosticRecord>,
) -> std::io::Result<()> {
    if records.len() >= record_limit || *remaining_byte_budget == 0 {
        return Ok(());
    }

    let mut file = File::open(path)?;
    let mut position = file.metadata()?.len();
    let mut suffix = Vec::new();
    let mut dropping_oversized_line = false;
    let mut chunk = vec![0_u8; RUNTIME_DIAGNOSTIC_READ_CHUNK_BYTES];

    while position > 0 && records.len() < record_limit && *remaining_byte_budget > 0 {
        let read_size = position
            .min(RUNTIME_DIAGNOSTIC_READ_CHUNK_BYTES as u64)
            .min(*remaining_byte_budget as u64) as usize;
        let chunk_start = position - read_size as u64;
        file.seek(SeekFrom::Start(chunk_start))?;
        file.read_exact(&mut chunk[..read_size])?;
        position = chunk_start;
        *remaining_byte_budget -= read_size;

        let bytes = &chunk[..read_size];
        let mut segment_end = bytes.len();
        for newline_index in bytes
            .iter()
            .enumerate()
            .rev()
            .filter_map(|(index, byte)| (*byte == b'\n').then_some(index))
        {
            if !dropping_oversized_line {
                push_runtime_diagnostic_line(
                    &bytes[newline_index + 1..segment_end],
                    &suffix,
                    record_limit,
                    records,
                );
            }
            if records.len() == record_limit {
                return Ok(());
            }

            suffix.clear();
            dropping_oversized_line = false;
            segment_end = newline_index;
        }

        let prefix = &bytes[..segment_end];
        if !dropping_oversized_line {
            if prefix.len() <= RUNTIME_DIAGNOSTIC_MAX_LINE_BYTES.saturating_sub(suffix.len()) {
                let mut next_suffix = Vec::with_capacity(prefix.len() + suffix.len());
                next_suffix.extend_from_slice(prefix);
                next_suffix.extend_from_slice(&suffix);
                suffix = next_suffix;
            } else {
                suffix.clear();
                dropping_oversized_line = true;
            }
        }
    }

    // Only the physical start of the file makes this a complete first line.
    // If the byte budget ended mid-line, the fragment must not be parsed.
    if position == 0 && !dropping_oversized_line && records.len() < record_limit {
        push_runtime_diagnostic_line(&[], &suffix, record_limit, records);
    }

    Ok(())
}

fn push_runtime_diagnostic_line(
    prefix: &[u8],
    suffix: &[u8],
    record_limit: usize,
    records: &mut Vec<RuntimeDiagnosticRecord>,
) {
    if records.len() >= record_limit || (prefix.is_empty() && suffix.is_empty()) {
        return;
    }
    if prefix.len() > RUNTIME_DIAGNOSTIC_MAX_LINE_BYTES.saturating_sub(suffix.len()) {
        return;
    }

    if suffix.is_empty() {
        if let Ok(record) = serde_json::from_slice::<RuntimeDiagnosticRecord>(prefix) {
            records.push(record);
        }
        return;
    }

    let mut line = Vec::with_capacity(prefix.len() + suffix.len());
    line.extend_from_slice(prefix);
    line.extend_from_slice(suffix);
    if let Ok(record) = serde_json::from_slice::<RuntimeDiagnosticRecord>(&line) {
        records.push(record);
    }
}

fn truncate(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

fn sanitize_tool_surface_diagnostic(diagnostic: &ToolSurfaceDiagnostic) -> ToolSurfaceDiagnostic {
    ToolSurfaceDiagnostic {
        registration_version: diagnostic.registration_version,
        stage: diagnostic.stage.as_deref().map(|value| truncate(value, 64)),
        route: diagnostic
            .route
            .as_deref()
            .map(|value| truncate(value, 128)),
        api_family: diagnostic
            .api_family
            .as_deref()
            .map(|value| truncate(value, 64)),
        expected_tool_count: diagnostic.expected_tool_count,
        registered_tool_count: diagnostic.registered_tool_count,
        active_tool_count: diagnostic.active_tool_count,
        sdk_tool_count: diagnostic.sdk_tool_count,
        tool_name_fingerprint: truncate(&diagnostic.tool_name_fingerprint, 128),
        tool_names: diagnostic
            .tool_names
            .iter()
            .take(RUNTIME_DIAGNOSTIC_MAX_TOOL_NAMES)
            .map(|name| truncate(name, 128))
            .collect(),
        cache_reuse: diagnostic.cache_reuse,
    }
}

static RUNTIME_DIAGNOSTIC_LOGGER: OnceLock<RuntimeDiagnosticLogger> = OnceLock::new();

pub fn init_runtime_diagnostic_logger(app_data_dir: PathBuf) {
    let _ = RUNTIME_DIAGNOSTIC_LOGGER.set(RuntimeDiagnosticLogger::new(app_data_dir));
}

pub fn log_tool_surface_mismatch(request_id: &str, diagnostic: &ToolSurfaceDiagnostic) {
    if let Some(logger) = RUNTIME_DIAGNOSTIC_LOGGER.get() {
        if let Err(error) = logger.log_tool_surface_mismatch(request_id, diagnostic) {
            eprintln!("[runtime-diagnostics] Failed to log mismatch: {}", error);
        }
    }
}

#[tauri::command]
pub fn get_runtime_diagnostics(
    limit: Option<usize>,
) -> Result<Vec<RuntimeDiagnosticRecord>, String> {
    let Some(logger) = RUNTIME_DIAGNOSTIC_LOGGER.get() else {
        return Ok(Vec::new());
    };
    logger
        .read_recent(limit.unwrap_or(100))
        .map_err(|error| format!("Failed to read runtime diagnostics: {}", error))
}

#[tauri::command]
pub async fn get_access_policy_diagnostics(
    app_state: tauri::State<'_, crate::state::AppState>,
    conversation_id: String,
) -> Result<serde_json::Value, String> {
    let id = format!("access-policy-diagnostics-{}", uuid::Uuid::new_v4());
    let response = app_state
        .sidecar_registry
        .send_command_with_response(
            &conversation_id,
            crate::sidecar::SidecarCommand::AccessPolicyDiagnostics { id: id.clone() },
            &id,
            std::time::Duration::from_secs(2),
        )
        .await?;
    response
        .get("diagnostics")
        .cloned()
        .ok_or_else(|| "Access-policy diagnostic response was malformed".to_string())
}

// =============================================================================
// Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_audit_logger_creates_directory() {
        let temp = tempdir().unwrap();
        let logger = AuditLogger::new(temp.path().to_path_buf());

        assert!(temp.path().join("audit").exists());
        drop(logger);
    }

    #[test]
    fn test_audit_logger_writes_jsonl() {
        let temp = tempdir().unwrap();
        let logger = AuditLogger::new(temp.path().to_path_buf());

        let payload = AuditToolPayload::started(
            "req_123",
            "session_456",
            "Read",
            "tool_789",
            serde_json::json!({"path": "/test.txt"}),
        );

        logger.log_tool_call(&payload).unwrap();

        let today = Utc::now().format("%Y-%m-%d").to_string();
        let entries = logger.read_log(&today).unwrap();

        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].tool_name, "Read");
    }

    fn mismatch_diagnostic() -> ToolSurfaceDiagnostic {
        ToolSurfaceDiagnostic {
            registration_version: Some(1),
            stage: Some("pi-session:fresh".to_string()),
            route: Some("openai/gpt-5.4".to_string()),
            api_family: Some("openai-responses".to_string()),
            expected_tool_count: 3,
            registered_tool_count: 0,
            active_tool_count: 0,
            sdk_tool_count: 0,
            tool_name_fingerprint: "abc123".to_string(),
            tool_names: vec!["read".to_string(), "mcp__orion__query_para".to_string()],
            cache_reuse: false,
        }
    }

    fn runtime_record(request_id: &str) -> RuntimeDiagnosticRecord {
        RuntimeDiagnosticRecord {
            timestamp: "2026-07-09T00:00:00Z".to_string(),
            request_id: request_id.to_string(),
            code: "PI_TOOL_SURFACE_MISMATCH".to_string(),
            diagnostic: mismatch_diagnostic(),
        }
    }

    fn write_runtime_record(file: &mut File, request_id: &str) {
        writeln!(
            file,
            "{}",
            serde_json::to_string(&runtime_record(request_id)).unwrap()
        )
        .unwrap();
    }

    #[test]
    fn runtime_diagnostic_logger_writes_redacted_bounded_records() {
        let temp = tempdir().unwrap();
        let logger = RuntimeDiagnosticLogger::new(temp.path().to_path_buf());
        logger
            .log_tool_surface_mismatch("req_123", &mismatch_diagnostic())
            .unwrap();

        let records = logger.read_recent(10).unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].code, "PI_TOOL_SURFACE_MISMATCH");
        assert_eq!(records[0].request_id, "req_123");
        assert_eq!(records[0].diagnostic.expected_tool_count, 3);

        let raw = fs::read_to_string(
            temp.path()
                .join("runtime-diagnostics")
                .join(format!("{}.jsonl", Utc::now().format("%Y-%m-%d"))),
        )
        .unwrap();
        assert!(!raw.contains("arguments"));
        assert!(!raw.contains("schema"));
        assert!(!raw.contains("account"));
    }

    #[test]
    fn runtime_diagnostic_logger_prunes_expired_files_and_caps_reads() {
        let temp = tempdir().unwrap();
        let logger = RuntimeDiagnosticLogger::new(temp.path().to_path_buf());
        let old_date = (Utc::now().date_naive() - Duration::days(30))
            .format("%Y-%m-%d")
            .to_string();
        let old_path = temp
            .path()
            .join("runtime-diagnostics")
            .join(format!("{}.jsonl", old_date));
        fs::write(&old_path, "{}\n").unwrap();
        logger.prune_expired().unwrap();
        assert!(!old_path.exists());

        for index in 0..3 {
            logger
                .log_tool_surface_mismatch(&format!("req_{}", index), &mismatch_diagnostic())
                .unwrap();
        }
        let records = logger.read_recent(2).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0].request_id, "req_2");
        assert_eq!(records[1].request_id, "req_1");
    }

    #[test]
    fn runtime_diagnostic_reader_skips_oversized_and_malformed_lines_across_daily_files() {
        let temp = tempdir().unwrap();
        let logger = RuntimeDiagnosticLogger::new(temp.path().to_path_buf());
        let log_dir = temp.path().join("runtime-diagnostics");
        let yesterday = (Utc::now().date_naive() - Duration::days(1)).format("%Y-%m-%d");
        let today = Utc::now().format("%Y-%m-%d");

        let mut older_file = File::create(log_dir.join(format!("{}.jsonl", yesterday))).unwrap();
        write_runtime_record(&mut older_file, "req_previous_day");
        drop(older_file);

        let mut current_file = File::create(log_dir.join(format!("{}.jsonl", today))).unwrap();
        write_runtime_record(&mut current_file, "req_current_older");
        let oversized_chunk = [b'x'; RUNTIME_DIAGNOSTIC_READ_CHUNK_BYTES];
        for _ in 0..=(RUNTIME_DIAGNOSTIC_MAX_LINE_BYTES / RUNTIME_DIAGNOSTIC_READ_CHUNK_BYTES) {
            current_file.write_all(&oversized_chunk).unwrap();
        }
        current_file.write_all(b"\n{malformed-json}\n").unwrap();
        write_runtime_record(&mut current_file, "req_current_newest");
        drop(current_file);

        let records = logger.read_recent(3).unwrap();
        let request_ids: Vec<&str> = records
            .iter()
            .map(|record| record.request_id.as_str())
            .collect();
        assert_eq!(
            request_ids,
            vec![
                "req_current_newest",
                "req_current_older",
                "req_previous_day"
            ]
        );
    }

    #[test]
    fn runtime_diagnostic_reader_stops_at_byte_budget_in_oversized_log() {
        let temp = tempdir().unwrap();
        let logger = RuntimeDiagnosticLogger::new(temp.path().to_path_buf());
        let path = temp
            .path()
            .join("runtime-diagnostics")
            .join(format!("{}.jsonl", Utc::now().format("%Y-%m-%d")));
        let mut file = File::create(&path).unwrap();
        write_runtime_record(&mut file, "req_before_oversized_tail");
        let record_end = file.stream_position().unwrap();
        file.set_len(record_end + RUNTIME_DIAGNOSTIC_MAX_SCAN_BYTES as u64 + 1)
            .unwrap();
        drop(file);

        assert!(fs::metadata(path).unwrap().len() > RUNTIME_DIAGNOSTIC_MAX_SCAN_BYTES as u64);
        assert!(logger.read_recent(1).unwrap().is_empty());
    }
}
