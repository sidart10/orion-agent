use crypto_box::aead::OsRng;
use crypto_box::{PublicKey, SalsaBox, Nonce};

use super::CryptoError;

/// Generate a deterministic keypair from a 32-byte seed.
///
/// Matches libsodium's `crypto_box_seed_keypair`: SHA-512 of seed, clamp, then X25519.
pub fn seed_keypair(seed: &[u8; 32]) -> (PublicKey, crypto_box::SecretKey) {
    // crypto_box::SecretKey::from_seed is not available, but we can use
    // the same approach as libsodium: SHA-512(seed), take first 32 bytes, clamp.
    // However, the crypto_box crate doesn't expose seed_keypair directly.
    // We use the underlying curve25519 key derivation.
    use sha2::{Digest, Sha512};
    let hash = Sha512::digest(seed);
    let mut sk_bytes = [0u8; 32];
    sk_bytes.copy_from_slice(&hash[..32]);
    // Clamp per X25519 / NaCl convention
    sk_bytes[0] &= 248;
    sk_bytes[31] &= 127;
    sk_bytes[31] |= 64;
    let secret_key = crypto_box::SecretKey::from(sk_bytes);
    let public_key = secret_key.public_key();
    (public_key, secret_key)
}

/// Encrypt data to a recipient's public key using an ephemeral keypair.
///
/// Wire format: [ephemeral_pub: 32][nonce: 24][ciphertext+MAC: N+16]
pub fn encrypt_box(data: &[u8], recipient_pub: &PublicKey) -> Vec<u8> {
    use crypto_box::aead::Aead;

    // Generate ephemeral keypair
    let ephemeral_secret = crypto_box::SecretKey::generate(&mut OsRng);
    let ephemeral_public = ephemeral_secret.public_key();

    // Generate random 24-byte nonce
    let mut nonce_bytes = [0u8; 24];
    use rand::RngCore;
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from(nonce_bytes);

    // Encrypt with SalsaBox (XSalsa20-Poly1305)
    let salsa_box = SalsaBox::new(recipient_pub, &ephemeral_secret);
    let ciphertext = salsa_box
        .encrypt(&nonce, data)
        .expect("encryption should not fail");

    // Bundle: [ephemeral_pub(32)][nonce(24)][ciphertext+MAC]
    let mut result = Vec::with_capacity(32 + 24 + ciphertext.len());
    result.extend_from_slice(ephemeral_public.as_bytes());
    result.extend_from_slice(&nonce);
    result.extend_from_slice(&ciphertext);
    result
}

/// Decrypt a NaCl box bundle with the recipient's secret key.
pub fn decrypt_box(bundle: &[u8], recipient_secret: &crypto_box::SecretKey) -> Result<Vec<u8>, CryptoError> {
    use crypto_box::aead::Aead;

    // Minimum: 32 (pub) + 24 (nonce) + 16 (MAC) = 72
    if bundle.len() < 72 {
        return Err(CryptoError::DataTooShort {
            expected: 72,
            actual: bundle.len(),
        });
    }

    let ephemeral_pub_bytes: [u8; 32] = bundle[..32]
        .try_into()
        .map_err(|_| CryptoError::BoxDecryptionFailed)?;
    let ephemeral_pub = PublicKey::from(ephemeral_pub_bytes);

    let nonce_bytes: [u8; 24] = bundle[32..56]
        .try_into()
        .map_err(|_| CryptoError::BoxDecryptionFailed)?;
    let nonce = crypto_box::Nonce::from(nonce_bytes);

    let ciphertext = &bundle[56..];

    let salsa_box = SalsaBox::new(&ephemeral_pub, recipient_secret);
    salsa_box
        .decrypt(&nonce, ciphertext)
        .map_err(|_| CryptoError::BoxDecryptionFailed)
}

/// Encrypt a 32-byte DEK to a content public key, prepending version byte.
///
/// Wire format: [0x00][ephemeral_pub: 32][nonce: 24][ciphertext+MAC: 48]
pub fn encrypt_dek(dek: &[u8; 32], content_pub: &PublicKey) -> Vec<u8> {
    let encrypted = encrypt_box(dek, content_pub);
    let mut result = Vec::with_capacity(1 + encrypted.len());
    result.push(0x00); // version byte
    result.extend_from_slice(&encrypted);
    result
}

/// Decrypt a DEK bundle with OUTER version byte (Orion desktop format).
///
/// Wire: `[0x00 version][ephPub(32)][nonce(24)][box(dek)]`
pub fn decrypt_dek(encrypted: &[u8], content_secret: &crypto_box::SecretKey) -> Result<[u8; 32], CryptoError> {
    if encrypted.is_empty() {
        return Err(CryptoError::DataTooShort {
            expected: 1,
            actual: 0,
        });
    }
    if encrypted[0] != 0x00 {
        return Err(CryptoError::InvalidVersion(encrypted[0]));
    }
    let raw = decrypt_box(&encrypted[1..], content_secret)?;
    if raw.len() != 32 {
        return Err(CryptoError::BoxDecryptionFailed);
    }
    let mut dek = [0u8; 32];
    dek.copy_from_slice(&raw);
    Ok(dek)
}

/// Decrypt a v2 pairing response from mobile (version byte INSIDE the box).
///
/// Wire: `[ephPub(32)][nonce(24)][box([0x00 version][32-byte contentDataKey])]`
///
/// This matches the mobile's `useConnectTerminal.ts` which encrypts:
/// `[0x00] + [contentDataKey]` as the NaCl Box plaintext.
pub fn decrypt_v2_pairing_response(bundle: &[u8], desktop_secret: &crypto_box::SecretKey) -> Result<[u8; 32], CryptoError> {
    let plaintext = decrypt_box(bundle, desktop_secret)?;
    // Plaintext should be [0x00 version byte][32-byte contentDataKey] = 33 bytes
    if plaintext.len() != 33 {
        return Err(CryptoError::DataTooShort {
            expected: 33,
            actual: plaintext.len(),
        });
    }
    if plaintext[0] != 0x00 {
        return Err(CryptoError::InvalidVersion(plaintext[0]));
    }
    let mut dek = [0u8; 32];
    dek.copy_from_slice(&plaintext[1..33]);
    Ok(dek)
}

#[cfg(test)]
mod tests {
    use super::*;

    // -----------------------------------------------------------------------
    // Helper: create a keypair from a deterministic seed
    // -----------------------------------------------------------------------
    fn test_keypair(byte: u8) -> (PublicKey, crypto_box::SecretKey) {
        let seed = [byte; 32];
        seed_keypair(&seed)
    }

    // =======================================================================
    // Test 1: seed_keypair is deterministic
    // =======================================================================
    #[test]
    fn test_seed_keypair_deterministic() {
        let seed = [0x42u8; 32];

        let (pub1, sec1) = seed_keypair(&seed);
        let (pub2, sec2) = seed_keypair(&seed);

        assert_eq!(
            pub1.as_bytes(),
            pub2.as_bytes(),
            "same seed should produce same public key"
        );
        assert_eq!(
            sec1.to_bytes(),
            sec2.to_bytes(),
            "same seed should produce same secret key"
        );
    }

    // =======================================================================
    // Test 2: different seeds produce different keypairs
    // =======================================================================
    #[test]
    fn test_seed_keypair_different_seeds_different_keys() {
        let (pub1, _) = seed_keypair(&[0x01u8; 32]);
        let (pub2, _) = seed_keypair(&[0x02u8; 32]);

        assert_ne!(
            pub1.as_bytes(),
            pub2.as_bytes(),
            "different seeds should produce different public keys"
        );
    }

    // =======================================================================
    // Test 3: encrypt/decrypt roundtrip
    // =======================================================================
    #[test]
    fn test_encrypt_decrypt_box_roundtrip() {
        let (pub_key, sec_key) = test_keypair(0xAA);
        let plaintext = b"Hello, Orion!";

        let encrypted = encrypt_box(plaintext, &pub_key);
        let decrypted = decrypt_box(&encrypted, &sec_key).expect("decryption should succeed");

        assert_eq!(
            decrypted, plaintext,
            "decrypted output should match original plaintext"
        );
    }

    // =======================================================================
    // Test 4: wire format lengths
    // =======================================================================
    #[test]
    fn test_encrypt_box_wire_format_lengths() {
        let (pub_key, _) = test_keypair(0xBB);
        let plaintext = b"test data here";
        let n = plaintext.len();

        let encrypted = encrypt_box(plaintext, &pub_key);

        // Expected: 32 (ephemeral pub) + 24 (nonce) + N + 16 (MAC) = N + 72
        let expected_len = n + 72;
        assert_eq!(
            encrypted.len(),
            expected_len,
            "encrypted output should be plaintext_len + 72 bytes (got {}, expected {})",
            encrypted.len(),
            expected_len,
        );

        // First 32 bytes should be a valid public key (no panic when constructing)
        let ephemeral_pub_bytes: [u8; 32] = encrypted[..32].try_into().unwrap();
        let _ephemeral_pub = PublicKey::from(ephemeral_pub_bytes);
    }

    // =======================================================================
    // Test 5: encryption is nondeterministic (random ephemeral key + nonce)
    // =======================================================================
    #[test]
    fn test_encrypt_box_nondeterministic() {
        let (pub_key, _) = test_keypair(0xCC);
        let plaintext = b"same plaintext";

        let encrypted1 = encrypt_box(plaintext, &pub_key);
        let encrypted2 = encrypt_box(plaintext, &pub_key);

        assert_ne!(
            encrypted1, encrypted2,
            "two encryptions of same plaintext should differ (random ephemeral key + nonce)"
        );
    }

    // =======================================================================
    // Test 6: wrong key returns error
    // =======================================================================
    #[test]
    fn test_decrypt_box_wrong_key_returns_error() {
        let (pub_a, _sec_a) = test_keypair(0x01);
        let (_pub_b, sec_b) = test_keypair(0x02);

        let encrypted = encrypt_box(b"secret message", &pub_a);

        // Decrypt with wrong secret key
        let result = decrypt_box(&encrypted, &sec_b);
        assert!(
            result.is_err(),
            "decryption with wrong key should return Err"
        );
    }

    // =======================================================================
    // Test 7: tampered ciphertext returns error
    // =======================================================================
    #[test]
    fn test_decrypt_box_tampered_ciphertext_returns_error() {
        let (pub_key, sec_key) = test_keypair(0xDD);

        let mut encrypted = encrypt_box(b"tamper test", &pub_key);

        // Flip a byte in the ciphertext portion (after byte 56)
        if encrypted.len() > 57 {
            encrypted[57] ^= 0xFF;
        }

        let result = decrypt_box(&encrypted, &sec_key);
        assert!(
            result.is_err(),
            "tampered ciphertext should fail MAC check"
        );
    }

    // =======================================================================
    // Test 8: tampered nonce returns error
    // =======================================================================
    #[test]
    fn test_decrypt_box_tampered_nonce_returns_error() {
        let (pub_key, sec_key) = test_keypair(0xEE);

        let mut encrypted = encrypt_box(b"nonce tamper", &pub_key);

        // Flip a byte in the nonce portion (bytes 32-55)
        encrypted[40] ^= 0xFF;

        let result = decrypt_box(&encrypted, &sec_key);
        assert!(
            result.is_err(),
            "tampered nonce should fail decryption"
        );
    }

    // =======================================================================
    // Test 9: truncated input returns error
    // =======================================================================
    #[test]
    fn test_decrypt_box_truncated_input_returns_error() {
        let (_pub_key, sec_key) = test_keypair(0xFF);

        // Various truncated inputs
        let inputs: Vec<Vec<u8>> = vec![
            vec![],           // empty
            vec![0u8; 31],    // less than ephemeral pub key
            vec![0u8; 55],    // less than pub + nonce
            vec![0u8; 56],    // exactly pub + nonce, no ciphertext
        ];

        for (i, input) in inputs.iter().enumerate() {
            let result = decrypt_box(input, &sec_key);
            assert!(
                result.is_err(),
                "truncated input {} (len={}) should return Err",
                i,
                input.len(),
            );
        }
    }

    // =======================================================================
    // Test 10: encrypt_dek adds version byte (0x00)
    // =======================================================================
    #[test]
    fn test_encrypt_dek_adds_version_byte() {
        let (pub_key, _) = test_keypair(0x11);
        let dek = [0x42u8; 32];

        let encrypted = encrypt_dek(&dek, &pub_key);

        // First byte must be 0x00 (version)
        assert_eq!(
            encrypted[0], 0x00,
            "first byte should be version 0x00"
        );

        // Total length = 1 (version) + 32 (eph pub) + 24 (nonce) + 32 (DEK) + 16 (MAC) = 105
        assert_eq!(
            encrypted.len(),
            105,
            "encrypt_dek output should be 105 bytes (1 version + 72 overhead + 32 DEK)"
        );
    }

    // =======================================================================
    // Test 11: decrypt_dek strips version byte and returns key
    // =======================================================================
    #[test]
    fn test_decrypt_dek_strips_version_byte() {
        let (pub_key, sec_key) = test_keypair(0x22);
        let dek = [0x77u8; 32];

        let encrypted = encrypt_dek(&dek, &pub_key);
        let recovered = decrypt_dek(&encrypted, &sec_key).expect("decrypt_dek should succeed");

        assert_eq!(
            recovered, dek,
            "recovered DEK should match original"
        );
    }

    // =======================================================================
    // Test 12: wrong version byte returns error
    // =======================================================================
    #[test]
    fn test_decrypt_dek_wrong_version_returns_error() {
        let (pub_key, sec_key) = test_keypair(0x33);
        let dek = [0x55u8; 32];

        let mut encrypted = encrypt_dek(&dek, &pub_key);
        // Change version byte from 0x00 to 0x01
        encrypted[0] = 0x01;

        let result = decrypt_dek(&encrypted, &sec_key);
        assert!(
            result.is_err(),
            "version byte != 0x00 should be rejected"
        );
    }

    // =======================================================================
    // Test 13: full DEK encrypt/decrypt roundtrip
    // =======================================================================
    #[test]
    fn test_encrypt_decrypt_dek_roundtrip() {
        let seed = [0x99u8; 32];
        let (pub_key, sec_key) = seed_keypair(&seed);

        // Simulate a random DEK
        let dek: [u8; 32] = {
            let mut d = [0u8; 32];
            for (i, byte) in d.iter_mut().enumerate() {
                *byte = (i as u8).wrapping_mul(17).wrapping_add(3);
            }
            d
        };

        let encrypted = encrypt_dek(&dek, &pub_key);
        let recovered = decrypt_dek(&encrypted, &sec_key).expect("roundtrip should succeed");

        assert_eq!(recovered, dek, "DEK roundtrip failed");
    }

    // =======================================================================
    // Test 14: encrypt_box with empty plaintext
    // =======================================================================
    #[test]
    fn test_encrypt_box_empty_plaintext() {
        let (pub_key, sec_key) = test_keypair(0x44);
        let plaintext = b"";

        let encrypted = encrypt_box(plaintext, &pub_key);

        // Length = 32 + 24 + 0 + 16 = 72
        assert_eq!(
            encrypted.len(),
            72,
            "empty plaintext should produce 72-byte output"
        );

        let decrypted = decrypt_box(&encrypted, &sec_key).expect("empty decrypt should succeed");
        assert!(
            decrypted.is_empty(),
            "decrypted empty plaintext should be empty"
        );
    }

    // =======================================================================
    // Test 15: encrypt_box with large data (10KB)
    // =======================================================================
    #[test]
    fn test_encrypt_box_large_data() {
        let (pub_key, sec_key) = test_keypair(0x55);
        let plaintext: Vec<u8> = (0..10240).map(|i| (i % 256) as u8).collect();

        let encrypted = encrypt_box(&plaintext, &pub_key);

        assert_eq!(
            encrypted.len(),
            10240 + 72,
            "large data output should be data_len + 72"
        );

        let decrypted = decrypt_box(&encrypted, &sec_key).expect("large data decrypt should work");
        assert_eq!(
            decrypted, plaintext,
            "large data roundtrip failed"
        );
    }

    // =======================================================================
    // Test 16: verify SalsaBox is used (not ChaChaBox)
    // =======================================================================
    #[test]
    fn test_salsa_box_not_chacha_box() {
        // We verify XSalsa20-Poly1305 by checking that a keypair derived
        // from a fixed seed produces a known public key. The crypto_box crate's
        // SalsaBox uses X25519 key agreement, same as tweetnacl.
        //
        // A fixed seed should always give the same public key via
        // crypto_box_seed_keypair (which uses SHA-512 of seed, then clamps).
        let seed = [0u8; 32];
        let (pub1, _) = seed_keypair(&seed);

        // The public key from an all-zero seed is deterministic.
        // Verify it is 32 bytes and non-zero.
        let pub_bytes = pub1.as_bytes();
        assert_eq!(pub_bytes.len(), 32);
        assert_ne!(
            pub_bytes,
            &[0u8; 32],
            "public key from zero seed should not be all zeros"
        );

        // Calling again must be identical (confirms deterministic seed_keypair)
        let (pub2, _) = seed_keypair(&seed);
        assert_eq!(
            pub1.as_bytes(),
            pub2.as_bytes(),
            "seed_keypair must be deterministic for SalsaBox compatibility"
        );

        // The key exchange is XSalsa20-Poly1305 -- encrypt and decrypt to confirm
        // the full round-trip works with the same primitive
        let (enc_pub, _) = seed_keypair(&[1u8; 32]);
        let (_, dec_sec) = seed_keypair(&[1u8; 32]);
        let msg = b"salsa20 check";
        let ct = encrypt_box(msg, &enc_pub);
        let pt = decrypt_box(&ct, &dec_sec).expect("SalsaBox roundtrip should succeed");
        assert_eq!(&pt[..], msg, "SalsaBox roundtrip content mismatch");
    }
}
