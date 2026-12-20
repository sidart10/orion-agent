use crypto_box::PublicKey;
use orion_butler_lib::sync::crypto::nacl_box::*;

fn test_keypair(byte: u8) -> (PublicKey, crypto_box::SecretKey) {
    let seed = [byte; 32];
    seed_keypair(&seed)
}

#[test]
fn test_seed_keypair_deterministic() {
    let seed = [0x42u8; 32];
    let (pub1, sec1) = seed_keypair(&seed);
    let (pub2, sec2) = seed_keypair(&seed);
    assert_eq!(pub1.as_bytes(), pub2.as_bytes());
    assert_eq!(sec1.to_bytes(), sec2.to_bytes());
}

#[test]
fn test_seed_keypair_different_seeds() {
    let (pub1, _) = seed_keypair(&[0x01u8; 32]);
    let (pub2, _) = seed_keypair(&[0x02u8; 32]);
    assert_ne!(pub1.as_bytes(), pub2.as_bytes());
}

#[test]
fn test_encrypt_decrypt_box_roundtrip() {
    let (pub_key, sec_key) = test_keypair(0xAA);
    let plaintext = b"Hello, Orion!";
    let encrypted = encrypt_box(plaintext, &pub_key);
    let decrypted = decrypt_box(&encrypted, &sec_key).expect("decrypt should succeed");
    assert_eq!(decrypted, plaintext);
}

#[test]
fn test_encrypt_box_wire_format_lengths() {
    let (pub_key, _) = test_keypair(0xBB);
    let plaintext = b"test data here";
    let encrypted = encrypt_box(plaintext, &pub_key);
    assert_eq!(encrypted.len(), plaintext.len() + 72);
    let _: [u8; 32] = encrypted[..32].try_into().unwrap();
}

#[test]
fn test_encrypt_box_nondeterministic() {
    let (pub_key, _) = test_keypair(0xCC);
    let encrypted1 = encrypt_box(b"same", &pub_key);
    let encrypted2 = encrypt_box(b"same", &pub_key);
    assert_ne!(encrypted1, encrypted2);
}

#[test]
fn test_decrypt_box_wrong_key() {
    let (pub_a, _) = test_keypair(0x01);
    let (_, sec_b) = test_keypair(0x02);
    let encrypted = encrypt_box(b"secret", &pub_a);
    assert!(decrypt_box(&encrypted, &sec_b).is_err());
}

#[test]
fn test_decrypt_box_tampered_ciphertext() {
    let (pub_key, sec_key) = test_keypair(0xDD);
    let mut encrypted = encrypt_box(b"tamper test", &pub_key);
    if encrypted.len() > 57 { encrypted[57] ^= 0xFF; }
    assert!(decrypt_box(&encrypted, &sec_key).is_err());
}

#[test]
fn test_decrypt_box_tampered_nonce() {
    let (pub_key, sec_key) = test_keypair(0xEE);
    let mut encrypted = encrypt_box(b"nonce tamper", &pub_key);
    encrypted[40] ^= 0xFF;
    assert!(decrypt_box(&encrypted, &sec_key).is_err());
}

#[test]
fn test_decrypt_box_truncated_input() {
    let (_, sec_key) = test_keypair(0xFF);
    for input in &[vec![], vec![0u8; 31], vec![0u8; 55], vec![0u8; 56]] {
        assert!(decrypt_box(input, &sec_key).is_err());
    }
}

#[test]
fn test_encrypt_dek_adds_version_byte() {
    let (pub_key, _) = test_keypair(0x11);
    let dek = [0x42u8; 32];
    let encrypted = encrypt_dek(&dek, &pub_key);
    assert_eq!(encrypted[0], 0x00);
    assert_eq!(encrypted.len(), 105); // 1 + 32 + 24 + 32 + 16
}

#[test]
fn test_decrypt_dek_roundtrip() {
    let (pub_key, sec_key) = test_keypair(0x22);
    let dek = [0x77u8; 32];
    let encrypted = encrypt_dek(&dek, &pub_key);
    let recovered = decrypt_dek(&encrypted, &sec_key).expect("should succeed");
    assert_eq!(recovered, dek);
}

#[test]
fn test_decrypt_dek_wrong_version() {
    let (pub_key, sec_key) = test_keypair(0x33);
    let mut encrypted = encrypt_dek(&[0x55u8; 32], &pub_key);
    encrypted[0] = 0x01;
    assert!(decrypt_dek(&encrypted, &sec_key).is_err());
}

#[test]
fn test_encrypt_box_empty_plaintext() {
    let (pub_key, sec_key) = test_keypair(0x44);
    let encrypted = encrypt_box(b"", &pub_key);
    assert_eq!(encrypted.len(), 72);
    let decrypted = decrypt_box(&encrypted, &sec_key).unwrap();
    assert!(decrypted.is_empty());
}

#[test]
fn test_encrypt_box_large_data() {
    let (pub_key, sec_key) = test_keypair(0x55);
    let plaintext: Vec<u8> = (0..10240).map(|i| (i % 256) as u8).collect();
    let encrypted = encrypt_box(&plaintext, &pub_key);
    assert_eq!(encrypted.len(), 10240 + 72);
    let decrypted = decrypt_box(&encrypted, &sec_key).unwrap();
    assert_eq!(decrypted, plaintext);
}
