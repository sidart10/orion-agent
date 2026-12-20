//! Integration tests for the Orion crypto pipeline.
//!
//! Tests the full flow: master_secret -> HKDF -> NaCl Box (DEK wrapping) -> AES-GCM (content encryption)

use orion_butler_lib::sync::crypto::hkdf;
use orion_butler_lib::sync::crypto::nacl_box;
use orion_butler_lib::sync::crypto::aes_gcm;

use serde_json::json;

// ===========================================================================
// Test 1: Full encryption pipeline for a session message
// ===========================================================================
#[test]
fn test_full_encryption_pipeline_session_message() {
    // 1. Master secret (fixed for test reproducibility)
    let master_secret = [0x42u8; 32];

    // 2. Derive content data key via HKDF (production path)
    let content_data_key = hkdf::derive_key(&master_secret, "Happy EnCoder", &["content"]);
    assert_eq!(content_data_key.len(), 32);

    // 3. Seed keypair from the content data key
    let (content_pub, content_secret) = nacl_box::seed_keypair(&content_data_key);

    // 4. Generate a session DEK (deterministic for testing)
    let dek: [u8; 32] = {
        let mut d = [0u8; 32];
        for (i, byte) in d.iter_mut().enumerate() {
            *byte = (i as u8).wrapping_mul(7).wrapping_add(0x10);
        }
        d
    };

    // 5. Encrypt the DEK to the content public key
    let encrypted_dek = nacl_box::encrypt_dek(&dek, &content_pub);

    // 6. Decrypt the DEK with the content secret key
    let recovered_dek = nacl_box::decrypt_dek(&encrypted_dek, &content_secret)
        .expect("DEK decryption should succeed");

    // 7. DEK roundtrip check
    assert_eq!(dek, recovered_dek, "recovered DEK should match original");

    // 8. Encrypt a session message with AES-GCM using the DEK
    let message = json!({
        "role": "user",
        "content": {"type": "text", "text": "Hello from Orion Butler"}
    });
    let encrypted_msg = aes_gcm::encrypt_message(&message, &dek);

    // 9. Decrypt the message
    let decrypted_msg = aes_gcm::decrypt_message(&encrypted_msg, &recovered_dek)
        .expect("message decryption should succeed");

    // 10. Verify the roundtrip
    assert_eq!(message, decrypted_msg, "decrypted message should match original");
}

// ===========================================================================
// Test 2: Full encryption pipeline for machine metadata
// ===========================================================================
#[test]
fn test_full_encryption_pipeline_machine_metadata() {
    let master_secret = [0x55u8; 32];
    let content_data_key = hkdf::derive_key(&master_secret, "Happy EnCoder", &["content"]);
    let (_content_pub, _content_secret) = nacl_box::seed_keypair(&content_data_key);

    // Session DEK
    let dek = [0xBBu8; 32];

    // Machine metadata
    let metadata = json!({
        "host": "macbook",
        "platform": "darwin",
        "orionDesktopVersion": "0.1.0"
    });

    let encrypted = aes_gcm::encrypt_message(&metadata, &dek);
    let decrypted = aes_gcm::decrypt_message(&encrypted, &dek)
        .expect("metadata decryption should succeed");

    assert_eq!(metadata, decrypted, "metadata roundtrip failed");
}

// ===========================================================================
// Test 3: Desktop always uses DataKey variant (not legacy NaCl secretbox)
// ===========================================================================
#[test]
fn test_legacy_secretbox_not_needed_for_desktop() {
    // This is a design-level test documenting that new sessions always get a DEK.
    // The desktop butler never uses the legacy NaCl secretbox path.
    //
    // Verify the pattern: DEK is always created, wrapped in NaCl Box, then used
    // for AES-GCM content encryption.
    let master_secret = [0x77u8; 32];
    let content_data_key = hkdf::derive_key(&master_secret, "Happy EnCoder", &["content"]);
    let (content_pub, content_secret) = nacl_box::seed_keypair(&content_data_key);

    // Desktop ALWAYS creates a DEK for each session
    let session_dek = [0xDDu8; 32];

    // DEK is wrapped with NaCl Box (not used directly with NaCl secretbox)
    let wrapped_dek = nacl_box::encrypt_dek(&session_dek, &content_pub);

    // Verify version byte is present (DataKey variant marker)
    assert_eq!(
        wrapped_dek[0], 0x00,
        "wrapped DEK should have version byte 0x00 (DataKey variant)"
    );

    // Verify the DEK can be unwrapped
    let unwrapped = nacl_box::decrypt_dek(&wrapped_dek, &content_secret)
        .expect("DEK unwrap should succeed");
    assert_eq!(unwrapped, session_dek);
}

// ===========================================================================
// Test 4: Base64 roundtrip for wire format
// ===========================================================================
#[test]
fn test_base64_roundtrip_wire_format() {
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    let key = [0x99u8; 32];
    let data = json!({"session": "wire-format-test", "seq": 42});

    // Encrypt
    let encrypted = aes_gcm::encrypt_message(&data, &key);

    // Encode to base64 (standard, with padding) - this is the wire format
    let b64_encoded = STANDARD.encode(&encrypted);

    // Decode base64 back to bytes
    let decoded_bytes = STANDARD.decode(&b64_encoded)
        .expect("base64 decode should succeed");

    // Verify bytes are identical
    assert_eq!(
        encrypted, decoded_bytes,
        "base64 roundtrip should preserve bytes"
    );

    // Decrypt from decoded bytes
    let decrypted = aes_gcm::decrypt_message(&decoded_bytes, &key)
        .expect("decrypt from base64-decoded bytes should succeed");

    assert_eq!(data, decrypted, "full base64 wire format roundtrip failed");
}

// ===========================================================================
// Test 5: Two-layer encryption (DEK in Box, content in AES)
// ===========================================================================
#[test]
fn test_dek_wrapped_in_box_then_content_in_aes() {
    // --- Sender side ---
    let master_secret = [0x33u8; 32];
    let content_data_key = hkdf::derive_key(&master_secret, "Happy EnCoder", &["content"]);
    let (content_pub, content_secret) = nacl_box::seed_keypair(&content_data_key);

    // Generate session DEK
    let session_dek: [u8; 32] = {
        let mut d = [0u8; 32];
        for (i, byte) in d.iter_mut().enumerate() {
            *byte = (i as u8).wrapping_mul(13).wrapping_add(0x05);
        }
        d
    };

    // Layer 1: Wrap DEK in NaCl Box
    let wrapped_dek = nacl_box::encrypt_dek(&session_dek, &content_pub);

    // Layer 2: Encrypt message with AES-GCM using DEK
    let message = json!({
        "role": "assistant",
        "content": {"type": "text", "text": "Two-layer encryption test"}
    });
    let encrypted_message = aes_gcm::encrypt_message(&message, &session_dek);

    // --- Receiver side (simulate receiving encrypted_dek + encrypted_message) ---

    // Layer 1: Unwrap DEK from NaCl Box
    let recovered_dek = nacl_box::decrypt_dek(&wrapped_dek, &content_secret)
        .expect("receiver should be able to unwrap DEK");

    // Layer 2: Decrypt message with recovered DEK
    let recovered_message = aes_gcm::decrypt_message(&encrypted_message, &recovered_dek)
        .expect("receiver should be able to decrypt message");

    assert_eq!(
        message, recovered_message,
        "two-layer encryption roundtrip should preserve message"
    );
}

// ===========================================================================
// Test 6: Different sessions have different DEKs (session isolation)
// ===========================================================================
#[test]
fn test_different_sessions_have_different_deks() {
    // Simulate two sessions with different DEKs
    let dek_session_a: [u8; 32] = {
        let mut d = [0u8; 32];
        for (i, byte) in d.iter_mut().enumerate() {
            *byte = (i as u8).wrapping_add(0xA0);
        }
        d
    };
    let dek_session_b: [u8; 32] = {
        let mut d = [0u8; 32];
        for (i, byte) in d.iter_mut().enumerate() {
            *byte = (i as u8).wrapping_add(0xB0);
        }
        d
    };

    // DEKs should be different
    assert_ne!(dek_session_a, dek_session_b, "session DEKs should differ");

    // Encrypt the same message with each session's DEK
    let message = json!({"text": "shared content"});
    let encrypted_a = aes_gcm::encrypt_message(&message, &dek_session_a);
    let encrypted_b = aes_gcm::encrypt_message(&message, &dek_session_b);

    // Ciphertexts should differ (different keys, and also different random IVs)
    assert_ne!(
        encrypted_a, encrypted_b,
        "same message encrypted with different DEKs should produce different ciphertext"
    );

    // Session A's DEK cannot decrypt session B's message
    let cross_decrypt = aes_gcm::decrypt_message(&encrypted_b, &dek_session_a);
    assert!(
        cross_decrypt.is_err(),
        "session A's DEK should not decrypt session B's message"
    );

    // Each session can still decrypt its own message
    let decrypted_a = aes_gcm::decrypt_message(&encrypted_a, &dek_session_a)
        .expect("session A should decrypt its own message");
    let decrypted_b = aes_gcm::decrypt_message(&encrypted_b, &dek_session_b)
        .expect("session B should decrypt its own message");

    assert_eq!(decrypted_a, message, "session A roundtrip failed");
    assert_eq!(decrypted_b, message, "session B roundtrip failed");
}
