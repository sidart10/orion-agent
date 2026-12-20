use keyring::Entry;

use super::CryptoError;

const KEYCHAIN_USER: &str = "master_secret";

pub struct OrionKeystore {
    service: String,
}

impl OrionKeystore {
    pub fn new(service: &str) -> Self {
        Self {
            service: service.to_string(),
        }
    }

    pub fn store_master_secret(&self, secret: &[u8; 32]) -> Result<(), CryptoError> {
        let entry = Entry::new(&self.service, KEYCHAIN_USER)
            .map_err(|e| CryptoError::KeystoreError(e.to_string()))?;
        let hex_secret = hex::encode(secret);
        entry
            .set_password(&hex_secret)
            .map_err(|e| CryptoError::KeystoreError(e.to_string()))
    }

    pub fn load_master_secret(&self) -> Result<Option<[u8; 32]>, CryptoError> {
        let entry = Entry::new(&self.service, KEYCHAIN_USER)
            .map_err(|e| CryptoError::KeystoreError(e.to_string()))?;
        match entry.get_password() {
            Ok(hex_str) => {
                let bytes = hex::decode(&hex_str)
                    .map_err(|e| CryptoError::KeystoreError(format!("invalid hex: {}", e)))?;
                if bytes.len() != 32 {
                    return Err(CryptoError::KeystoreError(format!(
                        "expected 32 bytes, got {}",
                        bytes.len()
                    )));
                }
                let mut arr = [0u8; 32];
                arr.copy_from_slice(&bytes);
                Ok(Some(arr))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(CryptoError::KeystoreError(e.to_string())),
        }
    }

    pub fn delete_master_secret(&self) -> Result<(), CryptoError> {
        let entry = Entry::new(&self.service, KEYCHAIN_USER)
            .map_err(|e| CryptoError::KeystoreError(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()), // Already gone
            Err(e) => Err(CryptoError::KeystoreError(e.to_string())),
        }
    }

    pub fn has_master_secret(&self) -> bool {
        matches!(self.load_master_secret(), Ok(Some(_)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // -----------------------------------------------------------------------
    // Helper: generate a unique test service name to avoid keychain collisions
    // -----------------------------------------------------------------------
    fn test_service() -> String {
        format!(
            "com.orionagent.app.test-{}",
            uuid::Uuid::new_v4()
        )
    }

    // =======================================================================
    // Test 1: store and load roundtrip
    // =======================================================================
    #[test]
    #[ignore] // Requires macOS Keychain access
    fn test_store_and_load_master_secret() {
        let service = test_service();
        let ks = OrionKeystore::new(&service);
        let secret = [0x42u8; 32];

        ks.store_master_secret(&secret).expect("store should succeed");
        let loaded = ks.load_master_secret().expect("load should succeed");

        assert_eq!(
            loaded,
            Some(secret),
            "loaded secret should match stored secret"
        );

        // Cleanup
        let _ = ks.delete_master_secret();
    }

    // =======================================================================
    // Test 2: load nonexistent returns None
    // =======================================================================
    #[test]
    #[ignore] // Requires macOS Keychain access
    fn test_load_nonexistent_returns_none() {
        let service = test_service();
        let ks = OrionKeystore::new(&service);

        let loaded = ks.load_master_secret().expect("load should not error");
        assert_eq!(
            loaded, None,
            "loading from empty keychain should return None"
        );
    }

    // =======================================================================
    // Test 3: has_master_secret false when empty
    // =======================================================================
    #[test]
    #[ignore] // Requires macOS Keychain access
    fn test_has_master_secret_false_when_empty() {
        let service = test_service();
        let ks = OrionKeystore::new(&service);

        assert!(
            !ks.has_master_secret(),
            "has_master_secret should be false when nothing stored"
        );
    }

    // =======================================================================
    // Test 4: has_master_secret true after store
    // =======================================================================
    #[test]
    #[ignore] // Requires macOS Keychain access
    fn test_has_master_secret_true_after_store() {
        let service = test_service();
        let ks = OrionKeystore::new(&service);
        let secret = [0xAA; 32];

        ks.store_master_secret(&secret).expect("store should succeed");

        assert!(
            ks.has_master_secret(),
            "has_master_secret should be true after storing"
        );

        // Cleanup
        let _ = ks.delete_master_secret();
    }

    // =======================================================================
    // Test 5: delete removes the stored secret
    // =======================================================================
    #[test]
    #[ignore] // Requires macOS Keychain access
    fn test_delete_master_secret() {
        let service = test_service();
        let ks = OrionKeystore::new(&service);
        let secret = [0xBB; 32];

        // Store and verify
        ks.store_master_secret(&secret).expect("store should succeed");
        assert!(ks.has_master_secret(), "should exist after store");

        // Delete and verify
        ks.delete_master_secret().expect("delete should succeed");
        assert!(!ks.has_master_secret(), "should not exist after delete");

        let loaded = ks.load_master_secret().expect("load after delete should not error");
        assert_eq!(loaded, None, "load after delete should return None");
    }

    // =======================================================================
    // Test 6: store overwrites existing
    // =======================================================================
    #[test]
    #[ignore] // Requires macOS Keychain access
    fn test_store_overwrites_existing() {
        let service = test_service();
        let ks = OrionKeystore::new(&service);
        let secret_a = [0x11; 32];
        let secret_b = [0x22; 32];

        ks.store_master_secret(&secret_a).expect("first store should succeed");
        ks.store_master_secret(&secret_b).expect("second store should succeed");

        let loaded = ks.load_master_secret().expect("load should succeed");
        assert_eq!(
            loaded,
            Some(secret_b),
            "loaded secret should be the second (overwritten) value"
        );

        // Cleanup
        let _ = ks.delete_master_secret();
    }

    // =======================================================================
    // Test 7: different services are isolated
    // =======================================================================
    #[test]
    #[ignore] // Requires macOS Keychain access
    fn test_different_services_are_isolated() {
        let service_a = test_service();
        let service_b = test_service();
        let ks_a = OrionKeystore::new(&service_a);
        let ks_b = OrionKeystore::new(&service_b);
        let secret_a = [0xAA; 32];
        let secret_b = [0xBB; 32];

        ks_a.store_master_secret(&secret_a).expect("store A should succeed");
        ks_b.store_master_secret(&secret_b).expect("store B should succeed");

        let loaded_a = ks_a.load_master_secret().expect("load A should succeed");
        let loaded_b = ks_b.load_master_secret().expect("load B should succeed");

        assert_eq!(loaded_a, Some(secret_a), "service A should have its own secret");
        assert_eq!(loaded_b, Some(secret_b), "service B should have its own secret");

        // Cleanup
        let _ = ks_a.delete_master_secret();
        let _ = ks_b.delete_master_secret();
    }
}
