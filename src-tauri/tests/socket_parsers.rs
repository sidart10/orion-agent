//! Integration tests for Engine.IO and Socket.IO parsers.

use serde_json::json;

// Import the library
use orion_butler_lib::sync::socket::engine_io;
use orion_butler_lib::sync::socket::socket_io;

// =====================
// Engine.IO tests
// =====================

#[test]
fn engine_io_parse_open() {
    let raw = r#"0{"sid":"abc123","upgrades":[],"pingInterval":25000,"pingTimeout":20000}"#;
    let packet = engine_io::parse(raw).unwrap();
    match packet {
        engine_io::Packet::Open(p) => {
            assert_eq!(p.sid, "abc123");
            assert!(p.upgrades.is_empty());
            assert_eq!(p.ping_interval, 25000);
            assert_eq!(p.ping_timeout, 20000);
        }
        _ => panic!("expected Open"),
    }
}

#[test]
fn engine_io_parse_close() {
    assert_eq!(engine_io::parse("1").unwrap(), engine_io::Packet::Close);
}

#[test]
fn engine_io_parse_ping() {
    assert_eq!(engine_io::parse("2").unwrap(), engine_io::Packet::Ping(None));
    assert_eq!(
        engine_io::parse("2probe").unwrap(),
        engine_io::Packet::Ping(Some("probe".to_string()))
    );
}

#[test]
fn engine_io_parse_message() {
    let raw = r#"42["hello"]"#;
    let full = format!("4{raw}");
    match engine_io::parse(&full).unwrap() {
        engine_io::Packet::Message(payload) => assert_eq!(payload, raw),
        _ => panic!("expected Message"),
    }
}

#[test]
fn engine_io_encode_pong() {
    assert_eq!(engine_io::encode_pong(None), "3");
    assert_eq!(engine_io::encode_pong(Some("probe")), "3probe");
}

#[test]
fn engine_io_encode_message() {
    assert_eq!(
        engine_io::encode_message(r#"42["test"]"#),
        r#"442["test"]"#
    );
}

#[test]
fn engine_io_binary_rejected() {
    assert!(engine_io::parse("bAAAA").is_err());
}

// =====================
// Socket.IO tests
// =====================

#[test]
fn sio_parse_connect() {
    let raw = r#"0{"sid":"server-sid"}"#;
    match socket_io::parse(raw).unwrap() {
        socket_io::Packet::Connect(Some(v)) => assert_eq!(v["sid"], "server-sid"),
        _ => panic!("expected Connect"),
    }
}

#[test]
fn sio_parse_disconnect() {
    assert_eq!(socket_io::parse("1").unwrap(), socket_io::Packet::Disconnect);
}

#[test]
fn sio_parse_event_simple() {
    let raw = r#"2["message",{"text":"hi"}]"#;
    match socket_io::parse(raw).unwrap() {
        socket_io::Packet::Event(e) => {
            assert_eq!(e.name, "message");
            assert_eq!(e.data[0]["text"], "hi");
            assert!(e.ack_id.is_none());
        }
        _ => panic!("expected Event"),
    }
}

#[test]
fn sio_parse_event_with_ack() {
    let raw = r#"242["rpc",{"method":"test"}]"#;
    match socket_io::parse(raw).unwrap() {
        socket_io::Packet::Event(e) => {
            assert_eq!(e.name, "rpc");
            assert_eq!(e.ack_id, Some(42));
        }
        _ => panic!("expected Event"),
    }
}

#[test]
fn sio_parse_event_no_args() {
    match socket_io::parse(r#"2["ping"]"#).unwrap() {
        socket_io::Packet::Event(e) => {
            assert_eq!(e.name, "ping");
            assert!(e.data.is_empty());
        }
        _ => panic!("expected Event"),
    }
}

#[test]
fn sio_parse_ack() {
    let raw = r#"321[{"ok":true}]"#;
    match socket_io::parse(raw).unwrap() {
        socket_io::Packet::Ack { id, data } => {
            assert_eq!(id, 21);
            assert_eq!(data[0]["ok"], true);
        }
        _ => panic!("expected Ack"),
    }
}

#[test]
fn sio_parse_connect_error() {
    let raw = r#"4{"message":"auth failed"}"#;
    match socket_io::parse(raw).unwrap() {
        socket_io::Packet::ConnectError(e) => {
            assert_eq!(e.message, "auth failed");
        }
        _ => panic!("expected ConnectError"),
    }
}

#[test]
fn sio_encode_connect_roundtrip() {
    let auth = json!({"token": "abc", "clientType": "machine-scoped"});
    let encoded = socket_io::encode_connect(&auth);
    match socket_io::parse(&encoded).unwrap() {
        socket_io::Packet::Connect(Some(v)) => {
            assert_eq!(v["token"], "abc");
        }
        _ => panic!("expected Connect"),
    }
}

#[test]
fn sio_encode_event_roundtrip() {
    let encoded = socket_io::encode_event("test", &[json!({"key": "val"})]);
    match socket_io::parse(&encoded).unwrap() {
        socket_io::Packet::Event(e) => {
            assert_eq!(e.name, "test");
            assert_eq!(e.data[0]["key"], "val");
        }
        _ => panic!("expected Event"),
    }
}

#[test]
fn sio_encode_event_with_ack_roundtrip() {
    let encoded = socket_io::encode_event_with_ack("rpc", &[json!("arg")], 99);
    match socket_io::parse(&encoded).unwrap() {
        socket_io::Packet::Event(e) => {
            assert_eq!(e.name, "rpc");
            assert_eq!(e.ack_id, Some(99));
        }
        _ => panic!("expected Event"),
    }
}

#[test]
fn sio_encode_ack_roundtrip() {
    let encoded = socket_io::encode_ack(7, &[json!(true)]);
    match socket_io::parse(&encoded).unwrap() {
        socket_io::Packet::Ack { id, data } => {
            assert_eq!(id, 7);
            assert_eq!(data[0], json!(true));
        }
        _ => panic!("expected Ack"),
    }
}

#[test]
fn sio_binary_rejected() {
    assert!(socket_io::parse(r#"51-["bin"]"#).is_err());
}

// =====================
// Full Engine.IO → Socket.IO pipeline
// =====================

#[test]
fn full_pipeline_event() {
    // Simulate: server sends Engine.IO MESSAGE wrapping Socket.IO EVENT
    let sio_event = r#"2["update-session",{"sid":"s1","data":"encrypted"}]"#;
    let eio_msg = format!("4{sio_event}");

    // Parse Engine.IO
    let eio = engine_io::parse(&eio_msg).unwrap();
    let payload = match eio {
        engine_io::Packet::Message(p) => p,
        _ => panic!("expected Message"),
    };

    // Parse Socket.IO
    let sio = socket_io::parse(&payload).unwrap();
    match sio {
        socket_io::Packet::Event(e) => {
            assert_eq!(e.name, "update-session");
            assert_eq!(e.data[0]["sid"], "s1");
        }
        _ => panic!("expected Event"),
    }
}

#[test]
fn full_pipeline_encode_emit() {
    // Client sends: Socket.IO event → Engine.IO message
    let sio = socket_io::encode_event("machine-alive", &[json!({"machineId": "m1", "time": 123})]);
    let eio = engine_io::encode_message(&sio);

    // Should start with "4" (Engine.IO MESSAGE) then "2" (Socket.IO EVENT)
    assert!(eio.starts_with("42["));

    // Verify full roundtrip
    let parsed_eio = engine_io::parse(&eio).unwrap();
    let msg_payload = match parsed_eio {
        engine_io::Packet::Message(p) => p,
        _ => panic!("expected Message"),
    };
    let parsed_sio = socket_io::parse(&msg_payload).unwrap();
    match parsed_sio {
        socket_io::Packet::Event(e) => {
            assert_eq!(e.name, "machine-alive");
            assert_eq!(e.data[0]["machineId"], "m1");
        }
        _ => panic!("expected Event"),
    }
}
