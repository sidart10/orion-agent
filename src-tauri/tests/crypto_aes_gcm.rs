use orion_butler_lib::sync::crypto::aes_gcm::*;
use serde_json::json;

fn test_key(byte: u8) -> [u8; 32] {
    [byte; 32]
}

#[test]
fn test_encrypt_decrypt_message_roundtrip_string() {
    let key = test_key(0xAA);
    let data = json!("Hello, World!");
    let encrypted = encrypt_message(&data, &key);
    let decrypted = decrypt_message(&encrypted, &key).unwrap();
    assert_eq!(decrypted, data);
}

#[test]
fn test_encrypt_decrypt_message_roundtrip_object() {
    let key = test_key(0xBB);
    let data = json!({"role": "user", "content": {"type": "text", "text": "hello"}, "localKey": "abc123"});
    let encrypted = encrypt_message(&data, &key);
    let decrypted = decrypt_message(&encrypted, &key).unwrap();
    assert_eq!(decrypted, data);
}

#[test]
fn test_encrypt_decrypt_message_roundtrip_nested() {
    let key = test_key(0xCC);
    let data = json!({"agentState": {"requests": {"req1": {"status": "done", "data": [1,2,3]}}}});
    let encrypted = encrypt_message(&data, &key);
    let decrypted = decrypt_message(&encrypted, &key).unwrap();
    assert_eq!(decrypted, data);
}

#[test]
fn test_encrypt_message_wire_format() {
    let key = test_key(0xDD);
    let data = json!("test");
    let encrypted = encrypt_message(&data, &key);
    assert_eq!(encrypted[0], 0x00);
    let json_bytes = serde_json::to_vec(&data).unwrap();
    assert_eq!(encrypted.len(), json_bytes.len() + 29);
}

#[test]
fn test_encrypt_message_nondeterministic() {
    let key = test_key(0xEE);
    let data = json!("same");
    let e1 = encrypt_message(&data, &key);
    let e2 = encrypt_message(&data, &key);
    assert_ne!(e1, e2);
}

#[test]
fn test_decrypt_message_wrong_key_fails() {
    let encrypted = encrypt_message(&json!("secret"), &test_key(0x01));
    assert!(decrypt_message(&encrypted, &test_key(0x02)).is_err());
}

#[test]
fn test_decrypt_message_tampered_ciphertext() {
    let key = test_key(0xFF);
    let mut encrypted = encrypt_message(&json!("tamper"), &key);
    if encrypted.len() > 14 { encrypted[14] ^= 0xFF; }
    assert!(decrypt_message(&encrypted, &key).is_err());
}

#[test]
fn test_decrypt_message_tampered_tag() {
    let key = test_key(0xAB);
    let mut encrypted = encrypt_message(&json!("tag"), &key);
    let len = encrypted.len();
    encrypted[len - 1] ^= 0xFF;
    assert!(decrypt_message(&encrypted, &key).is_err());
}

#[test]
fn test_decrypt_message_tampered_iv() {
    let key = test_key(0xCD);
    let mut encrypted = encrypt_message(&json!("iv"), &key);
    encrypted[5] ^= 0xFF;
    assert!(decrypt_message(&encrypted, &key).is_err());
}

#[test]
fn test_decrypt_message_wrong_version_byte() {
    let key = test_key(0xDE);
    let mut encrypted = encrypt_message(&json!("ver"), &key);
    encrypted[0] = 0x01;
    assert!(decrypt_message(&encrypted, &key).is_err());
}

#[test]
fn test_decrypt_message_too_short() {
    let key = test_key(0xF0);
    for input in &[vec![], vec![0x00], vec![0x00; 13], vec![0x00; 28]] {
        assert!(decrypt_message(input, &key).is_err());
    }
}

#[test]
fn test_encrypt_bytes_roundtrip() {
    let key = test_key(0x77);
    let data = b"binary \x00\xff\xfe";
    let encrypted = encrypt_bytes(data, &key);
    let decrypted = decrypt_bytes(&encrypted, &key).unwrap();
    assert_eq!(&decrypted[..], &data[..]);
}

#[test]
fn test_encrypt_message_empty_object() {
    let key = test_key(0x88);
    let data = json!({});
    let encrypted = encrypt_message(&data, &key);
    assert_eq!(encrypted.len(), 31); // "{}" = 2 bytes + 29
    let decrypted = decrypt_message(&encrypted, &key).unwrap();
    assert_eq!(decrypted, data);
}

#[test]
fn test_encrypt_message_null() {
    let key = test_key(0x99);
    let data = serde_json::Value::Null;
    let encrypted = encrypt_message(&data, &key);
    let decrypted = decrypt_message(&encrypted, &key).unwrap();
    assert_eq!(decrypted, data);
}

#[test]
fn test_encrypt_message_large_payload() {
    let key = test_key(0x66);
    let data = json!({"payload": "A".repeat(100_000)});
    let encrypted = encrypt_message(&data, &key);
    assert!(encrypted.len() > 100_000);
    let decrypted = decrypt_message(&encrypted, &key).unwrap();
    assert_eq!(decrypted, data);
}

#[test]
fn test_encrypt_message_unicode() {
    let key = test_key(0x55);
    let data = json!({"text": "Hello"});
    let encrypted = encrypt_message(&data, &key);
    let decrypted = decrypt_message(&encrypted, &key).unwrap();
    assert_eq!(decrypted, data);
}
