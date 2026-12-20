//! RawRecord wire format builder.
//!
//! Converts SidecarEvents into the 3-layer RawRecord envelope that the mobile
//! app's normalizer (`typesRaw.ts:401`) expects.
//!
//! CRITICAL: Missing `uuid` field causes silent message drop (normalizer line 438).
//! CRITICAL: tool_result MUST be in a SEPARATE message with `data.type: "user"`.
//! CRITICAL: tool_use MUST arrive BEFORE corresponding tool_result.

use serde_json::{json, Value};

const MODEL_NAME: &str = "claude-sonnet-4-5-20250929";

/// Build a RawRecord for an assistant message containing text and/or tool_use blocks.
///
/// This produces the envelope:
/// ```json
/// { "role": "agent", "content": { "type": "output", "data": {
///     "type": "assistant", "message": { "role": "assistant", "model": "...",
///     "content": [...] }, "uuid": "...", "parentUuid": null, "isSidechain": false
/// }}}
/// ```
pub fn assistant_message(uuid: &str, content_blocks: Vec<Value>) -> Value {
    json!({
        "role": "agent",
        "content": {
            "type": "output",
            "data": {
                "type": "assistant",
                "message": {
                    "role": "assistant",
                    "model": MODEL_NAME,
                    "content": content_blocks
                },
                "uuid": uuid,
                "parentUuid": null,
                "isSidechain": false
            }
        }
    })
}

/// Build a RawRecord for a tool result.
///
/// MUST be sent as a SEPARATE message with `data.type: "user"`.
/// The `parent_uuid` should be the uuid of the assistant message containing the tool_use.
/// Pass `None` for orphan tool results (no prior ToolStart registered the tool_id).
pub fn tool_result_message(
    uuid: &str,
    parent_uuid: Option<&str>,
    tool_use_id: &str,
    result: &Value,
    is_error: bool,
) -> Value {
    // Normalize result to string content
    let content_str = match result {
        Value::String(s) => s.clone(),
        other => serde_json::to_string(other).unwrap_or_default(),
    };

    let parent_value = match parent_uuid {
        Some(p) => json!(p),
        None => Value::Null,
    };

    json!({
        "role": "agent",
        "content": {
            "type": "output",
            "data": {
                "type": "user",
                "message": {
                    "role": "user",
                    "content": [{
                        "type": "tool_result",
                        "tool_use_id": tool_use_id,
                        "content": content_str,
                        "is_error": is_error
                    }]
                },
                "uuid": uuid,
                "parentUuid": parent_value,
                "isSidechain": false
            }
        }
    })
}

// --- ContentBlock builders ---

pub fn text_block(text: &str) -> Value {
    json!({ "type": "text", "text": text })
}

pub fn thinking_block(thinking: &str) -> Value {
    json!({ "type": "thinking", "thinking": thinking })
}

pub fn tool_use_block(tool_id: &str, name: &str, input: &Value) -> Value {
    json!({
        "type": "tool_use",
        "id": tool_id,
        "name": name,
        "input": input
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn assistant_text_message() {
        let msg = assistant_message("uuid-1", vec![text_block("Hello world")]);

        assert_eq!(msg["role"], "agent");
        assert_eq!(msg["content"]["type"], "output");
        assert_eq!(msg["content"]["data"]["type"], "assistant");
        assert_eq!(msg["content"]["data"]["uuid"], "uuid-1");
        assert_eq!(msg["content"]["data"]["message"]["role"], "assistant");
        assert_eq!(msg["content"]["data"]["message"]["model"], MODEL_NAME);

        let content = &msg["content"]["data"]["message"]["content"];
        assert_eq!(content[0]["type"], "text");
        assert_eq!(content[0]["text"], "Hello world");
    }

    #[test]
    fn assistant_thinking_message() {
        let msg = assistant_message(
            "uuid-2",
            vec![
                thinking_block("Let me think about this..."),
                text_block("Here's my answer."),
            ],
        );

        let content = &msg["content"]["data"]["message"]["content"];
        assert_eq!(content.as_array().unwrap().len(), 2);
        assert_eq!(content[0]["type"], "thinking");
        assert_eq!(content[0]["thinking"], "Let me think about this...");
        assert_eq!(content[1]["type"], "text");
    }

    #[test]
    fn assistant_tool_use_message() {
        let msg = assistant_message(
            "uuid-3",
            vec![
                text_block("Let me read that file."),
                tool_use_block("toolu_abc", "Read", &json!({"file_path": "/etc/hosts"})),
            ],
        );

        let content = &msg["content"]["data"]["message"]["content"];
        assert_eq!(content.as_array().unwrap().len(), 2);
        assert_eq!(content[1]["type"], "tool_use");
        assert_eq!(content[1]["id"], "toolu_abc");
        assert_eq!(content[1]["name"], "Read");
        assert_eq!(content[1]["input"]["file_path"], "/etc/hosts");
    }

    #[test]
    fn tool_result_separate_message() {
        let msg = tool_result_message(
            "uuid-3-result",
            Some("uuid-3"),
            "toolu_abc",
            &json!("127.0.0.1 localhost"),
            false,
        );

        assert_eq!(msg["role"], "agent");
        assert_eq!(msg["content"]["type"], "output");
        assert_eq!(msg["content"]["data"]["type"], "user");
        assert_eq!(msg["content"]["data"]["uuid"], "uuid-3-result");
        assert_eq!(msg["content"]["data"]["parentUuid"], "uuid-3");
        assert_eq!(msg["content"]["data"]["message"]["role"], "user");

        let content = &msg["content"]["data"]["message"]["content"];
        assert_eq!(content[0]["type"], "tool_result");
        assert_eq!(content[0]["tool_use_id"], "toolu_abc");
        assert_eq!(content[0]["content"], "127.0.0.1 localhost");
        assert_eq!(content[0]["is_error"], false);
    }

    #[test]
    fn tool_result_error() {
        let msg = tool_result_message(
            "uuid-err",
            Some("uuid-parent"),
            "toolu_xyz",
            &json!("Permission denied"),
            true,
        );

        let content = &msg["content"]["data"]["message"]["content"];
        assert_eq!(content[0]["is_error"], true);
        assert_eq!(content[0]["content"], "Permission denied");
    }

    #[test]
    fn uuid_is_always_present() {
        // Verify no message can be built without uuid
        let msg = assistant_message("", vec![text_block("test")]);
        // uuid field exists even if empty string (normalizer checks for nullish, not empty)
        assert!(msg["content"]["data"]["uuid"].is_string());
    }

    #[test]
    fn tool_result_with_json_value() {
        // When tool result is a JSON object, it should be stringified
        let result = json!({"files": ["a.rs", "b.rs"], "count": 2});
        let msg = tool_result_message("uuid-r", Some("uuid-p"), "toolu_1", &result, false);

        let content_str = msg["content"]["data"]["message"]["content"][0]["content"]
            .as_str()
            .unwrap();
        // Should be valid JSON string
        let parsed: Value = serde_json::from_str(content_str).unwrap();
        assert_eq!(parsed["count"], 2);
    }
}
