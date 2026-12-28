//! Opt-in application channels over authenticated libp2p connections.
//! Peers never gain a local subscription by sending a network message.
use crate::{Command, P2pError, P2pNode, PeerId, Result};
use libp2p::{
    request_response::{self as rr, OutboundRequestId},
    StreamProtocol,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use tokio::sync::{mpsc, oneshot};

const SERVICE: StreamProtocol = StreamProtocol::new("/spirit/service/1");
const MAX_PAYLOAD: usize = 64 * 1024;
#[derive(Debug, Serialize, Deserialize)]
#[doc(hidden)]
pub struct Frame {
    namespace: String,
    payload: Vec<u8>,
}
pub(crate) type Protocol = rr::cbor::Behaviour<Frame, bool>;
pub(crate) fn protocol() -> Protocol {
    Protocol::with_codec(
        rr::cbor::codec::Codec::default()
            .set_request_size_maximum(144 * 1024)
            .set_response_size_maximum(32),
        [(SERVICE, rr::ProtocolSupport::Full)],
        rr::Config::default()
            .with_request_timeout(Duration::from_secs(15))
            .with_max_concurrent_streams(16),
    )
}
fn valid(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._/".contains(&b))
}

#[derive(Debug)]
pub struct Packet {
    pub from: PeerId,
    pub bytes: Vec<u8>,
}

/// Independent of the messenger's event stream. Send success means that a
/// remote subscriber queued the packet, not that the application processed it.
pub struct Channel {
    namespace: String,
    commands: mpsc::UnboundedSender<Command>,
    incoming: mpsc::Receiver<Packet>,
}
impl P2pNode {
    pub async fn subscribe(&self, namespace: &str) -> Result<Channel> {
        if !valid(namespace) {
            return Err(P2pError::Setup("invalid service namespace".into()));
        }
        let (tx, incoming) = mpsc::channel(32);
        let (done, status) = oneshot::channel();
        self.command(Command::Subscribe {
            namespace: namespace.into(),
            tx,
            done,
        })?;
        status.await.map_err(|_| P2pError::NodeShutDown)??;
        Ok(Channel {
            namespace: namespace.into(),
            commands: self.command_sender(),
            incoming,
        })
    }
}
impl Channel {
    pub async fn recv(&mut self) -> Option<Packet> {
        self.incoming.recv().await
    }
    pub async fn send(&self, to: PeerId, bytes: Vec<u8>) -> Result<()> {
        if bytes.len() > MAX_PAYLOAD {
            return Err(P2pError::Setup("payload exceeds 64 KiB".into()));
        }
        let (done, status) = oneshot::channel();
        self.commands
            .send(Command::SendPacket {
                namespace: self.namespace.clone(),
                to,
                bytes,
                done,
            })
            .map_err(|_| P2pError::NodeShutDown)?;
        status.await.map_err(|_| P2pError::NodeShutDown)?
    }
}

#[derive(Default)]
pub(crate) struct Services {
    ports: HashMap<String, mpsc::Sender<Packet>>,
    sending: HashMap<OutboundRequestId, oneshot::Sender<Result<()>>>,
}
impl Services {
    pub fn subscribe(&mut self, name: String, tx: mpsc::Sender<Packet>) -> Result<()> {
        self.ports.retain(|_, v| !v.is_closed());
        if !valid(&name) || self.ports.len() >= 16 || self.ports.contains_key(&name) {
            return Err(P2pError::Setup("service unavailable".into()));
        }
        self.ports.insert(name, tx);
        Ok(())
    }
    pub fn send(
        &mut self,
        net: &mut Protocol,
        to: PeerId,
        namespace: String,
        payload: Vec<u8>,
        done: oneshot::Sender<Result<()>>,
    ) {
        if !valid(&namespace) || payload.len() > MAX_PAYLOAD || self.sending.len() >= 128 {
            let _ = done.send(Err(P2pError::Setup(
                "service busy or invalid payload".into(),
            )));
            return;
        }
        let id = net.send_request(&to, Frame { namespace, payload });
        self.sending.insert(id, done);
    }
    fn finish(&mut self, id: OutboundRequestId, result: Result<()>) {
        if let Some(done) = self.sending.remove(&id) {
            let _ = done.send(result);
        }
    }
    pub fn handle(
        &mut self,
        net: &mut Protocol,
        event: rr::Event<Frame, bool>,
        limits: &mut Limits,
    ) {
        match event {
            rr::Event::Message {
                peer,
                message:
                    rr::Message::Request {
                        request, channel, ..
                    },
                ..
            } => {
                let ok = request.payload.len() <= MAX_PAYLOAD
                    && valid(&request.namespace)
                    && limits.allow(peer, 1)
                    && self.ports.get(&request.namespace).is_some_and(|tx| {
                        tx.try_send(Packet {
                            from: peer,
                            bytes: request.payload,
                        })
                        .is_ok()
                    });
                let _ = net.send_response(channel, ok);
            }
            rr::Event::Message {
                message:
                    rr::Message::Response {
                        request_id,
                        response,
                    },
                ..
            } => self.finish(
                request_id,
                if response {
                    Ok(())
                } else {
                    Err(P2pError::Setup("service rejected packet".into()))
                },
            ),
            rr::Event::OutboundFailure {
                request_id, error, ..
            } => self.finish(request_id, Err(P2pError::Setup(error.to_string()))),
            _ => {}
        }
    }
}

// Shared admission budget for inbound application requests. Rate limiting by
// identity alone is insufficient, so also charge a global budget.
pub(crate) struct Limits {
    since: Instant,
    per_peer: HashMap<PeerId, u32>,
    total: u32,
}
impl Default for Limits {
    fn default() -> Self {
        Self {
            since: Instant::now(),
            per_peer: HashMap::new(),
            total: 0,
        }
    }
}
impl Limits {
    pub fn allow(&mut self, id: PeerId, cost: u32) -> bool {
        if self.since.elapsed() >= Duration::from_secs(10) {
            *self = Self::default();
        }
        if self.total + cost > 4096 {
            return false;
        }
        let used = self.per_peer.entry(id).or_default();
        if *used + cost > 256 {
            return false;
        }
        *used += cost;
        self.total += cost;
        true
    }
}
#[test]
fn peer_and_global_admission_are_bounded() {
    let mut limits = Limits::default();
    for _ in 0..16 {
        let p = PeerId::random();
        for _ in 0..32 {
            assert!(limits.allow(p, 8));
        }
        assert!(!limits.allow(p, 1));
    }
    assert!(!limits.allow(PeerId::random(), 1));
}
