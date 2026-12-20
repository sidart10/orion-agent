//! Engine.IO v4 packet parser and encoder.
//!
//! Implements the minimal subset needed for WebSocket-only transport:
//! - OPEN (0): Server handshake with session config
//! - CLOSE (1): Connection teardown
//! - PING (2): Server heartbeat probe
//! - PONG (3): Client heartbeat response
//! - MESSAGE (4): Wraps Socket.IO packets

use serde::Deserialize;

/// Engine.IO v4 packet types (WebSocket-only subset).
#[derive(Debug, Clone, PartialEq)]
pub enum Packet {
    /// Server sends after WebSocket upgrade. Contains session config.
    Open(OpenPayload),
    /// Either side requests connection close.
    Close,
    /// Server heartbeat probe. May contain probe data.
    Ping(Option<String>),
    /// Client heartbeat response. Echoes probe data if present.
    Pong(Option<String>),
    /// Wraps a Socket.IO packet as string payload.
    Message(String),
}

/// Payload of the Engine.IO OPEN packet.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPayload {
    pub sid: String,
    pub upgrades: Vec<String>,
    pub ping_interval: u64,
    pub ping_timeout: u64,
    #[serde(default)]
    pub max_payload: Option<u64>,
}

/// Parse an Engine.IO v4 text packet from a WebSocket text frame.
///
/// Format: `<type_digit><optional_payload>`
/// - Type 0: JSON payload `{"sid":"...","upgrades":[...],"pingInterval":25000,"pingTimeout":20000}`
/// - Type 1: No payload
/// - Type 2: Optional probe string
/// - Type 3: Optional probe string
/// - Type 4: Socket.IO packet string
pub fn parse(raw: &str) -> Result<Packet, ParseError> {
    if raw.is_empty() {
        return Err(ParseError::Empty);
    }

    let type_byte = raw.as_bytes()[0];
    let payload = &raw[1..];

    match type_byte {
        b'0' => {
            let open: OpenPayload =
                serde_json::from_str(payload).map_err(|e| ParseError::InvalidJson {
                    packet_type: "OPEN",
                    detail: e.to_string(),
                })?;
            Ok(Packet::Open(open))
        }
        b'1' => Ok(Packet::Close),
        b'2' => {
            let probe = if payload.is_empty() {
                None
            } else {
                Some(payload.to_string())
            };
            Ok(Packet::Ping(probe))
        }
        b'3' => {
            let probe = if payload.is_empty() {
                None
            } else {
                Some(payload.to_string())
            };
            Ok(Packet::Pong(probe))
        }
        b'4' => Ok(Packet::Message(payload.to_string())),
        b'b' => Err(ParseError::BinaryNotSupported),
        _ => Err(ParseError::UnknownType(type_byte)),
    }
}

/// Encode an Engine.IO PONG packet.
pub fn encode_pong(probe: Option<&str>) -> String {
    match probe {
        Some(data) => format!("3{data}"),
        None => "3".to_string(),
    }
}

/// Encode an Engine.IO MESSAGE packet wrapping a Socket.IO payload.
pub fn encode_message(sio_payload: &str) -> String {
    format!("4{sio_payload}")
}

/// Encode an Engine.IO CLOSE packet.
pub fn encode_close() -> String {
    "1".to_string()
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
    #[error("binary frames not supported (type 'b')")]
    BinaryNotSupported,
    #[error("unknown Engine.IO packet type: {0}")]
    UnknownType(u8),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_open_packet() {
        let raw = r#"0{"sid":"abc123","upgrades":[],"pingInterval":25000,"pingTimeout":20000}"#;
        let packet = parse(raw).unwrap();
        match packet {
            Packet::Open(p) => {
                assert_eq!(p.sid, "abc123");
                assert!(p.upgrades.is_empty());
                assert_eq!(p.ping_interval, 25000);
                assert_eq!(p.ping_timeout, 20000);
            }
            _ => panic!("expected Open packet"),
        }
    }

    #[test]
    fn parse_open_with_max_payload() {
        let raw = r#"0{"sid":"xyz","upgrades":["websocket"],"pingInterval":25000,"pingTimeout":20000,"maxPayload":1000000}"#;
        let packet = parse(raw).unwrap();
        if let Packet::Open(p) = packet {
            assert_eq!(p.max_payload, Some(1000000));
        } else {
            panic!("expected Open");
        }
    }

    #[test]
    fn parse_close() {
        assert_eq!(parse("1").unwrap(), Packet::Close);
    }

    #[test]
    fn parse_ping_no_probe() {
        assert_eq!(parse("2").unwrap(), Packet::Ping(None));
    }

    #[test]
    fn parse_ping_with_probe() {
        assert_eq!(
            parse("2probe").unwrap(),
            Packet::Ping(Some("probe".to_string()))
        );
    }

    #[test]
    fn parse_pong_no_probe() {
        assert_eq!(parse("3").unwrap(), Packet::Pong(None));
    }

    #[test]
    fn parse_message() {
        let raw = r#"42["hello",{"data":true}]"#;
        let full = format!("4{raw}");
        match parse(&full).unwrap() {
            Packet::Message(payload) => assert_eq!(payload, raw),
            _ => panic!("expected Message"),
        }
    }

    #[test]
    fn parse_empty_fails() {
        assert!(parse("").is_err());
    }

    #[test]
    fn parse_binary_rejected() {
        assert!(matches!(
            parse("bAAAA").unwrap_err(),
            ParseError::BinaryNotSupported
        ));
    }

    #[test]
    fn parse_unknown_type() {
        assert!(matches!(
            parse("9payload").unwrap_err(),
            ParseError::UnknownType(b'9')
        ));
    }

    #[test]
    fn encode_pong_no_probe() {
        assert_eq!(encode_pong(None), "3");
    }

    #[test]
    fn encode_pong_with_probe() {
        assert_eq!(encode_pong(Some("probe")), "3probe");
    }

    #[test]
    fn encode_message_wraps_sio() {
        assert_eq!(
            encode_message(r#"42["test",{}]"#),
            r#"442["test",{}]"#
        );
    }

    #[test]
    fn encode_close_packet() {
        assert_eq!(encode_close(), "1");
    }
}
