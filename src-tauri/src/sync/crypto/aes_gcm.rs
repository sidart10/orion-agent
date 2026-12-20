use aes_gcm::aead::Aead;
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use rand::RngCore;

use super::CryptoError;

const VERSION_BYTE: u8 = 0x00;
const IV_LEN: usize = 12;
const TAG_LEN: usize = 16;
const MIN_ENCRYPTED_LEN: usize = 1 + IV_LEN + TAG_LEN; // 29

/// Encrypt raw bytes with AES-256-GCM.
///
/// Wire format: [0x00][IV: 12][ciphertext+tag: N+16]
pub fn encrypt_bytes(data: &[u8], key: &[u8; 32]) -> Vec<u8> {
    let cipher = Aes256Gcm::new(key.into());

    let mut iv_bytes = [0u8; IV_LEN];
    rand::rngs::OsRng.fill_bytes(&mut iv_bytes);
    let nonce = Nonce::from(iv_bytes);

    // aes-gcm encrypt returns ciphertext || tag (concatenated)
    let ciphertext_with_tag = cipher.encrypt(&nonce, data).expect("AES-GCM encrypt should not fail");

    let mut result = Vec::with_capacity(1 + IV_LEN + ciphertext_with_tag.len());
    result.push(VERSION_BYTE);
    result.extend_from_slice(&iv_bytes);
    result.extend_from_slice(&ciphertext_with_tag);
    result
}

/// Decrypt raw bytes from AES-256-GCM.
pub fn decrypt_bytes(encrypted: &[u8], key: &[u8; 32]) -> Result<Vec<u8>, CryptoError> {
    if encrypted.len() < MIN_ENCRYPTED_LEN {
        return Err(CryptoError::DataTooShort {
            expected: MIN_ENCRYPTED_LEN,
            actual: encrypted.len(),
        });
    }
    if encrypted[0] != VERSION_BYTE {
        return Err(CryptoError::InvalidVersion(encrypted[0]));
    }

    let iv_bytes: [u8; IV_LEN] = encrypted[1..1 + IV_LEN]
        .try_into()
        .map_err(|_| CryptoError::AesDecryptionFailed)?;
    let nonce = Nonce::from(iv_bytes);
    let ciphertext_with_tag = &encrypted[1 + IV_LEN..];

    let cipher = Aes256Gcm::new(key.into());
    cipher
        .decrypt(&nonce, ciphertext_with_tag)
        .map_err(|_| CryptoError::AesDecryptionFailed)
}

/// Encrypt a JSON value with AES-256-GCM.
///
/// Wire format: [0x00][IV: 12][ciphertext: N][tag: 16]
pub fn encrypt_message(data: &serde_json::Value, key: &[u8; 32]) -> Vec<u8> {
    let json_bytes = serde_json::to_vec(data).expect("JSON serialization should not fail");
    encrypt_bytes(&json_bytes, key)
}

/// Decrypt an AES-256-GCM encrypted message back to a JSON value.
pub fn decrypt_message(encrypted: &[u8], key: &[u8; 32]) -> Result<serde_json::Value, CryptoError> {
    let plaintext = decrypt_bytes(encrypted, key)?;
    serde_json::from_slice(&plaintext).map_err(CryptoError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // -----------------------------------------------------------------------
    // Helper: generate a deterministic 32-byte key for testing
    // -----------------------------------------------------------------------
    fn test_key(byte: u8) -> [u8; 32] {
        [byte; 32]
    }

    // =======================================================================
    // Test 1: encrypt/decrypt roundtrip with a JSON string
    // =======================================================================
    #[test]
    fn test_encrypt_decrypt_message_roundtrip_string() {
        let key = test_key(0xAA);
        let data = json!("Hello, World!");

        let encrypted = encrypt_message(&data, &key);
        let decrypted = decrypt_message(&encrypted, &key).expect("decrypt should succeed");

        assert_eq!(decrypted, data, "roundtrip should preserve JSON string");
    }

    // =======================================================================
    // Test 2: encrypt/decrypt roundtrip with a JSON object
    // =======================================================================
    #[test]
    fn test_encrypt_decrypt_message_roundtrip_object() {
        let key = test_key(0xBB);
        let data = json!({
            "role": "user",
            "content": {"type": "text", "text": "hello"},
            "localKey": "abc123"
        });

        let encrypted = encrypt_message(&data, &key);
        let decrypted = decrypt_message(&encrypted, &key).expect("decrypt should succeed");

        assert_eq!(decrypted, data, "roundtrip should preserve JSON object");
    }

    // =======================================================================
    // Test 3: encrypt/decrypt roundtrip with deeply nested JSON
    // =======================================================================
    #[test]
    fn test_encrypt_decrypt_message_roundtrip_nested_object() {
        let key = test_key(0xCC);
        let data = json!({
            "agentState": {
                "requests": {
                    "req1": {"status": "completed", "result": {"data": [1, 2, 3]}},
                    "req2": {"status": "pending"}
                },
                "completedRequests": {
                    "req0": {"status": "done", "nested": {"deep": {"value": true}}}
                }
            }
        });

        let encrypted = encrypt_message(&data, &key);
        let decrypted = decrypt_message(&encrypted, &key).expect("decrypt should succeed");

        assert_eq!(decrypted, data, "roundtrip should preserve nested JSON");
    }

    // =======================================================================
    // Test 4: wire format verification
    // =======================================================================
    #[test]
    fn test_encrypt_message_wire_format() {
        let key = test_key(0xDD);
        let data = json!("test");

        let encrypted = encrypt_message(&data, &key);

        // Version byte
        assert_eq!(encrypted[0], 0x00, "first byte should be version 0x00");

        // IV is bytes 1..13 (12 bytes)
        assert!(encrypted.len() >= 29, "output should be at least 29 bytes");

        // Compute expected length: JSON serialization of "test" is `"test"` = 6 bytes
        let json_bytes = serde_json::to_vec(&data).unwrap();
        let expected_len = json_bytes.len() + 29; // 1 version + 12 IV + N ciphertext + 16 tag
        assert_eq!(
            encrypted.len(),
            expected_len,
            "wire format length should be json_len({}) + 29 = {}, got {}",
            json_bytes.len(),
            expected_len,
            encrypted.len(),
        );
    }

    // =======================================================================
    // Test 5: encryption is nondeterministic (random IV)
    // =======================================================================
    #[test]
    fn test_encrypt_message_nondeterministic() {
        let key = test_key(0xEE);
        let data = json!("same value");

        let encrypted1 = encrypt_message(&data, &key);
        let encrypted2 = encrypt_message(&data, &key);

        assert_ne!(
            encrypted1, encrypted2,
            "two encryptions of same plaintext should differ (random IV)"
        );
    }

    // =======================================================================
    // Test 6: wrong key fails decryption
    // =======================================================================
    #[test]
    fn test_decrypt_message_wrong_key_fails() {
        let key_a = test_key(0x01);
        let key_b = test_key(0x02);
        let data = json!("secret");

        let encrypted = encrypt_message(&data, &key_a);
        let result = decrypt_message(&encrypted, &key_b);

        assert!(
            result.is_err(),
            "decryption with wrong key should fail"
        );
    }

    // =======================================================================
    // Test 7: tampered ciphertext fails
    // =======================================================================
    #[test]
    fn test_decrypt_message_tampered_ciphertext_fails() {
        let key = test_key(0xFF);
        let data = json!("integrity check");

        let mut encrypted = encrypt_message(&data, &key);

        // Flip a byte in the ciphertext region (after version + IV = byte 13+)
        if encrypted.len() > 14 {
            encrypted[14] ^= 0xFF;
        }

        let result = decrypt_message(&encrypted, &key);
        assert!(
            result.is_err(),
            "tampered ciphertext should fail GCM tag check"
        );
    }

    // =======================================================================
    // Test 8: tampered tag fails
    // =======================================================================
    #[test]
    fn test_decrypt_message_tampered_tag_fails() {
        let key = test_key(0xAB);
        let data = json!("tag check");

        let mut encrypted = encrypt_message(&data, &key);

        // Flip a byte in the last 16 bytes (auth tag)
        let len = encrypted.len();
        encrypted[len - 1] ^= 0xFF;

        let result = decrypt_message(&encrypted, &key);
        assert!(
            result.is_err(),
            "tampered auth tag should fail decryption"
        );
    }

    // =======================================================================
    // Test 9: tampered IV fails
    // =======================================================================
    #[test]
    fn test_decrypt_message_tampered_iv_fails() {
        let key = test_key(0xCD);
        let data = json!("iv check");

        let mut encrypted = encrypt_message(&data, &key);

        // Flip a byte in the IV region (bytes 1..13)
        encrypted[5] ^= 0xFF;

        let result = decrypt_message(&encrypted, &key);
        assert!(
            result.is_err(),
            "tampered IV should fail decryption"
        );
    }

    // =======================================================================
    // Test 10: wrong version byte fails
    // =======================================================================
    #[test]
    fn test_decrypt_message_wrong_version_byte_fails() {
        let key = test_key(0xDE);
        let data = json!("version check");

        let mut encrypted = encrypt_message(&data, &key);

        // Change version byte from 0x00 to 0x01
        encrypted[0] = 0x01;

        let result = decrypt_message(&encrypted, &key);
        assert!(
            result.is_err(),
            "version byte != 0x00 should be rejected"
        );
    }

    // =======================================================================
    // Test 11: too-short input fails gracefully
    // =======================================================================
    #[test]
    fn test_decrypt_message_too_short_fails() {
        let key = test_key(0xF0);

        let inputs: Vec<Vec<u8>> = vec![
            vec![],              // empty
            vec![0x00],          // just version byte
            vec![0x00; 13],      // version + IV, no ciphertext or tag
            vec![0x00; 28],      // one byte short of minimum (29)
        ];

        for (i, input) in inputs.iter().enumerate() {
            let result = decrypt_message(input, &key);
            assert!(
                result.is_err(),
                "too-short input {} (len={}) should return Err",
                i,
                input.len(),
            );
        }
    }

    // =======================================================================
    // Test 12: raw bytes encrypt/decrypt roundtrip
    // =======================================================================
    #[test]
    fn test_encrypt_bytes_decrypt_bytes_roundtrip() {
        let key = test_key(0x77);
        let data = b"arbitrary binary data \x00\xff\xfe";

        let encrypted = encrypt_bytes(data, &key);
        let decrypted = decrypt_bytes(&encrypted, &key).expect("bytes decrypt should succeed");

        assert_eq!(
            &decrypted[..],
            &data[..],
            "raw bytes roundtrip should preserve data"
        );
    }

    // =======================================================================
    // Test 13: empty JSON object
    // =======================================================================
    #[test]
    fn test_encrypt_message_empty_object() {
        let key = test_key(0x88);
        let data = json!({});

        let encrypted = encrypt_message(&data, &key);

        // "{}" is 2 bytes in JSON, so output = 2 + 29 = 31
        assert_eq!(
            encrypted.len(),
            31,
            "empty object should produce 31-byte output (2 JSON bytes + 29 overhead)"
        );

        let decrypted = decrypt_message(&encrypted, &key).expect("empty object decrypt should work");
        assert_eq!(decrypted, data, "empty object roundtrip failed");
    }

    // =======================================================================
    // Test 14: JSON null
    // =======================================================================
    #[test]
    fn test_encrypt_message_null_value() {
        let key = test_key(0x99);
        let data = serde_json::Value::Null;

        let encrypted = encrypt_message(&data, &key);
        let decrypted = decrypt_message(&encrypted, &key).expect("null decrypt should work");

        assert_eq!(decrypted, data, "null roundtrip failed");
    }

    // =======================================================================
    // Test 15: large payload (100KB)
    // =======================================================================
    #[test]
    fn test_encrypt_message_large_payload() {
        let key = test_key(0x66);
        // Create a large JSON string (~100KB)
        let big_string: String = "A".repeat(100_000);
        let data = json!({"payload": big_string});

        let encrypted = encrypt_message(&data, &key);

        // Verify it's at least 100KB + overhead
        assert!(
            encrypted.len() > 100_000,
            "encrypted output should be larger than 100KB"
        );

        let decrypted = decrypt_message(&encrypted, &key).expect("large payload decrypt should work");
        assert_eq!(decrypted, data, "large payload roundtrip failed");
    }

    // =======================================================================
    // Test 16: unicode content
    // =======================================================================
    #[test]
    fn test_encrypt_message_unicode_content() {
        let key = test_key(0x55);
        let data = json!({"text": "Hello"});

        let encrypted = encrypt_message(&data, &key);
        let decrypted = decrypt_message(&encrypted, &key).expect("unicode decrypt should work");

        assert_eq!(decrypted, data, "unicode roundtrip failed");
    }
}
