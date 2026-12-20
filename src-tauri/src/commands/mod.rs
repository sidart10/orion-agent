#[allow(dead_code)]
pub mod audit;
pub mod auth;
pub mod canvas;
mod chat;
mod conversation;
pub mod cron;
pub mod db;
mod device;
#[allow(dead_code)]
pub mod events;
pub mod memory;
pub(crate) mod para;
pub mod permission;
mod question;
mod session;
pub mod session_lineage;
pub mod slash_commands;
pub mod sync;
// IMPL-002b: canvas_screenshot agent perception loop — Rust capture command
pub mod canvas_capture;
// IMPL-019c: OrionBridge tools.invoke round-trip — forwards to the sidecar's
// active bound canUseTool (same permission path as the SDK query, Codex #4152).
pub mod anthropic_oauth;
pub mod bot;
pub mod canvas_bridge;
pub mod capability;
pub mod cli_tools;
pub mod codex_oauth;
pub mod config;
pub mod design_systems;
pub mod library;
pub mod mcp;
pub mod mcp_oauth;
pub mod ollama;
pub mod onboarding;
pub mod osv;
pub mod plugins;
pub mod pty;
pub mod sentry;
pub mod sidebar_pins;
pub mod skill;
pub mod task;
pub(crate) mod tool_validation;
pub mod vault;
// Multica backend port (IMPL-002): agents + task_runs IPC
pub mod agents;
pub mod task_runs;
// Multica backend port (IMPL-003): comments + mentions + derived activity view
pub mod activity;
pub mod mentions;
pub mod task_comments;
// Multica backend port (IMPL-004): autopilot CRUD + fire/accept/dismiss
pub mod autopilots;
// IMPL-017: Subagent-events read + cleanup commands
pub mod subagent_events;
// BYOK credentials IPC layer (PLAN-byok-credentials-2026-05-19, VAL-003)
pub mod credentials;
// OpenRouter PKCE OAuth sign-in (PLAN-byok-credentials-2026-05-19, VAL-023)
pub mod openrouter_oauth;
// F-005 PARA 4th Cornerstone — Archive (IMPL-006): archive/restore + rules
pub mod archive;

pub use canvas::*;
pub use audit::*;
pub use chat::*;
pub use conversation::*;
pub use cron::*;
pub use db::*;
pub use device::*;
pub use memory::*;
pub use para::*;
pub use permission::*;
pub use question::*;
pub use session::*;
pub use session_lineage::*;
pub use slash_commands::*;
pub use sync::*;
// IMPL-002b
pub use canvas_capture::*;
// IMPL-019c
pub use anthropic_oauth::*;
pub use auth::*;
pub use bot::*;
pub use canvas_bridge::*;
pub use capability::*;
pub use cli_tools::*;
pub use codex_oauth::*;
pub use config::*;
pub use library::*;
pub use mcp::*;
pub use mcp_oauth::*;
pub use ollama::*;
pub use plugins::*;
pub use pty::*;
pub use sentry::*;
pub use sidebar_pins::*;
pub use skill::*;
pub use task::*;
pub use vault::*;
// Multica backend port (IMPL-002)
pub use agents::*;
pub use task_runs::*;
// Multica backend port (IMPL-003)
pub use activity::*;
pub use mentions::*;
pub use task_comments::*;
// IMPL-017
pub use credentials::*;
pub use subagent_events::*;
// OpenRouter PKCE OAuth sign-in (VAL-023)
pub use openrouter_oauth::*;
