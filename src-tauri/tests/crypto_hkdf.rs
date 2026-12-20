use orion_butler_lib::sync::crypto::hkdf::*;

fn hex_to_32(hex_str: &str) -> [u8; 32] {
    let bytes = hex::decode(hex_str).expect("invalid hex");
    let mut arr = [0u8; 32];
    arr.copy_from_slice(&bytes);
    arr
}

const ROOT_KEY_HEX: &str = "E6E55652456F9FE47D6FF46CA3614E85B499F77E7B340FBBB1553307CEDC1E74";
const ROOT_CHAIN_HEX: &str = "81ECFD529E8EF95DD5C06CFE169158CF02B7C09A33746C527B4BD4D740B9CC5A";
const CHILD1_KEY_HEX: &str = "D5EAE039FB9143E9433BB1ADC104C2FF5D7FA6751E680B4B1CBC7ADF1AF65BF3";
const CHILD1_CHAIN_HEX: &str = "8AA339189BAB38B51DD8770B1498682BCB03E42240E273041ACC7E3DF62FE868";
const FINAL_KEY_HEX: &str = "1011C097D2105D27362B987A631496BBF68B836124D1D072E9D1613C6028CF75";
const FINAL_CHAIN_HEX: &str = "BE98EF894B1C62B8253B480DD415B6EB707028362F2FCECF2CB3871DB8B007F1";

#[test]
fn test_derive_root_produces_correct_key_and_chain_code() {
    let state = derive_root(b"test seed", "test usage");
    assert_eq!(hex::encode_upper(&state.key), ROOT_KEY_HEX);
    assert_eq!(hex::encode_upper(&state.chain_code), ROOT_CHAIN_HEX);
}

#[test]
fn test_derive_child_first_level() {
    let root_chain = hex_to_32(ROOT_CHAIN_HEX);
    let state = derive_child(&root_chain, "child1");
    assert_eq!(hex::encode_upper(&state.key), CHILD1_KEY_HEX);
    assert_eq!(hex::encode_upper(&state.chain_code), CHILD1_CHAIN_HEX);
}

#[test]
fn test_derive_child_second_level() {
    let child1_chain = hex_to_32(CHILD1_CHAIN_HEX);
    let state = derive_child(&child1_chain, "child2");
    assert_eq!(hex::encode_upper(&state.key), FINAL_KEY_HEX);
    assert_eq!(hex::encode_upper(&state.chain_code), FINAL_CHAIN_HEX);
}

#[test]
fn test_derive_key_full_path() {
    let key = derive_key(b"test seed", "test usage", &["child1", "child2"]);
    assert_eq!(hex::encode_upper(&key), FINAL_KEY_HEX);
}

#[test]
fn test_derive_key_empty_path_returns_root_key() {
    let key = derive_key(b"test seed", "test usage", &[]);
    assert_eq!(hex::encode_upper(&key), ROOT_KEY_HEX);
}

#[test]
fn test_derive_key_single_path_element() {
    let key = derive_key(b"test seed", "test usage", &["child1"]);
    assert_eq!(hex::encode_upper(&key), CHILD1_KEY_HEX);
}

#[test]
fn test_derive_key_deterministic() {
    let key1 = derive_key(b"test seed", "test usage", &["child1", "child2"]);
    let key2 = derive_key(b"test seed", "test usage", &["child1", "child2"]);
    assert_eq!(key1, key2);
}

#[test]
fn test_derive_key_different_paths() {
    let key1 = derive_key(b"test seed", "test usage", &["child1", "child2"]);
    let key2 = derive_key(b"test seed", "test usage", &["child1", "child2", "additional"]);
    assert_ne!(key1, key2);
}

#[test]
fn test_derive_key_different_usages() {
    let key1 = derive_key(b"test seed", "test usage", &["child1", "child2"]);
    let key2 = derive_key(b"test seed", "test usagedifferent", &["child1", "child2"]);
    assert_ne!(key1, key2);
}

#[test]
fn test_hmac_sha512_rfc4231_vector1() {
    let key = b"Jefe";
    let data = hex::decode("7768617420646f2079612077616e7420666f72206e6f7468696e673f").unwrap();
    let expected = hex::decode(
        "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737"
    ).unwrap();
    let result = hmac_sha512(key, &data);
    assert_eq!(&result[..], &expected[..]);
}

#[test]
fn test_hmac_sha512_rfc4231_vector2() {
    let key = hex::decode("0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b").unwrap();
    let data = hex::decode("4869205468657265").unwrap();
    let expected = hex::decode(
        "87aa7cdea5ef619d4ff0b4241a1d6cb02379f4e2ce4ec2787ad0b30545e17cdedaa833b7d6b8a702038b274eaea3f4e4be9d914eeb61f1702e696c203a126854"
    ).unwrap();
    let result = hmac_sha512(&key, &data);
    assert_eq!(&result[..], &expected[..]);
}

#[test]
fn test_derive_child_prepends_zero_byte() {
    let chain_code = hex_to_32(ROOT_CHAIN_HEX);
    let mut expected_data = vec![0x00u8];
    expected_data.extend_from_slice(b"child1");
    let hmac_result = hmac_sha512(&chain_code, &expected_data);
    let state = derive_child(&chain_code, "child1");
    assert_eq!(&state.key[..], &hmac_result[..32]);
    assert_eq!(&state.chain_code[..], &hmac_result[32..64]);
}

#[test]
fn test_derive_root_key_is_hmac_key_not_data() {
    let seed = b"test seed";
    let hmac_key = b"test usage Master Seed";
    let hmac_result = hmac_sha512(hmac_key, seed);
    let state = derive_root(seed, "test usage");
    assert_eq!(&state.key[..], &hmac_result[..32]);
    assert_eq!(&state.chain_code[..], &hmac_result[32..64]);
}

#[test]
fn test_derive_content_data_key() {
    let key = derive_key(b"test seed", "Happy EnCoder", &["content"]);
    assert_eq!(key.len(), 32);
    let key2 = derive_key(b"test seed", "Happy EnCoder", &["content"]);
    assert_eq!(key, key2);
}

#[test]
fn test_derive_key_deep_path() {
    let path: Vec<&str> = vec!["l0", "l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8", "l9"];
    let key = derive_key(b"test seed", "test usage", &path);
    let key2 = derive_key(b"test seed", "test usage", &path);
    assert_eq!(key, key2);
}
