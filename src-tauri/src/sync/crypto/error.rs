use thiserror::Error;

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("Invalid version byte: expected 0x00, got 0x{0:02x}")]
    InvalidVersion(u8),

    #[error("Data too short: need at least {expected} bytes, got {actual}")]
    DataTooShort { expected: usize, actual: usize },

    #[error("NaCl box decryption failed (authentication error)")]
    BoxDecryptionFailed,

    #[error("AES-GCM decryption failed (authentication error)")]
    AesDecryptionFailed,

    #[error("JSON serialization error: {0}")]
    JsonError(#[from] serde_json::Error),

    #[error("Keystore error: {0}")]
    KeystoreError(String),
}
