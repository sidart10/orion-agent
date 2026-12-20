//! Custom Socket.IO v5 client built on tokio-tungstenite.
//!
//! Supports WebSocket-only transport (no HTTP polling fallback).
//! Designed for connecting to Orion Server's relay endpoint.

pub mod engine_io;
pub mod reconnect;
pub mod socket_io;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::stream::SplitSink;
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::net::TcpStream;
use tokio::sync::{broadcast, Mutex, RwLock};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

use reconnect::ReconnectStrategy;

/// Connection lifecycle states.
#[derive(Debug, Clone, PartialEq)]
pub enum ConnectionState {
    Disconnected,
    Connecting,
    EngineConnected {
        sid: String,
        ping_interval: Duration,
        ping_timeout: Duration,
    },
    Connected {
        engine_sid: String,
        socket_sid: String,
    },
    Reconnecting {
        attempt: u32,
    },
    Failed {
        reason: String,
    },
}

/// Events emitted by the Socket.IO client to subscribers.
#[derive(Debug, Clone)]
pub enum ClientEvent {
    /// Connection state changed.
    StateChanged(ConnectionState),
    /// Received a Socket.IO event from the server.
    Event(socket_io::Event),
}

type WsSink = SplitSink<WebSocketStream<MaybeTlsStream<TcpStream>>, WsMessage>;

/// Custom Socket.IO v5 client.
///
/// Each instance manages one WebSocket connection. For dual connections
/// (machine-scoped + session-scoped), create two instances.
pub struct SocketIoClient {
    url: String,
    auth: Value,
    state: Arc<RwLock<ConnectionState>>,
    ws_sink: Arc<Mutex<Option<WsSink>>>,
    ack_counter: AtomicU64,
    pending_acks: Arc<Mutex<HashMap<u64, tokio::sync::oneshot::Sender<Vec<Value>>>>>,
    event_tx: broadcast::Sender<ClientEvent>,
    reconnect: ReconnectStrategy,
    /// Handles for spawned tasks (heartbeat, reader). Dropped on disconnect.
    tasks: Arc<Mutex<Vec<JoinHandle<()>>>>,
    /// Signal to stop all background tasks.
    shutdown_tx: Arc<Mutex<Option<tokio::sync::watch::Sender<bool>>>>,
}

impl SocketIoClient {
    /// Create a new client. Does NOT connect — call `connect()` explicitly.
    pub fn new(url: &str, auth: Value) -> Self {
        let (event_tx, _) = broadcast::channel(256);
        Self {
            url: url.to_string(),
            auth,
            state: Arc::new(RwLock::new(ConnectionState::Disconnected)),
            ws_sink: Arc::new(Mutex::new(None)),
            ack_counter: AtomicU64::new(1),
            pending_acks: Arc::new(Mutex::new(HashMap::new())),
            event_tx,
            reconnect: ReconnectStrategy::default(),
            tasks: Arc::new(Mutex::new(Vec::new())),
            shutdown_tx: Arc::new(Mutex::new(None)),
        }
    }

    /// Set a custom reconnection strategy.
    pub fn with_reconnect(mut self, strategy: ReconnectStrategy) -> Self {
        self.reconnect = strategy;
        self
    }

    /// Subscribe to client events (state changes + incoming Socket.IO events).
    pub fn subscribe(&self) -> broadcast::Receiver<ClientEvent> {
        self.event_tx.subscribe()
    }

    /// Get current connection state.
    pub async fn state(&self) -> ConnectionState {
        self.state.read().await.clone()
    }

    /// Connect to the server. Returns when Socket.IO handshake completes or fails.
    pub async fn connect(&self) -> Result<(), ConnectError> {
        self.set_state(ConnectionState::Connecting).await;

        // Create shutdown signal
        let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
        *self.shutdown_tx.lock().await = Some(shutdown_tx);

        // Ensure URL has EIO=4&transport=websocket query params
        let ws_url = build_ws_url(&self.url)?;

        // Open WebSocket connection
        let (ws_stream, _response) = tokio_tungstenite::connect_async(&ws_url)
            .await
            .map_err(|e| ConnectError::WebSocket(e.to_string()))?;

        let (sink, mut stream) = ws_stream.split();
        *self.ws_sink.lock().await = Some(sink);

        // Step 1: Wait for Engine.IO OPEN packet
        let open = Self::wait_for_open(&mut stream).await?;
        let ping_interval = Duration::from_millis(open.ping_interval);
        let ping_timeout = Duration::from_millis(open.ping_timeout);

        self.set_state(ConnectionState::EngineConnected {
            sid: open.sid.clone(),
            ping_interval,
            ping_timeout,
        })
        .await;

        // Step 2: Send Socket.IO CONNECT with auth
        let connect_packet =
            engine_io::encode_message(&socket_io::encode_connect(&self.auth));
        {
            let mut sink = self.ws_sink.lock().await;
            if let Some(ref mut s) = *sink {
                s.send(WsMessage::Text(connect_packet))
                    .await
                    .map_err(|e| ConnectError::WebSocket(e.to_string()))?;
            }
        }

        // Step 3: Wait for Socket.IO CONNECT response or CONNECT_ERROR
        let socket_sid = Self::wait_for_connect_response(&mut stream).await?;

        self.set_state(ConnectionState::Connected {
            engine_sid: open.sid.clone(),
            socket_sid: socket_sid.clone(),
        })
        .await;

        // Step 4: Spawn background tasks
        let mut tasks = self.tasks.lock().await;

        // Heartbeat responder
        let dead_timer = ping_interval + ping_timeout;
        let heartbeat_handle = self.spawn_heartbeat(dead_timer, shutdown_rx.clone());
        tasks.push(heartbeat_handle);

        // Message reader
        let reader_handle = self.spawn_reader(stream, shutdown_rx);
        tasks.push(reader_handle);

        Ok(())
    }

    /// Emit a Socket.IO event (fire-and-forget).
    pub async fn emit(&self, event: &str, data: &[Value]) -> Result<(), EmitError> {
        let sio_packet = socket_io::encode_event(event, data);
        let eio_packet = engine_io::encode_message(&sio_packet);
        self.send_raw(eio_packet).await
    }

    /// Emit a Socket.IO event and wait for ACK response.
    pub async fn emit_with_ack(
        &self,
        event: &str,
        data: &[Value],
        timeout: Duration,
    ) -> Result<Vec<Value>, EmitError> {
        let ack_id = self.ack_counter.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = tokio::sync::oneshot::channel();

        // Register the pending ACK
        self.pending_acks.lock().await.insert(ack_id, tx);

        // Send the event
        let sio_packet = socket_io::encode_event_with_ack(event, data, ack_id);
        let eio_packet = engine_io::encode_message(&sio_packet);
        self.send_raw(eio_packet).await?;

        // Wait for ACK with timeout
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(data)) => Ok(data),
            Ok(Err(_)) => {
                // Sender dropped (disconnect)
                self.pending_acks.lock().await.remove(&ack_id);
                Err(EmitError::Disconnected)
            }
            Err(_) => {
                // Timeout
                self.pending_acks.lock().await.remove(&ack_id);
                Err(EmitError::AckTimeout)
            }
        }
    }

    /// Graceful disconnect: send Socket.IO DISCONNECT + Engine.IO CLOSE.
    pub async fn disconnect(&self) -> Result<(), EmitError> {
        // Signal all background tasks to stop
        if let Some(tx) = self.shutdown_tx.lock().await.take() {
            let _ = tx.send(true);
        }

        // Send disconnect packets
        let sio_disconnect = engine_io::encode_message(socket_io::encode_disconnect());
        let _ = self.send_raw(sio_disconnect).await;
        let _ = self.send_raw(engine_io::encode_close()).await;

        // Close WebSocket
        if let Some(mut sink) = self.ws_sink.lock().await.take() {
            let _ = sink.close().await;
        }

        // Drain pending ACKs
        let mut acks = self.pending_acks.lock().await;
        for (_, tx) in acks.drain() {
            drop(tx); // Receiver gets RecvError
        }

        // Abort remaining tasks
        let mut tasks = self.tasks.lock().await;
        for handle in tasks.drain(..) {
            handle.abort();
        }

        self.set_state(ConnectionState::Disconnected).await;

        Ok(())
    }

    // --- Internal helpers ---

    async fn set_state(&self, new_state: ConnectionState) {
        *self.state.write().await = new_state.clone();
        let _ = self.event_tx.send(ClientEvent::StateChanged(new_state));
    }

    async fn send_raw(&self, packet: String) -> Result<(), EmitError> {
        let mut sink_guard = self.ws_sink.lock().await;
        let sink = sink_guard.as_mut().ok_or(EmitError::NotConnected)?;
        sink.send(WsMessage::Text(packet))
            .await
            .map_err(|e| EmitError::Send(e.to_string()))
    }

    /// Wait for the Engine.IO OPEN packet.
    async fn wait_for_open(
        stream: &mut futures_util::stream::SplitStream<WebSocketStream<MaybeTlsStream<TcpStream>>>,
    ) -> Result<engine_io::OpenPayload, ConnectError> {
        let timeout = Duration::from_secs(10);
        let msg = tokio::time::timeout(timeout, stream.next())
            .await
            .map_err(|_| ConnectError::Timeout("Engine.IO OPEN"))?
            .ok_or(ConnectError::ConnectionClosed)?
            .map_err(|e| ConnectError::WebSocket(e.to_string()))?;

        let text = match msg {
            WsMessage::Text(t) => t,
            other => {
                return Err(ConnectError::UnexpectedFrame(format!("{:?}", other)));
            }
        };

        let packet = engine_io::parse(&text)
            .map_err(|e| ConnectError::Protocol(format!("Engine.IO parse: {e}")))?;

        match packet {
            engine_io::Packet::Open(payload) => Ok(payload),
            other => Err(ConnectError::Protocol(format!(
                "expected Engine.IO OPEN, got: {:?}",
                other
            ))),
        }
    }

    /// Wait for Socket.IO CONNECT response. Returns the socket SID.
    async fn wait_for_connect_response(
        stream: &mut futures_util::stream::SplitStream<WebSocketStream<MaybeTlsStream<TcpStream>>>,
    ) -> Result<String, ConnectError> {
        let timeout = Duration::from_secs(10);
        let msg = tokio::time::timeout(timeout, stream.next())
            .await
            .map_err(|_| ConnectError::Timeout("Socket.IO CONNECT response"))?
            .ok_or(ConnectError::ConnectionClosed)?
            .map_err(|e| ConnectError::WebSocket(e.to_string()))?;

        let text = match msg {
            WsMessage::Text(t) => t,
            other => {
                return Err(ConnectError::UnexpectedFrame(format!("{:?}", other)));
            }
        };

        // Unwrap Engine.IO MESSAGE
        let eio_packet = engine_io::parse(&text)
            .map_err(|e| ConnectError::Protocol(format!("Engine.IO parse: {e}")))?;

        let sio_payload = match eio_packet {
            engine_io::Packet::Message(payload) => payload,
            other => {
                return Err(ConnectError::Protocol(format!(
                    "expected Engine.IO MESSAGE, got: {:?}",
                    other
                )));
            }
        };

        let sio_packet = socket_io::parse(&sio_payload)
            .map_err(|e| ConnectError::Protocol(format!("Socket.IO parse: {e}")))?;

        match sio_packet {
            socket_io::Packet::Connect(Some(data)) => {
                let sid = data
                    .get("sid")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown")
                    .to_string();
                Ok(sid)
            }
            socket_io::Packet::Connect(None) => Ok("unknown".to_string()),
            socket_io::Packet::ConnectError(err) => {
                Err(ConnectError::AuthFailed(err.message))
            }
            other => Err(ConnectError::Protocol(format!(
                "expected Socket.IO CONNECT, got: {:?}",
                other
            ))),
        }
    }

    /// Spawn the heartbeat task: responds to server PING with PONG.
    fn spawn_heartbeat(
        &self,
        dead_timer_duration: Duration,
        mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
    ) -> JoinHandle<()> {
        let ws_sink = Arc::clone(&self.ws_sink);
        let state = Arc::clone(&self.state);
        let event_tx = self.event_tx.clone();

        tokio::spawn(async move {
            // The dead-connection timer fires if we don't receive a PING within this window.
            // In practice, the reader task handles PING/PONG — this is the safety net.
            let mut dead_timer = tokio::time::interval(dead_timer_duration);
            dead_timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            // Skip the first immediate tick
            dead_timer.tick().await;

            loop {
                tokio::select! {
                    _ = dead_timer.tick() => {
                        // No ping received in time — connection is dead
                        eprintln!("[socket.io] Dead connection detected (no ping in {:?})", dead_timer_duration);
                        let new_state = ConnectionState::Failed {
                            reason: "dead connection (ping timeout)".to_string(),
                        };
                        *state.write().await = new_state.clone();
                        let _ = event_tx.send(ClientEvent::StateChanged(new_state));

                        // Close the sink
                        if let Some(mut sink) = ws_sink.lock().await.take() {
                            let _ = sink.close().await;
                        }
                        break;
                    }
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                }
            }
        })
    }

    /// Spawn the WebSocket reader task. Processes incoming messages.
    fn spawn_reader(
        &self,
        mut stream: futures_util::stream::SplitStream<WebSocketStream<MaybeTlsStream<TcpStream>>>,
        mut shutdown_rx: tokio::sync::watch::Receiver<bool>,
    ) -> JoinHandle<()> {
        let ws_sink = Arc::clone(&self.ws_sink);
        let pending_acks = Arc::clone(&self.pending_acks);
        let event_tx = self.event_tx.clone();
        let state = Arc::clone(&self.state);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    msg = stream.next() => {
                        match msg {
                            Some(Ok(WsMessage::Text(text))) => {
                                Self::handle_text_message(
                                    &text,
                                    &ws_sink,
                                    &pending_acks,
                                    &event_tx,
                                ).await;
                            }
                            Some(Ok(WsMessage::Binary(_))) => {
                                eprintln!("[socket.io] Ignoring binary WebSocket frame");
                            }
                            Some(Ok(WsMessage::Close(_))) => {
                                eprintln!("[socket.io] Server sent WebSocket Close frame");
                                let new_state = ConnectionState::Disconnected;
                                *state.write().await = new_state.clone();
                                let _ = event_tx.send(ClientEvent::StateChanged(new_state));
                                break;
                            }
                            Some(Ok(WsMessage::Ping(data))) => {
                                // WebSocket-level ping (not Engine.IO) — respond with Pong
                                let mut sink_guard = ws_sink.lock().await;
                                if let Some(ref mut sink) = *sink_guard {
                                    let _ = sink.send(WsMessage::Pong(data)).await;
                                }
                            }
                            Some(Ok(_)) => {} // Pong, Frame — ignore
                            Some(Err(e)) => {
                                eprintln!("[socket.io] WebSocket error: {e}");
                                let new_state = ConnectionState::Failed {
                                    reason: format!("WebSocket error: {e}"),
                                };
                                *state.write().await = new_state.clone();
                                let _ = event_tx.send(ClientEvent::StateChanged(new_state));
                                break;
                            }
                            None => {
                                // Stream ended
                                let new_state = ConnectionState::Disconnected;
                                *state.write().await = new_state.clone();
                                let _ = event_tx.send(ClientEvent::StateChanged(new_state));
                                break;
                            }
                        }
                    }
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                }
            }
        })
    }

    /// Handle a text WebSocket message (Engine.IO packet).
    async fn handle_text_message(
        text: &str,
        ws_sink: &Arc<Mutex<Option<WsSink>>>,
        pending_acks: &Arc<Mutex<HashMap<u64, tokio::sync::oneshot::Sender<Vec<Value>>>>>,
        event_tx: &broadcast::Sender<ClientEvent>,
    ) {
        let eio_packet = match engine_io::parse(text) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("[socket.io] Engine.IO parse error: {e}");
                return;
            }
        };

        match eio_packet {
            engine_io::Packet::Ping(probe) => {
                // Respond with PONG
                let pong = engine_io::encode_pong(probe.as_deref());
                let mut sink_guard = ws_sink.lock().await;
                if let Some(ref mut sink) = *sink_guard {
                    let _ = sink.send(WsMessage::Text(pong)).await;
                }
            }
            engine_io::Packet::Close => {
                eprintln!("[socket.io] Server sent Engine.IO CLOSE");
            }
            engine_io::Packet::Message(payload) => {
                Self::handle_sio_message(&payload, pending_acks, event_tx).await;
            }
            engine_io::Packet::Open(_) => {
                eprintln!("[socket.io] Unexpected Engine.IO OPEN after handshake");
            }
            engine_io::Packet::Pong(_) => {
                // Shouldn't happen (server doesn't send PONG), but harmless
            }
        }
    }

    /// Handle a Socket.IO packet extracted from an Engine.IO MESSAGE.
    async fn handle_sio_message(
        payload: &str,
        pending_acks: &Arc<Mutex<HashMap<u64, tokio::sync::oneshot::Sender<Vec<Value>>>>>,
        event_tx: &broadcast::Sender<ClientEvent>,
    ) {
        let sio_packet = match socket_io::parse(payload) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("[socket.io] Socket.IO parse error: {e}");
                return;
            }
        };

        match sio_packet {
            socket_io::Packet::Event(event) => {
                // If the event has an ack_id, the server is requesting an ACK from us.
                // For now we emit the event and let the caller decide.
                let _ = event_tx.send(ClientEvent::Event(event));
            }
            socket_io::Packet::Ack { id, data } => {
                // Resolve a pending ACK
                let mut acks = pending_acks.lock().await;
                if let Some(tx) = acks.remove(&id) {
                    let _ = tx.send(data);
                }
            }
            socket_io::Packet::Disconnect => {
                eprintln!("[socket.io] Server sent Socket.IO DISCONNECT");
            }
            socket_io::Packet::ConnectError(err) => {
                eprintln!("[socket.io] Connect error: {}", err.message);
            }
            socket_io::Packet::Connect(_) => {
                // Unexpected re-connect after handshake
            }
        }
    }
}

/// Build the WebSocket URL with required Engine.IO query parameters.
fn build_ws_url(base_url: &str) -> Result<String, ConnectError> {
    let mut url = url::Url::parse(base_url)
        .map_err(|e| ConnectError::InvalidUrl(e.to_string()))?;

    // Ensure WebSocket scheme
    match url.scheme() {
        "http" => url.set_scheme("ws").unwrap(),
        "https" => url.set_scheme("wss").unwrap(),
        "ws" | "wss" => {} // already correct
        other => {
            return Err(ConnectError::InvalidUrl(format!(
                "unsupported scheme: {other}"
            )));
        }
    }

    // Add EIO=4 and transport=websocket if not present
    {
        let has_eio = url.query_pairs().any(|(k, _)| k == "EIO");
        let has_transport = url.query_pairs().any(|(k, _)| k == "transport");

        if !has_eio {
            url.query_pairs_mut().append_pair("EIO", "4");
        }
        if !has_transport {
            url.query_pairs_mut()
                .append_pair("transport", "websocket");
        }
    }

    Ok(url.to_string())
}

#[derive(Debug, thiserror::Error)]
pub enum ConnectError {
    #[error("invalid URL: {0}")]
    InvalidUrl(String),
    #[error("WebSocket error: {0}")]
    WebSocket(String),
    #[error("connection closed before {0}")]
    Timeout(&'static str),
    #[error("connection closed unexpectedly")]
    ConnectionClosed,
    #[error("unexpected WebSocket frame: {0}")]
    UnexpectedFrame(String),
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("authentication failed: {0}")]
    AuthFailed(String),
}

#[derive(Debug, thiserror::Error)]
pub enum EmitError {
    #[error("not connected")]
    NotConnected,
    #[error("send error: {0}")]
    Send(String),
    #[error("disconnected while waiting for ACK")]
    Disconnected,
    #[error("ACK response timed out")]
    AckTimeout,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn build_ws_url_adds_params() {
        let url = build_ws_url("https://example.com/v1/updates/").unwrap();
        assert!(url.contains("EIO=4"));
        assert!(url.contains("transport=websocket"));
        assert!(url.starts_with("wss://"));
    }

    #[test]
    fn build_ws_url_preserves_existing_params() {
        let url = build_ws_url("wss://example.com/v1/updates/?EIO=4&transport=websocket").unwrap();
        // Should not duplicate
        assert_eq!(url.matches("EIO=4").count(), 1);
        assert_eq!(url.matches("transport=websocket").count(), 1);
    }

    #[test]
    fn build_ws_url_upgrades_http() {
        let url = build_ws_url("http://localhost:3005/v1/updates/").unwrap();
        assert!(url.starts_with("ws://"));
    }

    #[test]
    fn build_ws_url_invalid() {
        assert!(build_ws_url("not-a-url").is_err());
    }
}
