#[test]
fn provider_contract_is_closed_and_exactly_named() {
    let source = include_str!("../src/sidecar/config.rs");
    for field in ["AI_GATEWAY_API_KEY", "AZURE_OPENAI_API_KEY", "AZURE_OPENAI_BASE_URL"] {
        assert!(source.contains(&format!("\"{field}\"")));
    }
    for unsupported in ["AZURE_OPENAI_RESOURCE_NAME", "AZURE_OPENAI_API_VERSION", "AZURE_OPENAI_DEPLOYMENT_NAME_MAP"] {
        assert!(source.contains(unsupported));
    }
    assert!(source.contains("is_manifest_host_field"));
    assert!(source.contains("validate_opaque_provider_key"));
}

#[test]
fn azure_suffix_apex_is_forbidden() {
    let source = include_str!("../src/sidecar/config.rs");
    assert!(source.contains("host.len() > suffix.len()"));
    assert!(source.contains("host.ends_with(&format!(\".{suffix}\"))"));
}

#[test]
fn frozen_provider_rows_are_deep_exact_equal() {
    let task: serde_json::Value = serde_json::from_str(include_str!(
        "fixtures/wfs-permission-remediation/IMPL-019.json"
    )).unwrap();
    let manifest: serde_json::Value = serde_json::from_str(include_str!(
        "fixtures/wfs-permission-remediation/host-launch-environment-manifest.json"
    )).unwrap();
    let identities = task["machine_readable_provider_contract"]["identities"].as_array().unwrap();
    let selected: Vec<_> = manifest["credential_fields"].as_array().unwrap().iter()
        .filter(|row| identities.contains(&row["identity"]))
        .cloned().collect();
    assert_eq!(
        serde_json::Value::Array(selected),
        task["machine_readable_provider_contract"]["credential_fields"]
    );
}

#[test]
fn manifest_static_keys_are_unique_and_present_in_builder_schema() {
    let manifest: serde_json::Value = serde_json::from_str(include_str!(
        "fixtures/wfs-permission-remediation/host-launch-environment-manifest.json"
    )).unwrap();
    let source = include_str!("../src/sidecar/config.rs");
    let mut keys = std::collections::BTreeSet::new();
    for section in ["credential_fields", "nonsecret_fields"] {
        for row in manifest[section].as_array().unwrap() {
            for key in row["keys"].as_array().into_iter().flatten() {
                let key = key.as_str().unwrap();
                assert!(keys.insert(key), "duplicate static manifest key: {key}");
                assert!(source.contains(&format!("\"{key}\"")), "builder schema missing {key}");
            }
        }
    }
}

fn rust_string_array(source: &str, name: &str) -> std::collections::BTreeSet<String> {
    let declaration = format!("const {name}: &[&str] = &[");
    let body = source
        .split_once(&declaration)
        .unwrap_or_else(|| panic!("missing Rust schema array {name}"))
        .1
        .split_once("];")
        .unwrap()
        .0;
    body.split('"')
        .enumerate()
        .filter_map(|(index, value)| (index % 2 == 1).then(|| value.to_string()))
        .collect()
}

#[test]
fn manifest_and_rust_static_schema_are_bidirectionally_equal() {
    let manifest: serde_json::Value = serde_json::from_str(include_str!(
        "fixtures/wfs-permission-remediation/host-launch-environment-manifest.json"
    )).unwrap();
    let source = include_str!("../src/sidecar/config.rs");

    let expected_secret = manifest["credential_fields"].as_array().unwrap().iter()
        .flat_map(|row| row["keys"].as_array().into_iter().flatten())
        .map(|key| key.as_str().unwrap().to_string())
        .collect::<std::collections::BTreeSet<_>>();
    let expected_nonsecret = manifest["nonsecret_fields"].as_array().unwrap().iter()
        .flat_map(|row| row["keys"].as_array().into_iter().flatten())
        .map(|key| key.as_str().unwrap().to_string())
        .collect::<std::collections::BTreeSet<_>>();

    assert_eq!(rust_string_array(source, "SECRET_HOST_FIELDS"), expected_secret);
    assert_eq!(rust_string_array(source, "NONSECRET_HOST_FIELDS"), expected_nonsecret);
    assert!(source.contains("ORION_CONNECTOR_"));
    assert_eq!(source.matches("cmd.env(\"GEMINI_API_KEY\"").count(), 1);
}
