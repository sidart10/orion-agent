//! OSV malware pre-flight (api.osv.dev) for managed CLI-tool installs.
//!
//! Before Orion installs a curated npm catalog package, query the public OSV database
//! for CONFIRMED-malware advisories (`MAL-*` ids) on the EXACT resolved
//! `(ecosystem, name, version)`. This is the supply-chain compensating control
//! that makes relaxing exact pins (the `majorFloat` policy) safe.
//!
//! ## Why native Rust (premortem T1)
//! The sidecar's `osv-malware-check.mjs` is a *command-shape* check
//! (`inferEcosystem('npm') → null`) that FAILS OPEN by construction for an
//! installer's argv, folds clean+error into one silent `null`, and is reachable
//! only via fire-and-forget IPC. The npm install path in cli_tools.rs runs in
//! Rust and calls `osv_preflight` (`install_python_tool` does not), so the gate
//! lives here as a STRUCTURED `(ecosystem, name, version)` check that:
//!   - **fails CLOSED** on a positive `MAL-*` hit (block before the subprocess), and
//!   - **fails OPEN, with a distinct logged warning,** only on a transport error.
//! `Clean` and `TransportError` are DISTINCT verdicts (never folded), so the
//! "proceeded despite not verifying" path is observable.
//!
//! ## Necessary-but-insufficient
//! OSV is `MAL-*`-only and checks the *named* package only — it cannot see the
//! transitive dependency tree (closed by `--ignore-scripts`) and cannot catch a
//! fresh typosquat with no advisory yet (closed by human catalog curation). Never
//! present "OSV passed" / "resolves" as sufficient to allow an off-catalog install.
//!
//! Env:
//!   `OSV_ENDPOINT`        — override the query URL (tests / self-host).
//!   `ORION_OSV_DISABLED=1` — ops escape hatch: skip the check entirely (fail-open, logged).

use std::time::Duration;

/// Public OSV query endpoint (free, Google-maintained, ~300ms typical latency).
pub const DEFAULT_ENDPOINT: &str = "https://api.osv.dev/v1/query";
/// Bounded so a slow/hung OSV never stalls an install for long.
const TIMEOUT: Duration = Duration::from_secs(8);

/// Verdict of an OSV pre-flight. `Clean` and `TransportError` are deliberately
/// DISTINCT so the caller fails CLOSED on `Malware` but fails OPEN (logged) on a
/// transport error — the premortem's core T1 requirement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OsvVerdict {
    /// No confirmed-malware advisory for this exact `(ecosystem, name, version)`.
    Clean,
    /// Confirmed malware — the install MUST be blocked (fail closed).
    Malware { ids: Vec<String>, message: String },
    /// OSV was unreachable / timed out / non-2xx / unparseable. Caller proceeds
    /// (fail open) but MUST log this distinctly.
    TransportError(String),
}

/// Resolve the query endpoint (test / self-host override via `OSV_ENDPOINT`).
fn endpoint() -> String {
    std::env::var("OSV_ENDPOINT").unwrap_or_else(|_| DEFAULT_ENDPOINT.to_string())
}

/// Pure: extract `MAL-*` advisory ids + a short message from an OSV response body.
/// Returns `None` when there are no confirmed-malware advisories (i.e. clean).
/// Regular CVEs (non-`MAL-*`) are intentionally ignored.
pub fn parse_malware_verdict(
    name: &str,
    ecosystem: &str,
    json: &serde_json::Value,
) -> Option<(Vec<String>, String)> {
    let vulns = json.get("vulns").and_then(|v| v.as_array())?;
    let mut ids: Vec<String> = Vec::new();
    let mut summaries: Vec<String> = Vec::new();
    for v in vulns {
        let id = v.get("id").and_then(|i| i.as_str()).unwrap_or("");
        if id.starts_with("MAL-") {
            ids.push(id.to_string());
            let summary = v.get("summary").and_then(|s| s.as_str()).unwrap_or(id);
            summaries.push(summary.chars().take(100).collect::<String>());
        }
    }
    if ids.is_empty() {
        return None;
    }
    let shown: Vec<String> = ids.iter().take(3).cloned().collect();
    let message = format!(
        "Package \"{}\" ({}) has known malware advisories: {}. {}",
        name,
        ecosystem,
        shown.join(", "),
        summaries.into_iter().take(3).collect::<Vec<_>>().join("; ")
    );
    Some((ids, message))
}

/// Pure: map a verdict to an install gate decision + emit the right log line.
/// `Err(message)` ⇒ block the install (confirmed malware). `Ok(())` ⇒ proceed
/// (clean, or fail-open-on-transport-error which is logged distinctly).
pub fn verdict_to_gate(
    verdict: OsvVerdict,
    ecosystem: &str,
    name: &str,
    version: &str,
) -> Result<(), String> {
    match verdict {
        OsvVerdict::Clean => Ok(()),
        OsvVerdict::Malware { ids, message } => {
            eprintln!(
                "[osv] BLOCKED {}:{}@{} — confirmed malware {:?}",
                ecosystem, name, version, ids
            );
            Err(message)
        }
        OsvVerdict::TransportError(e) => {
            // Fail OPEN — but log distinctly (the proceed-on-error path MUST be visible).
            eprintln!(
                "[osv] WARN transport error for {}:{}@{} ({}) — proceeding WITHOUT malware \
                 verification (fail-open)",
                ecosystem, name, version, e
            );
            Ok(())
        }
    }
}

/// Query OSV for confirmed malware on an EXACT `(ecosystem, name, version)`.
///
/// `version` SHOULD be the concrete resolved version — never a floating range
/// (resolve-once → vet-exact → install-exact closes the floating TOCTOU). `query_url`
/// is the endpoint (use [`endpoint`] in production; a mock in tests).
pub async fn check_package_malware(
    ecosystem: &str,
    name: &str,
    version: Option<&str>,
    query_url: &str,
) -> OsvVerdict {
    let mut body = serde_json::json!({ "package": { "name": name, "ecosystem": ecosystem } });
    if let Some(v) = version {
        body["version"] = serde_json::Value::String(v.to_string());
    }

    let client = match reqwest::Client::builder().timeout(TIMEOUT).build() {
        Ok(c) => c,
        Err(e) => return OsvVerdict::TransportError(format!("client build: {e}")),
    };
    let resp = client
        .post(query_url)
        .header("User-Agent", "orion-osv-check/1.0")
        .json(&body)
        .send()
        .await;
    let resp = match resp {
        Ok(r) => r,
        Err(e) => return OsvVerdict::TransportError(format!("request: {e}")),
    };
    if !resp.status().is_success() {
        return OsvVerdict::TransportError(format!("http status {}", resp.status()));
    }
    let json: serde_json::Value = match resp.json().await {
        Ok(j) => j,
        Err(e) => return OsvVerdict::TransportError(format!("parse: {e}")),
    };
    match parse_malware_verdict(name, ecosystem, &json) {
        Some((ids, message)) => OsvVerdict::Malware { ids, message },
        None => OsvVerdict::Clean,
    }
}

/// Install-time OSV gate. Returns `Err(message)` ONLY on confirmed malware (fail
/// closed). Returns `Ok(())` on clean, on a transport error (fail open, logged),
/// and when disabled via `ORION_OSV_DISABLED=1` (logged). Call this BEFORE the
/// install subprocess runs.
pub async fn osv_preflight(
    ecosystem: &str,
    name: &str,
    version: Option<&str>,
) -> Result<(), String> {
    if std::env::var("ORION_OSV_DISABLED").as_deref() == Ok("1") {
        eprintln!(
            "[osv] disabled via ORION_OSV_DISABLED — skipping malware pre-flight for {}:{}",
            ecosystem, name
        );
        return Ok(());
    }
    let verdict = check_package_malware(ecosystem, name, version, &endpoint()).await;
    verdict_to_gate(verdict, ecosystem, name, version.unwrap_or("*"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    // ── parse_malware_verdict (pure) ────────────────────────────────────────

    #[test]
    fn parse_flags_only_mal_advisories() {
        let json = serde_json::json!({
            "vulns": [
                { "id": "MAL-2024-0001", "summary": "malicious package" },
                { "id": "CVE-2024-9999", "summary": "a regular cve, ignored" },
            ]
        });
        let v = parse_malware_verdict("evil", "npm", &json).expect("should flag MAL-*");
        assert_eq!(v.0, vec!["MAL-2024-0001"]);
        assert!(v.1.contains("MAL-2024-0001"));
        assert!(v.1.contains("malicious package"));
    }

    #[test]
    fn parse_clean_when_only_cves_or_empty() {
        let cve_only =
            serde_json::json!({ "vulns": [{ "id": "CVE-2024-1", "summary": "x" }] });
        assert!(parse_malware_verdict("pkg", "npm", &cve_only).is_none());
        let empty = serde_json::json!({ "vulns": [] });
        assert!(parse_malware_verdict("pkg", "npm", &empty).is_none());
        let no_field = serde_json::json!({});
        assert!(parse_malware_verdict("pkg", "npm", &no_field).is_none());
    }

    // ── verdict_to_gate (pure) — fail-closed vs fail-open ───────────────────

    #[test]
    fn gate_blocks_on_malware() {
        let v = OsvVerdict::Malware {
            ids: vec!["MAL-1".into()],
            message: "bad".into(),
        };
        assert!(verdict_to_gate(v, "npm", "evil", "1.0.0").is_err());
    }

    #[test]
    fn gate_proceeds_on_clean() {
        assert!(verdict_to_gate(OsvVerdict::Clean, "npm", "ok", "1.0.0").is_ok());
    }

    #[test]
    fn gate_fails_open_on_transport_error() {
        let v = OsvVerdict::TransportError("unreachable".into());
        assert!(verdict_to_gate(v, "npm", "pkg", "1.0.0").is_ok());
    }

    // ── check_package_malware (network, mock endpoint — no global env) ───────

    /// Minimal one-shot HTTP/1.1 mock returning `body` with status 200.
    fn spawn_mock(body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let addr = listener.local_addr().expect("addr");
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf); // drain request headers (best-effort)
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });
        format!("http://{}/v1/query", addr)
    }

    #[tokio::test]
    async fn check_returns_malware_for_mal_advisory() {
        let url = spawn_mock(r#"{"vulns":[{"id":"MAL-2024-0001","summary":"malware"}]}"#);
        let v = check_package_malware("npm", "evil-pkg", Some("1.0.0"), &url).await;
        assert!(matches!(v, OsvVerdict::Malware { .. }), "got {v:?}");
    }

    #[tokio::test]
    async fn check_returns_clean_for_empty_vulns() {
        let url = spawn_mock(r#"{"vulns":[]}"#);
        let v = check_package_malware("npm", "good-pkg", Some("1.0.0"), &url).await;
        assert_eq!(v, OsvVerdict::Clean);
    }

    #[tokio::test]
    async fn check_fails_open_on_unreachable_endpoint() {
        // Port 1 on loopback is not listening → connection refused → TransportError.
        let v =
            check_package_malware("npm", "pkg", Some("1.0.0"), "http://127.0.0.1:1/v1/query").await;
        assert!(matches!(v, OsvVerdict::TransportError(_)), "got {v:?}");
    }
}
