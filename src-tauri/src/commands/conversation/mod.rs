//! Conversation Commands
//!
//! Tauri IPC commands for conversation persistence.
//! Story 3.7: Auto-Save Message on Receive
//! Story 3.8: Atomic Write Transactions
//!
//! Uses rusqlite for transaction support (tauri-plugin-sql lacks this).
//! Schema is defined by Drizzle in TypeScript - we just insert/update.

mod types;
mod crud;
mod active_requests;
mod project_switch;

pub use crud::*;
pub use active_requests::*;
pub use project_switch::*;

#[cfg(test)]
mod tests;
