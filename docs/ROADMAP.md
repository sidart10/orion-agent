# Known Issues & Public Roadmap

Orion Agent is under active development. This list summarizes the known open bugs and planned engineering work as of the initial public release, prioritized by user impact.

## High-Priority Functional Bugs

### Automations & Scheduled Jobs
- **Cron & autopilot memory bridge replies:** Scheduled jobs can drop `orion` memory/PARA tool bridge replies and time out; wire a dedicated memory bridge for background cron/autopilot runs.
- **Autopilot transcript persistence:** Autopilot runs dispatched inside the cron host do not yet persist their conversation transcript.
- **Session/run tools in background jobs:** `agent_info`, run cancellation, and session tools need fixes for cron execution contexts.
- **Plain cron acceptance gate:** Non-autopilot scheduled jobs should respect the same user acceptance guardrails as autopilot jobs.

### Chat, Hooks & Canvas
- **Project session identity:** Opening a new project session can reopen a previous conversation without resetting its runtime identity.
- **Hook script environment:** Custom hook scripts need `ORION_DB_PATH`, `ORION_VAULT_ROOT`, and session context passed consistently.
- **Canvas MCP calls on OpenAI routes:** Canvas panel updates sent through the MCP proxy on OpenAI model routes can be missed.
- **Canvas error recovery:** Replace full-panel takeover on artifact render failures with a non-destructive fallback and retry flow.
- **Freeform AskUserQuestion input:** Allow freeform answers alongside structured choices when the composer is mounted.

### Memory, Search & PARA Vault
- **Memory DB mutex contention:** `memory_search`, `memory_store`, and `memory_edit` can re-lock the SQLite mutex while generating embeddings.
- **Hybrid memory search thresholds:** Webview `memory_search` default `min_score` thresholds can exceed typical hybrid chunk scores.
- **Archive edge cases:** Archiving fails if the target month directory under `Archive/` does not exist yet; PARA task tags and archive semantics need hardening.
- **PARA Inbox review queue:** Captured inbox items do not yet consistently populate the needs-review queue.

### External MCP & OAuth
- **GitHub MCP OAuth without DCR:** Consume user-supplied OAuth client credentials so servers without Dynamic Client Registration (like GitHub) connect cleanly.
- **Expired MCP session recovery:** Automatically re-initialize external MCP servers on mid-session `404` session-expiry responses.

## Platform Support (Linux & Windows)
macOS (Apple Silicon) is the primary tested platform. Known cross-platform fixes in progress:
- **Linux:** First-run onboarding seed can fail on `para_tasks.seq`, causing `manage_task` creation to time out.
- **Windows:** Legacy sidecar manager Git Bash probe and CCW CLI delegation paths need Windows-safe handling.

## Architecture & Modernization Roadmap
- **Pi SDK modernization:** Upgrade `@earendil-works/pi-ai` & `pi-coding-agent` to `1.6.1+`, adopt native `@earendil-works/pi-mcp` for external MCP transports, and evaluate `@earendil-works/pi-durable` for crash-recoverable background runs.
- **Tool surface consolidation:** Retire legacy `orion-tools` / CCW CLI shims in favor of one unified Pi-native Orion tool package.
- **Permission system alignment:** Finish grant-based child environments and honest access-profile presets.
- **Settings & diagnostics polish:** On-disk log rotation, desktop notifications backend, and moving local storage disclosures cleanly into Privacy & Data.
- **Local-only Archive Q&A:** Route `askArchive` and `neighborhoodProse` directly through the user's configured BYOK/Ollama model instead of requiring an optional proxy endpoint.
