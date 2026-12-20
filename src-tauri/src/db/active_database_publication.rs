//! Private Spec 9 Ticket 3A publication state.
//!
//! This module is intentionally not part of the crate API. Protocol 2 keeps
//! serializing only [`ActiveDatabaseAuthority`] through `QueryOptions`; the
//! publication envelope remains dormant until the atomic Ticket 3B cutover.

use crate::sidecar::types::ActiveDatabaseAuthority;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileDatabasePublicationV1 {
    pub(crate) schema_version: u32,
    /// Canonical positive decimal string. String encoding preserves the full
    /// u64 range across the future JavaScript boundary without rounding.
    pub(crate) profile_generation: String,
    pub(crate) authority: ActiveDatabaseAuthority,
}

#[derive(Debug)]
pub(super) struct PublishedActiveDatabaseAuthority {
    pub(super) envelope: ProfileDatabasePublicationV1,
    /// Retained OS handle. Keeping it open is required for stable Windows file
    /// identity and lets every dispatch reject rename/unlink/replace races.
    pub(super) handle: same_file::Handle,
}

#[derive(Debug)]
pub(super) struct ActiveDatabasePublicationState {
    pub(super) current: Option<PublishedActiveDatabaseAuthority>,
    pub(super) last_issued_generation: u64,
}

impl ActiveDatabasePublicationState {
    pub(super) const fn empty() -> Self {
        Self {
            current: None,
            last_issued_generation: 0,
        }
    }

    pub(super) fn reserve_generation(&mut self) -> Result<u64, rusqlite::Error> {
        let generation = self
            .last_issued_generation
            .checked_add(1)
            .ok_or(rusqlite::Error::InvalidQuery)?;
        self.last_issued_generation = generation;
        Ok(generation)
    }
}

/// One atomic publication for every active-database field. Readers never see
/// a path from one vault paired with another vault's handle, tuple, or instance
/// ID; reconnect swaps or restores the complete record under one mutex.
pub(super) static ACTIVE_DATABASE_AUTHORITY: Mutex<ActiveDatabasePublicationState> =
    Mutex::new(ActiveDatabasePublicationState::empty());

pub(super) fn snapshot() -> Result<ProfileDatabasePublicationV1, String> {
    ACTIVE_DATABASE_AUTHORITY
        .lock()
        .map_err(|_| "Database temporarily unavailable".to_string())?
        .current
        .as_ref()
        .map(|published| published.envelope.clone())
        .ok_or_else(|| "No active database authority set".to_string())
}

#[cfg(test)]
pub(super) fn snapshot_for_test() -> Result<ProfileDatabasePublicationV1, String> {
    snapshot()
}

#[cfg(test)]
mod tests {
    use super::ProfileDatabasePublicationV1;
    use crate::sidecar::types::{ActiveDatabaseAuthority, DatabaseFileIdentityV1};

    #[test]
    fn private_envelope_preserves_full_u64_generation_as_decimal_string() {
        let publication = ProfileDatabasePublicationV1 {
            schema_version: 1,
            profile_generation: "18446744073709551615".to_string(),
            authority: ActiveDatabaseAuthority {
                schema_version: 1,
                database_path: "/Users/example/Orion/vaults/user/orion.db".to_string(),
                file_identity: DatabaseFileIdentityV1 {
                    kind: "node-stat-v1".to_string(),
                    dev: "18446744073709551615".to_string(),
                    ino: "9007199254740993".to_string(),
                },
                database_instance_id: "b".repeat(64),
            },
        };

        assert_eq!(
            serde_json::to_value(publication).unwrap(),
            serde_json::json!({
                "schemaVersion": 1,
                "profileGeneration": "18446744073709551615",
                "authority": {
                    "schemaVersion": 1,
                    "databasePath": "/Users/example/Orion/vaults/user/orion.db",
                    "fileIdentity": {
                        "kind": "node-stat-v1",
                        "dev": "18446744073709551615",
                        "ino": "9007199254740993",
                    },
                    "databaseInstanceId": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                },
            })
        );
    }
}
