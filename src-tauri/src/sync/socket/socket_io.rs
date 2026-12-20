//! Socket.IO v5 packet parser and encoder.
//!
//! Implements the minimal subset for default namespace (`/`):
//! - CONNECT (0): Auth handshake
//! - DISCONNECT (1): Graceful close
//! - EVENT (2): Named events with data
//! - ACK (3): Event acknowledgement
//! - CONNECT_ERROR (4): Auth/connection failure
//!
//! Binary event types (5, 6) are not supported.

use serde_json::Value;

/// Socket.IO v5 packet types.
#[derive(Debug, Clone, PartialEq)]
pub enum Packet {
    /// Auth handshake. Contains server SID on success.
    Connect(Option<Value>),
    /// Graceful disconnect from default namespace.
    Disconnect,
    /// Named event with data array and optional ACK id.
    Event(Event),
    /// Acknowledgement response to an event.
    Ack { id: u64, data: Vec<Value> },
    /// Connection error (auth failure, etc).
    ConnectError(ConnectError),
}

/// A Socket.IO event with name and arguments.
#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    pub name: String,
    pub data: Vec<Value>,
    pub ack_id: Option<u64>,
}

/// Connection error payload.
#[derive(Debug, Clone, PartialEq)]
pub struct ConnectError {
    pub message: String,
    pub data: Option<Value>,
}

/// Parse a Socket.IO v5 packet from the payload of an Engine.IO MESSAGE.
///
/// Format: `<type>[<ack_id>][<json_payload>]`
///
/// For default namespace, there's no namespace prefix.
/// ACK IDs appear between the type digit and the `[` or `{` of the JSON payload.
///
/// Examples:
/// - `0{"sid":"abc"}` — CONNECT response
/// - `1` — DISCONNECT
/// - `2["eventName",{"key":"value"}]` — EVENT without ack
/// - `221["eventName",{}]` — EVENT with ack_id=21
/// - `321[{"result":true}]` — ACK for id=21
/// - `4{"message":"auth failed"}` — CONNECT_ERROR
pub fn parse(raw: &str) -> Result<Packet, ParseError> {
    if raw.is_empty() {
        return Err(ParseError::Empty);
    }

    let type_byte = raw.as_bytes()[0];
    let rest = &raw[1..];

    // Skip namespace prefix if present (we only support default namespace `/`)
    let rest = skip_namespace(rest);

    match type_byte {
        b'0' => parse_connect(rest),
        b'1' => Ok(Packet::Disconnect),
        b'2' => parse_event(rest),
        b'3' => parse_ack(rest),
        b'4' => parse_connect_error(rest),
        b'5' | b'6' => Err(ParseError::BinaryNotSupported),
        _ => Err(ParseError::UnknownType(type_byte)),
    }
}

/// Skip the namespace prefix if present. Default namespace packets have no prefix.
/// Non-default namespace would look like: `/namespace,<rest>`
fn skip_namespace(rest: &str) -> &str {
    if rest.starts_with('/') {
        // Find the comma separator after namespace
        if let Some(comma_pos) = rest.find(',') {
            &rest[comma_pos + 1..]
        } else {
            // Just a namespace, no payload
            ""
        }
    } else {
        rest
    }
}

fn parse_connect(rest: &str) -> Result<Packet, ParseError> {
    if rest.is_empty() {
        return Ok(Packet::Connect(None));
    }
    let value: Value = serde_json::from_str(rest).map_err(|e| ParseError::InvalidJson {
        packet_type: "CONNECT",
        detail: e.to_string(),
    })?;
    Ok(Packet::Connect(Some(value)))
}

fn parse_connect_error(rest: &str) -> Result<Packet, ParseError> {
    if rest.is_empty() {
        return Ok(Packet::ConnectError(ConnectError {
            message: "unknown error".to_string(),
            data: None,
        }));
    }
    let value: Value =
        serde_json::from_str(rest).map_err(|e| ParseError::InvalidJson {
            packet_type: "CONNECT_ERROR",
            detail: e.to_string(),
        })?;

    let message = value
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown error")
        .to_string();
    let data = value.get("data").cloned();

    Ok(Packet::ConnectError(ConnectError { message, data }))
}

/// Parse EVENT packet: `<ack_id_digits>["name", ...args]`
fn parse_event(rest: &str) -> Result<Packet, ParseError> {
    let (ack_id, json_str) = split_ack_id(rest)?;

    let arr: Vec<Value> =
        serde_json::from_str(json_str).map_err(|e| ParseError::InvalidJson {
            packet_type: "EVENT",
            detail: e.to_string(),
        })?;

    if arr.is_empty() {
        return Err(ParseError::MissingEventName);
    }

    let name = arr[0]
        .as_str()
        .ok_or(ParseError::MissingEventName)?
        .to_string();

    let data = arr[1..].to_vec();

    Ok(Packet::Event(Event {
        name,
        data,
        ack_id,
    }))
}

/// Parse ACK packet: `<ack_id_digits>[...response_data]`
fn parse_ack(rest: &str) -> Result<Packet, ParseError> {
    let (ack_id, json_str) = split_ack_id(rest)?;

    let id = ack_id.ok_or(ParseError::MissingAckId)?;

    let data: Vec<Value> =
        serde_json::from_str(json_str).map_err(|e| ParseError::InvalidJson {
            packet_type: "ACK",
            detail: e.to_string(),
        })?;

    Ok(Packet::Ack { id, data })
}

/// Split an optional numeric ACK ID prefix from the JSON payload.
/// Input: `"123[...]"` → `(Some(123), "[...]")`
/// Input: `"[...]"` → `(None, "[...]")`
fn split_ack_id(s: &str) -> Result<(Option<u64>, &str), ParseError> {
    if s.is_empty() {
        return Err(ParseError::MissingPayload);
    }

    // Find where the JSON starts (first `[` or `{`)
    let json_start = s
        .find(|c: char| c == '[' || c == '{')
        .ok_or(ParseError::MissingPayload)?;

    if json_start == 0 {
        return Ok((None, s));
    }

    let id_str = &s[..json_start];
    let id = id_str
        .parse::<u64>()
        .map_err(|_| ParseError::InvalidAckId(id_str.to_string()))?;

    Ok((Some(id), &s[json_start..]))
}

// --- Encoders ---

/// Encode a CONNECT packet with auth payload.
pub fn encode_connect(auth: &Value) -> String {
    format!("0{}", serde_json::to_string(auth).unwrap_or_default())
}

/// Encode a DISCONNECT packet.
pub fn encode_disconnect() -> &'static str {
    "1"
}

/// Encode an EVENT packet without ACK.
pub fn encode_event(name: &str, data: &[Value]) -> String {
    let mut arr = vec![Value::String(name.to_string())];
    arr.extend_from_slice(data);
    format!("2{}", serde_json::to_string(&arr).unwrap_or_default())
}

/// Encode an EVENT packet with an ACK ID.
pub fn encode_event_with_ack(name: &str, data: &[Value], ack_id: u64) -> String {
    let mut arr = vec![Value::String(name.to_string())];
    arr.extend_from_slice(data);
    format!(
        "2{}{}",
        ack_id,
        serde_json::to_string(&arr).unwrap_or_default()
    )
}

/// Encode an ACK response.
pub fn encode_ack(id: u64, data: &[Value]) -> String {
    format!("3{}{}", id, serde_json::to_string(data).unwrap_or_default())
}

#[derive(Debug, thiserror::Error)]
pub enum ParseError {
    #[error("empty packet")]
    Empty,
    #[error("invalid JSON in {packet_type} packet: {detail}")]
    InvalidJson {
        packet_type: &'static str,
        detail: String,
    },
    #[error("binary events not supported (types 5/6)")]
    BinaryNotSupported,
    #[error("unknown Socket.IO packet type: {0}")]
    UnknownType(u8),
    #[error("event packet missing event name")]
    MissingEventName,
    #[error("ACK packet missing ack ID")]
    MissingAckId,
    #[error("invalid ack ID: {0}")]
    InvalidAckId(String),
    #[error("packet missing JSON payload")]
    MissingPayload,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // --- CONNECT ---

    #[test]
    fn parse_connect_with_sid() {
        let raw = r#"0{"sid":"abc123"}"#;
        match parse(raw).unwrap() {
            Packet::Connect(Some(v)) => {
                assert_eq!(v["sid"], "abc123");
            }
            _ => panic!("expected Connect"),
        }
    }

    #[test]
    fn parse_connect_no_payload() {
        assert_eq!(parse("0").unwrap(), Packet::Connect(None));
    }

    #[test]
    fn parse_connect_with_namespace_prefix() {
        // Non-default namespace — we skip it and parse the data
        let raw = r#"0/custom,{"sid":"ns-sid"}"#;
        match parse(raw).unwrap() {
            Packet::Connect(Some(v)) => assert_eq!(v["sid"], "ns-sid"),
            _ => panic!("expected Connect"),
        }
    }

    // --- DISCONNECT ---

    #[test]
    fn parse_disconnect() {
        assert_eq!(parse("1").unwrap(), Packet::Disconnect);
    }

    // --- EVENT ---

    #[test]
    fn parse_event_simple() {
        let raw = r#"2["message",{"text":"hello"}]"#;
        match parse(raw).unwrap() {
            Packet::Event(e) => {
                assert_eq!(e.name, "message");
                assert_eq!(e.data.len(), 1);
                assert_eq!(e.data[0]["text"], "hello");
                assert_eq!(e.ack_id, None);
            }
            _ => panic!("expected Event"),
        }
    }

    #[test]
    fn parse_event_no_args() {
        let raw = r#"2["ping"]"#;
        match parse(raw).unwrap() {
            Packet::Event(e) => {
                assert_eq!(e.name, "ping");
                assert!(e.data.is_empty());
            }
            _ => panic!("expected Event"),
        }
    }

    #[test]
    fn parse_event_with_ack() {
        let raw = r#"221["rpc-call",{"method":"test"}]"#;
        match parse(raw).unwrap() {
            Packet::Event(e) => {
                assert_eq!(e.name, "rpc-call");
                assert_eq!(e.ack_id, Some(21));
                assert_eq!(e.data[0]["method"], "test");
            }
            _ => panic!("expected Event"),
        }
    }

    #[test]
    fn parse_event_with_large_ack_id() {
        let raw = r#"2999["heartbeat"]"#;
        match parse(raw).unwrap() {
            Packet::Event(e) => {
                assert_eq!(e.name, "heartbeat");
                assert_eq!(e.ack_id, Some(999));
            }
            _ => panic!("expected Event"),
        }
    }

    #[test]
    fn parse_event_multiple_args() {
        let raw = r#"2["update",1,"data",true]"#;
        match parse(raw).unwrap() {
            Packet::Event(e) => {
                assert_eq!(e.name, "update");
                assert_eq!(e.data.len(), 3);
                assert_eq!(e.data[0], json!(1));
                assert_eq!(e.data[1], json!("data"));
                assert_eq!(e.data[2], json!(true));
            }
            _ => panic!("expected Event"),
        }
    }

    // --- ACK ---

    #[test]
    fn parse_ack() {
        let raw = r#"321[{"ok":true}]"#;
        match parse(raw).unwrap() {
            Packet::Ack { id, data } => {
                assert_eq!(id, 21);
                assert_eq!(data.len(), 1);
                assert_eq!(data[0]["ok"], true);
            }
            _ => panic!("expected Ack"),
        }
    }

    #[test]
    fn parse_ack_empty_data() {
        let raw = r#"35[]"#;
        match parse(raw).unwrap() {
            Packet::Ack { id, data } => {
                assert_eq!(id, 5);
                assert!(data.is_empty());
            }
            _ => panic!("expected Ack"),
        }
    }

    #[test]
    fn parse_ack_missing_id_fails() {
        let raw = r#"3[{"ok":true}]"#;
        assert!(matches!(parse(raw).unwrap_err(), ParseError::MissingAckId));
    }

    // --- CONNECT_ERROR ---

    #[test]
    fn parse_connect_error() {
        let raw = r#"4{"message":"authentication failed"}"#;
        match parse(raw).unwrap() {
            Packet::ConnectError(e) => {
                assert_eq!(e.message, "authentication failed");
            }
            _ => panic!("expected ConnectError"),
        }
    }

    #[test]
    fn parse_connect_error_with_data() {
        let raw = r#"4{"message":"unauthorized","data":{"code":401}}"#;
        match parse(raw).unwrap() {
            Packet::ConnectError(e) => {
                assert_eq!(e.message, "unauthorized");
                assert_eq!(e.data.unwrap()["code"], 401);
            }
            _ => panic!("expected ConnectError"),
        }
    }

    // --- Binary rejection ---

    #[test]
    fn parse_binary_event_rejected() {
        assert!(matches!(
            parse("51-[\"bin\"]").unwrap_err(),
            ParseError::BinaryNotSupported
        ));
    }

    // --- Encoders ---

    #[test]
    fn encode_connect_auth() {
        let auth = json!({"token": "abc", "clientType": "machine-scoped", "machineId": "m1"});
        let encoded = encode_connect(&auth);
        assert!(encoded.starts_with("0{"));
        // Parse back to verify
        let parsed: Value = serde_json::from_str(&encoded[1..]).unwrap();
        assert_eq!(parsed["token"], "abc");
        assert_eq!(parsed["clientType"], "machine-scoped");
    }

    #[test]
    fn encode_disconnect_packet() {
        assert_eq!(encode_disconnect(), "1");
    }

    #[test]
    fn encode_event_no_ack() {
        let encoded = encode_event("message", &[json!({"text": "hi"})]);
        assert!(encoded.starts_with("2["));
        // Verify roundtrip
        match parse(&encoded).unwrap() {
            Packet::Event(e) => {
                assert_eq!(e.name, "message");
                assert_eq!(e.data[0]["text"], "hi");
                assert_eq!(e.ack_id, None);
            }
            _ => panic!("expected Event"),
        }
    }

    #[test]
    fn encode_event_with_ack_roundtrip() {
        let encoded = encode_event_with_ack("rpc", &[json!("arg1")], 42);
        assert!(encoded.starts_with("242"));
        match parse(&encoded).unwrap() {
            Packet::Event(e) => {
                assert_eq!(e.name, "rpc");
                assert_eq!(e.ack_id, Some(42));
            }
            _ => panic!("expected Event"),
        }
    }

    #[test]
    fn encode_ack_roundtrip() {
        let encoded = encode_ack(7, &[json!(true), json!("done")]);
        match parse(&encoded).unwrap() {
            Packet::Ack { id, data } => {
                assert_eq!(id, 7);
                assert_eq!(data[0], json!(true));
                assert_eq!(data[1], json!("done"));
            }
            _ => panic!("expected Ack"),
        }
    }
}
