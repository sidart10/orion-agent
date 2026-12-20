//! Tests for RawRecord wire format builder.
//! Verifies output matches SPEC-P2-07.1.

use orion_butler_lib::sync::protocol::raw_record;
use serde_json::json;

#[test]
fn text_message_structure() {
    let msg = raw_record::assistant_message("uuid-1", vec![raw_record::text_block("Hello")]);
    assert_eq!(msg["role"], "agent");
    assert_eq!(msg["content"]["type"], "output");
    assert_eq!(msg["content"]["data"]["type"], "assistant");
    assert_eq!(msg["content"]["data"]["uuid"], "uuid-1");
    assert_eq!(msg["content"]["data"]["message"]["content"][0]["type"], "text");
}

#[test]
fn thinking_plus_text() {
    let msg = raw_record::assistant_message(
        "uuid-2",
        vec![
            raw_record::thinking_block("reasoning..."),
            raw_record::text_block("answer"),
        ],
    );
    let blocks = msg["content"]["data"]["message"]["content"].as_array().unwrap();
    assert_eq!(blocks.len(), 2);
    assert_eq!(blocks[0]["type"], "thinking");
    assert_eq!(blocks[1]["type"], "text");
}

#[test]
fn tool_use_in_assistant() {
    let msg = raw_record::assistant_message(
        "uuid-3",
        vec![raw_record::tool_use_block("toolu_1", "Bash", &json!({"command": "ls"}))],
    );
    let block = &msg["content"]["data"]["message"]["content"][0];
    assert_eq!(block["type"], "tool_use");
    assert_eq!(block["id"], "toolu_1");
    assert_eq!(block["name"], "Bash");
}

#[test]
fn tool_result_is_user_type() {
    let msg = raw_record::tool_result_message(
        "uuid-r1",
        Some("uuid-3"),
        "toolu_1",
        &json!("output here"),
        false,
    );
    // CRITICAL: tool results must have data.type = "user"
    assert_eq!(msg["content"]["data"]["type"], "user");
    assert_eq!(msg["content"]["data"]["message"]["role"], "user");
    assert_eq!(msg["content"]["data"]["parentUuid"], "uuid-3");
}

#[test]
fn error_as_text_block() {
    let msg = raw_record::assistant_message(
        "uuid-err",
        vec![raw_record::text_block("[Error] API timeout")],
    );
    assert_eq!(
        msg["content"]["data"]["message"]["content"][0]["text"],
        "[Error] API timeout"
    );
}

#[test]
fn complex_turn_text_plus_tool() {
    // Simulates Claude responding with text then invoking a tool
    let msg = raw_record::assistant_message(
        "uuid-turn",
        vec![
            raw_record::text_block("Let me check that."),
            raw_record::tool_use_block("toolu_read", "Read", &json!({"file_path": "foo.rs"})),
        ],
    );
    let blocks = msg["content"]["data"]["message"]["content"].as_array().unwrap();
    assert_eq!(blocks.len(), 2);
    assert_eq!(blocks[0]["text"], "Let me check that.");
    assert_eq!(blocks[1]["name"], "Read");
}
