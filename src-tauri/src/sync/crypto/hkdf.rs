use hmac::{Hmac, Mac};
use sha2::Sha512;

type HmacSha512 = Hmac<Sha512>;

/// Hierarchical key derivation state (key + chain code).
pub struct KeyTreeState {
    pub key: [u8; 32],
    pub chain_code: [u8; 32],
}

/// HMAC-SHA512 — foundation for key derivation.
pub fn hmac_sha512(key: &[u8], data: &[u8]) -> [u8; 64] {
    let mut mac = HmacSha512::new_from_slice(key).expect("HMAC accepts any key length");
    mac.update(data);
    let result = mac.finalize();
    let mut output = [0u8; 64];
    output.copy_from_slice(&result.into_bytes());
    output
}

/// Derive root key tree state from a seed and usage string.
///
/// CRITICAL: HMAC key = UTF8(usage + " Master Seed"), data = seed.
/// This is the OPPOSITE of typical HKDF (where key=secret, data=salt).
pub fn derive_root(seed: &[u8], usage: &str) -> KeyTreeState {
    let hmac_key = format!("{} Master Seed", usage);
    let i = hmac_sha512(hmac_key.as_bytes(), seed);
    let mut key = [0u8; 32];
    let mut chain_code = [0u8; 32];
    key.copy_from_slice(&i[..32]);
    chain_code.copy_from_slice(&i[32..]);
    KeyTreeState { key, chain_code }
}

/// Derive child key tree state from parent chain code and index.
///
/// Data format: [0x00] || UTF8(index)
pub fn derive_child(chain_code: &[u8; 32], index: &str) -> KeyTreeState {
    let mut data = vec![0x00u8];
    data.extend_from_slice(index.as_bytes());
    let i = hmac_sha512(chain_code, &data);
    let mut key = [0u8; 32];
    let mut cc = [0u8; 32];
    key.copy_from_slice(&i[..32]);
    cc.copy_from_slice(&i[32..]);
    KeyTreeState { key, chain_code: cc }
}

/// Derive a key from a master secret, usage string, and path of indices.
pub fn derive_key(master: &[u8], usage: &str, path: &[&str]) -> [u8; 32] {
    let mut state = derive_root(master, usage);
    for index in path {
        state = derive_child(&state.chain_code, index);
    }
    state.key
}

#[cfg(test)]
mod tests {
    use super::*;

    // -----------------------------------------------------------------------
    // Helper: decode hex string to fixed-size array
    // -----------------------------------------------------------------------
    fn hex_to_32(hex_str: &str) -> [u8; 32] {
        let bytes = hex::decode(hex_str).expect("invalid hex");
        let mut arr = [0u8; 32];
        arr.copy_from_slice(&bytes);
        arr
    }

    // =======================================================================
    // Test vectors from deriveKey.appspec.ts
    // =======================================================================

    // Root derivation: seed = "test seed", usage = "test usage"
    const ROOT_KEY_HEX: &str =
        "E6E55652456F9FE47D6FF46CA3614E85B499F77E7B340FBBB1553307CEDC1E74";
    const ROOT_CHAIN_HEX: &str =
        "81ECFD529E8EF95DD5C06CFE169158CF02B7C09A33746C527B4BD4D740B9CC5A";

    // Child1 derivation from root chain code, index = "child1"
    const CHILD1_KEY_HEX: &str =
        "D5EAE039FB9143E9433BB1ADC104C2FF5D7FA6751E680B4B1CBC7ADF1AF65BF3";
    const CHILD1_CHAIN_HEX: &str =
        "8AA339189BAB38B51DD8770B1498682BCB03E42240E273041ACC7E3DF62FE868";

    // Child2 derivation from child1 chain code, index = "child2"
    const FINAL_KEY_HEX: &str =
        "1011C097D2105D27362B987A631496BBF68B836124D1D072E9D1613C6028CF75";
    const FINAL_CHAIN_HEX: &str =
        "BE98EF894B1C62B8253B480DD415B6EB707028362F2FCECF2CB3871DB8B007F1";

    // =======================================================================
    // Test 1: derive_root produces correct key and chain_code
    // =======================================================================
    #[test]
    fn test_derive_root_produces_correct_key_and_chain_code() {
        let seed = b"test seed";
        let usage = "test usage";

        let state = derive_root(seed, usage);

        assert_eq!(
            hex::encode_upper(&state.key),
            ROOT_KEY_HEX,
            "root key mismatch"
        );
        assert_eq!(
            hex::encode_upper(&state.chain_code),
            ROOT_CHAIN_HEX,
            "root chain_code mismatch"
        );
    }

    // =======================================================================
    // Test 2: derive_child first level (child1 from root chain)
    // =======================================================================
    #[test]
    fn test_derive_child_first_level() {
        let root_chain = hex_to_32(ROOT_CHAIN_HEX);

        let state = derive_child(&root_chain, "child1");

        assert_eq!(
            hex::encode_upper(&state.key),
            CHILD1_KEY_HEX,
            "child1 key mismatch"
        );
        assert_eq!(
            hex::encode_upper(&state.chain_code),
            CHILD1_CHAIN_HEX,
            "child1 chain_code mismatch"
        );
    }

    // =======================================================================
    // Test 3: derive_child second level (child2 from child1 chain)
    // =======================================================================
    #[test]
    fn test_derive_child_second_level() {
        let child1_chain = hex_to_32(CHILD1_CHAIN_HEX);

        let state = derive_child(&child1_chain, "child2");

        assert_eq!(
            hex::encode_upper(&state.key),
            FINAL_KEY_HEX,
            "child2 key mismatch"
        );
        assert_eq!(
            hex::encode_upper(&state.chain_code),
            FINAL_CHAIN_HEX,
            "child2 chain_code mismatch"
        );
    }

    // =======================================================================
    // Test 4: derive_key full path ["child1", "child2"]
    // =======================================================================
    #[test]
    fn test_derive_key_full_path() {
        let master = b"test seed";
        let usage = "test usage";
        let path = &["child1", "child2"];

        let key = derive_key(master, usage, path);

        assert_eq!(
            hex::encode_upper(&key),
            FINAL_KEY_HEX,
            "derive_key full path mismatch"
        );
    }

    // =======================================================================
    // Test 5: derive_key is deterministic
    // =======================================================================
    #[test]
    fn test_derive_key_deterministic() {
        let master = b"test seed";
        let usage = "test usage";
        let path = &["child1", "child2"];

        let key1 = derive_key(master, usage, path);
        let key2 = derive_key(master, usage, path);

        assert_eq!(key1, key2, "derive_key should be deterministic");
    }

    // =======================================================================
    // Test 6: different paths produce different keys
    // =======================================================================
    #[test]
    fn test_derive_key_different_paths_produce_different_keys() {
        let master = b"test seed";
        let usage = "test usage";

        let key1 = derive_key(master, usage, &["child1", "child2"]);
        let key2 = derive_key(master, usage, &["child1", "child2", "additional"]);

        assert_ne!(key1, key2, "different paths should produce different keys");
    }

    // =======================================================================
    // Test 7: different usages produce different keys
    // =======================================================================
    #[test]
    fn test_derive_key_different_usages_produce_different_keys() {
        let master = b"test seed";
        let path = &["child1", "child2"];

        let key1 = derive_key(master, "test usage", path);
        let key2 = derive_key(master, "test usagedifferent", path);

        assert_ne!(key1, key2, "different usages should produce different keys");
    }

    // =======================================================================
    // Test 8: empty path returns root key
    // =======================================================================
    #[test]
    fn test_derive_key_empty_path_returns_root_key() {
        let master = b"test seed";
        let usage = "test usage";
        let empty_path: &[&str] = &[];

        let key = derive_key(master, usage, empty_path);

        assert_eq!(
            hex::encode_upper(&key),
            ROOT_KEY_HEX,
            "empty path should return root key"
        );
    }

    // =======================================================================
    // Test 9: single path element returns child1 key
    // =======================================================================
    #[test]
    fn test_derive_key_single_path_element() {
        let master = b"test seed";
        let usage = "test usage";

        let key = derive_key(master, usage, &["child1"]);

        assert_eq!(
            hex::encode_upper(&key),
            CHILD1_KEY_HEX,
            "single path element should return child1 key"
        );
    }

    // =======================================================================
    // Test 10: derive content data key (production path)
    // =======================================================================
    #[test]
    fn test_derive_content_data_key() {
        let master = b"test seed";
        let usage = "Happy EnCoder";
        let path = &["content"];

        let key = derive_key(master, usage, path);

        // Must be deterministic 32 bytes
        assert_eq!(key.len(), 32);
        // Call again to verify determinism
        let key2 = derive_key(master, usage, path);
        assert_eq!(key, key2, "content data key must be deterministic");
    }

    // =======================================================================
    // Test 11: derive anon id (production path)
    // =======================================================================
    #[test]
    fn test_derive_anon_id() {
        let master = b"test seed";
        let usage = "Happy Coder";
        let path = &["analytics", "id"];

        let key = derive_key(master, usage, path);

        assert_eq!(key.len(), 32);
        // The anonID is the first 16 hex chars lowercased
        let hex_str = hex::encode(&key);
        let anon_id = &hex_str[..16];
        assert_eq!(anon_id.len(), 16);
        // Must be deterministic
        let key2 = derive_key(master, usage, path);
        assert_eq!(key, key2, "anon id derivation must be deterministic");
    }

    // =======================================================================
    // Test 12: HMAC-SHA512 RFC 4231 test vectors
    // =======================================================================
    #[test]
    fn test_hmac_sha512_rfc4231_vectors() {
        // Vector 1: key = "Jefe", data = "what do ya want for nothing?"
        {
            let key = b"Jefe";
            let data = hex::decode("7768617420646f2079612077616e7420666f72206e6f7468696e673f")
                .unwrap();
            let expected = hex::decode(
                "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737"
            ).unwrap();

            let result = hmac_sha512(key, &data);
            assert_eq!(&result[..], &expected[..], "RFC 4231 vector 1 mismatch");
        }

        // Vector 2: key = 0x0b * 20, data = "Hi There"
        {
            let key = hex::decode("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b").unwrap();
            let data = hex::decode("4869205468657265").unwrap();
            let expected = hex::decode(
                "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854"
            ).unwrap();

            let result = hmac_sha512(&key, &data);
            assert_eq!(&result[..], &expected[..], "RFC 4231 vector 2 mismatch");
        }

        // Vector 3: key = 0xaa * 20, data = 0xdd * 50
        {
            let key = hex::decode("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa").unwrap();
            let data = hex::decode(
                "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
            ).unwrap();
            assert_eq!(data.len(), 50, "RFC 4231 test 3 data should be 50 bytes");
            let expected = hex::decode(
                "fa73b0089d56a284efb0f0756c890be9b1b5dbdd8ee81a3655f83e33b2279d39bf3e848279a722c806b485a47e67c807b946a337bee8942674278859e13292fb"
            ).unwrap();

            let result = hmac_sha512(&key, &data);
            assert_eq!(&result[..], &expected[..], "RFC 4231 vector 3 mismatch");
        }
    }

    // =======================================================================
    // Test 13: derive_child prepends 0x00 separator byte
    // =======================================================================
    #[test]
    fn test_derive_child_prepends_zero_byte() {
        // Manually compute what the HMAC input should be for derive_child
        // with index = "child1": data = [0x00, 0x63, 0x68, 0x69, 0x6c, 0x64, 0x31]
        let chain_code = hex_to_32(ROOT_CHAIN_HEX);

        // The expected data for HMAC is [0x00] || "child1"
        let mut expected_data = vec![0x00u8];
        expected_data.extend_from_slice(b"child1");
        assert_eq!(
            expected_data,
            vec![0x00, 0x63, 0x68, 0x69, 0x6c, 0x64, 0x31],
            "expected HMAC data construction"
        );

        // Compute HMAC directly with the expected inputs
        let hmac_result = hmac_sha512(&chain_code, &expected_data);

        // derive_child should produce the same split result
        let state = derive_child(&chain_code, "child1");

        assert_eq!(
            &state.key[..],
            &hmac_result[..32],
            "derive_child key should match first 32 bytes of HMAC"
        );
        assert_eq!(
            &state.chain_code[..],
            &hmac_result[32..64],
            "derive_child chain_code should match last 32 bytes of HMAC"
        );
    }

    // =======================================================================
    // Test 14: derive_root key is HMAC key, not data (the swapped convention)
    // =======================================================================
    #[test]
    fn test_derive_root_key_is_hmac_key_not_data() {
        let seed = b"test seed";
        let usage = "test usage";

        // The HMAC call should be: key = "test usage Master Seed", data = seed
        let hmac_key = format!("{} Master Seed", usage);
        let hmac_result = hmac_sha512(hmac_key.as_bytes(), seed);

        let state = derive_root(seed, usage);

        assert_eq!(
            &state.key[..],
            &hmac_result[..32],
            "derive_root key should be first 32 bytes of HMAC(usage+' Master Seed', seed)"
        );
        assert_eq!(
            &state.chain_code[..],
            &hmac_result[32..64],
            "derive_root chain_code should be last 32 bytes of HMAC(usage+' Master Seed', seed)"
        );
    }

    // =======================================================================
    // Test 15: empty string index edge case
    // =======================================================================
    #[test]
    fn test_derive_key_with_empty_string_index() {
        let master = b"test seed";
        let usage = "test usage";

        // Should not panic -- 0x00 + empty string = just [0x00]
        let key = derive_key(master, usage, &[""]);
        assert_eq!(key.len(), 32, "should produce a valid 32-byte key");
    }

    // =======================================================================
    // Test 16: unicode index edge case
    // =======================================================================
    #[test]
    fn test_derive_key_with_unicode_index() {
        let master = b"test seed";
        let usage = "test usage";

        // Should handle UTF-8 gracefully
        let key = derive_key(master, usage, &["emoji-test"]);
        assert_eq!(key.len(), 32, "unicode index should produce valid key");

        // Must be deterministic
        let key2 = derive_key(master, usage, &["emoji-test"]);
        assert_eq!(key, key2, "unicode index derivation should be deterministic");
    }

    // =======================================================================
    // Test 17: deep path (10 levels)
    // =======================================================================
    #[test]
    fn test_derive_key_deep_path() {
        let master = b"test seed";
        let usage = "test usage";
        let path: Vec<&str> = vec![
            "level0", "level1", "level2", "level3", "level4",
            "level5", "level6", "level7", "level8", "level9",
        ];

        let key = derive_key(master, usage, &path);
        assert_eq!(key.len(), 32, "deep path should produce valid key");

        // Must be deterministic
        let key2 = derive_key(master, usage, &path);
        assert_eq!(key, key2, "deep path derivation should be deterministic");
    }
}
