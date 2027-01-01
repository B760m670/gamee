//! Optional rendezvous over request/response HTTP. The application owns HTTPS
//! and foreground scheduling. A pipe only carries the same multistream, Noise
//! and Yamux bytes as TCP. It is never a trusted directory or a persisted pin.
use crate::{Multiaddr, NetworkControl, P2pError, PeerId, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use libp2p::{
    core::transport::{DialOpts, ListenerId, TransportError, TransportEvent},
    identity::Keypair,
    multiaddr::Protocol,
    Transport,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    future::{ready, Ready},
    io,
    pin::Pin,
    sync::{Arc, Mutex, OnceLock},
    task::{Context, Poll},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::io::{AsyncRead, AsyncWrite, DuplexStream, ReadBuf};
use tokio_util::compat::{Compat, TokioAsyncReadCompatExt};

const CHUNK: usize = 32 * 1024;
const ROOMS: usize = 3;
const BAD: &str = "invalid link response";
fn invalid() -> P2pError {
    P2pError::Setup(BAD.into())
}
fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}
fn tag(s: &str) -> String {
    hex(&Sha256::digest(format!("/spiritchat/online/1/name/{s}")))
}
fn key_bytes(p: PeerId) -> Option<[u8; 32]> {
    if p.as_ref().code() != 0 {
        return None;
    }
    Some(
        libp2p::identity::PublicKey::try_decode_protobuf(p.as_ref().digest())
            .ok()?
            .try_into_ed25519()
            .ok()?
            .to_bytes(),
    )
}
fn valid_hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}
fn peer(s: &str) -> Result<PeerId> {
    if !valid_hex(s, 64) {
        return Err(invalid());
    }
    let mut key = [0; 32];
    for (i, k) in key.iter_mut().enumerate() {
        *k = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).map_err(|_| invalid())?;
    }
    crate::peer_id_from_public_key(&key)
}

#[derive(Deserialize)]
struct Response {
    rooms: Vec<Frame>,
}
#[derive(Deserialize)]
struct Frame {
    id: String,
    peer: String,
    n: u32,
    ack: u32,
    data: String,
}

struct Pipe {
    remote: PeerId,
    // Single-use capability. No memory listener or network-supplied address.
    port: u64,
    socket: Option<DuplexStream>,
    issued: bool,
    stream: DuplexStream,
    sent: u32,
    saved: String,
    received: u32,
    offset: usize,
}
impl Pipe {
    fn new(remote: PeerId) -> Self {
        let (socket, stream) = tokio::io::duplex(4 * CHUNK);
        Self {
            remote,
            port: rand::random(),
            socket: Some(socket),
            issued: false,
            stream,
            sent: 0,
            saved: String::new(),
            received: 0,
            offset: 0,
        }
    }
    // No async wait under a lock. Polling the same slot again preserves
    // the unacknowledged bytes even after a lost response or a full reader.
    fn pump(&mut self, id: &str, frame: Option<&Frame>) -> Result<Value> {
        let cx = &mut Context::from_waker(futures::task::noop_waker_ref());
        if let Some(f) = frame {
            if f.ack > self.sent || f.n > self.received.saturating_add(1) {
                return Err(invalid());
            }
            if f.ack == self.sent {
                self.saved.clear()
            }
            if f.n > self.received {
                let bytes = B64.decode(&f.data).map_err(|_| invalid())?;
                if bytes.is_empty() || bytes.len() > CHUNK || self.offset >= bytes.len() {
                    return Err(invalid());
                }
                match Pin::new(&mut self.stream).poll_write(cx, &bytes[self.offset..]) {
                    Poll::Ready(Ok(n)) if n > 0 => {
                        self.offset += n;
                        if self.offset == bytes.len() {
                            self.received = f.n;
                            self.offset = 0;
                        }
                    }
                    Poll::Pending => (),
                    _ => return Err(invalid()),
                }
            }
        }
        if self.saved.is_empty() {
            let mut buf = vec![0; CHUNK];
            let mut read = ReadBuf::new(&mut buf);
            match Pin::new(&mut self.stream).poll_read(cx, &mut read) {
                Poll::Ready(Ok(())) if !read.filled().is_empty() => {
                    self.saved = B64.encode(read.filled());
                    self.sent = self.sent.checked_add(1).ok_or_else(invalid)?;
                }
                Poll::Pending => (),
                _ => return Err(invalid()),
            }
        }
        Ok(json!({"id":id,"n":self.sent,"ack":self.received,"data":self.saved}))
    }
}

#[derive(Default)]
struct State {
    enabled: bool,
    token: String,
    alias: String,
    search: String,
    direct: Option<(PeerId, Instant)>,
    pipes: HashMap<String, Pipe>,
    close: Vec<String>,
}
#[derive(Default)]
pub(crate) struct Link {
    signer: OnceLock<Keypair>,
    state: Mutex<State>,
    pub wake: tokio::sync::Notify,
}
impl Link {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn transport(self: &Arc<Self>, key: &Keypair) -> Wire {
        self.signer.get_or_init(|| key.clone());
        Wire(self.clone())
    }
    pub fn update(&self, enabled: bool, owned: Option<&str>, query: Option<&str>) {
        let mut s = self.state();
        if !enabled {
            *s = State::default();
            return;
        }
        s.enabled = true;
        s.alias = owned.map(tag).unwrap_or_default();
        s.search = query.map(|n| format!("n:{}", tag(n))).unwrap_or_default();
    }
    pub fn target(&self, p: PeerId) {
        let mut s = self.state();
        if s.enabled && s.direct.is_none_or(|(id, _)| id != p) {
            s.direct = Some((p, Instant::now()))
        }
    }
    pub fn connected(&self, p: PeerId) {
        let mut s = self.state();
        if s.direct.is_some_and(|(id, _)| id == p) {
            s.direct = None
        }
    }
    pub fn outgoing(&self) -> Vec<(PeerId, u64)> {
        self.state()
            .pipes
            .values_mut()
            .filter(|p| !p.issued)
            .map(|p| {
                p.issued = true;
                (p.remote, p.port)
            })
            .collect()
    }
    pub fn discard(&self, port: u64) {
        let mut s = self.state();
        if let Some(id) = s
            .pipes
            .iter()
            .find(|(_, p)| p.port == port)
            .map(|(id, _)| id.clone())
        {
            s.pipes.remove(&id);
            if s.close.len() < ROOMS {
                s.close.push(id);
            }
        }
    }
}

impl NetworkControl {
    /// Pass the last HTTPS response, or an empty string initially/after a
    /// timeout. Only a caller that explicitly opts in should run this pump.
    /// Returned authentication data is transient. Never log it or persist it.
    pub fn link_exchange(&self, response: &str, stop: bool) -> Result<String> {
        if response.len() > 140000 {
            return Err(invalid());
        }
        let link = &self.link;
        let mut s = link.state();
        if !s.enabled || !self.bootstrap().is_empty() {
            s.pipes.clear();
            s.token.clear();
            s.close.clear();
            return Ok(String::new());
        }
        if s.token.is_empty() {
            if stop {
                return Ok(String::new());
            }
            s.token = hex(&rand::random::<[u8; 32]>());
        }
        let mut incoming = HashMap::new();
        if !response.is_empty() && !stop {
            let r: Response = serde_json::from_str(response).map_err(|_| invalid())?;
            if r.rooms.len() > ROOMS {
                return Err(invalid());
            }
            for frame in r.rooms {
                if !valid_hex(&frame.id, 32)
                    || !valid_hex(&frame.peer, 64)
                    || frame.data.len() > 43692
                    || incoming.contains_key(&frame.id)
                {
                    return Err(invalid());
                }
                incoming.insert(frame.id.clone(), frame);
            }
            s.pipes.retain(|id, _| incoming.contains_key(id));
            s.close.retain(|id| incoming.contains_key(id));
            for (id, f) in &incoming {
                let p = peer(&f.peer)?;
                if p == self.local || s.pipes.get(id).is_some_and(|pipe| pipe.remote != p) {
                    return Err(invalid());
                }
                if !s.close.contains(id) && !s.pipes.contains_key(id) {
                    if s.pipes.values().any(|v| v.remote == p) {
                        s.close.push(id.clone());
                        continue;
                    }
                    s.pipes.insert(id.clone(), Pipe::new(p));
                    link.wake.notify_one();
                }
            }
        }
        let mut frames = vec![];
        let mut closed = vec![];
        if !stop {
            s.pipes.retain(|id, p| match p.pump(id, incoming.get(id)) {
                Ok(f) => {
                    frames.push(f);
                    true
                }
                Err(_) => {
                    closed.push(id.clone());
                    false
                }
            });
            s.close.extend(closed);
        }
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| invalid())?
            .as_secs();
        let challenge = format!(
            "spirit-link-v1\n{stamp}\n{}",
            hex(&Sha256::digest(s.token.as_bytes()))
        );
        let sig = link
            .signer
            .get()
            .ok_or_else(invalid)?
            .sign(challenge.as_bytes())
            .map_err(|_| invalid())?;
        let mut want = s.search.clone();
        if let Some((p, at)) = s.direct {
            if at.elapsed() > Duration::from_secs(60) {
                s.direct = None
            } else if at.elapsed() >= Duration::from_secs(2)
                && !s.pipes.values().any(|r| r.remote == p)
            {
                if let Some(k) = key_bytes(p) {
                    want = format!("p:{}", hex(&k))
                }
            }
        }
        let body=json!({"peer":hex(&key_bytes(self.local).ok_or_else(invalid)?),"token":s.token,"stamp":stamp,"proof":hex(&sig),
            "tag":s.alias,"want":want,"frames":frames,"close":s.close,"bye":stop}).to_string();
        if stop {
            s.token.clear();
            s.pipes.clear();
            s.close.clear();
            s.direct = None;
        }
        Ok(body)
    }
}

/// Accept only one pending, locally issued socket for this PeerId. Both
/// sides dial; the larger key uses libp2p's listener role for Noise/Yamux.
pub(crate) struct Wire(Arc<Link>);
impl Transport for Wire {
    type Output = Compat<DuplexStream>;
    type Error = io::Error;
    type Dial = Ready<io::Result<Self::Output>>;
    type ListenerUpgrade = Self::Dial;
    fn listen_on(
        &mut self,
        _: ListenerId,
        a: Multiaddr,
    ) -> std::result::Result<(), TransportError<Self::Error>> {
        Err(TransportError::MultiaddrNotSupported(a))
    }
    fn remove_listener(&mut self, _: ListenerId) -> bool {
        false
    }
    fn dial(
        &mut self,
        a: Multiaddr,
        _: DialOpts,
    ) -> std::result::Result<Self::Dial, TransportError<Self::Error>> {
        if let (Some(Protocol::Memory(port)), Some(Protocol::P2p(id)), None) =
            (a.iter().next(), a.iter().nth(1), a.iter().nth(2))
        {
            let mut s = self.0.state();
            if let Some(socket) = s
                .pipes
                .values_mut()
                .find(|p| p.port == port && p.remote == id && p.issued)
                .and_then(|p| p.socket.take())
            {
                return Ok(ready(Ok(socket.compat())));
            }
        }
        Err(TransportError::MultiaddrNotSupported(a))
    }
    fn poll(
        self: Pin<&mut Self>,
        _: &mut Context<'_>,
    ) -> Poll<TransportEvent<Self::ListenerUpgrade, Self::Error>> {
        Poll::Pending
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn lost_post_replays_bytes_without_repeating_delivery() {
        let mut pipe = Pipe::new(PeerId::random());
        let mut other = pipe.socket.take().unwrap();
        other.write_all(b"request").await.unwrap();
        let frame = Frame {
            id: String::new(),
            peer: String::new(),
            n: 1,
            ack: 0,
            data: B64.encode("answer"),
        };
        let first = pipe.pump("test", Some(&frame)).unwrap();
        assert_eq!(first["ack"], 1);
        assert_eq!(first["n"], 1);
        assert_eq!(first["data"], B64.encode("request"));
        assert_eq!(first, pipe.pump("test", None).unwrap());
        assert_eq!(first, pipe.pump("test", Some(&frame)).unwrap());
        let mut buf = [0; 16];
        assert_eq!(other.read(&mut buf).await.unwrap(), 6);
        assert_eq!(&buf[..6], b"answer");
        assert!(pipe.pump("test", Some(&Frame { n: 3, ..frame })).is_err());
    }

    #[test]
    fn confirm_key_target_and_ignore_untrusted_input() {
        let local = crate::identity::keypair_from_seed(&[5; 32]).unwrap();
        let remote = crate::identity::peer_id_from_seed(&[6; 32]).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let net = crate::bootstrap::Peers::open(
            local.public().to_peer_id(),
            &dir.path().join("ledger.redb"),
            vec![],
        )
        .unwrap()
        .control;
        net.link.transport(&local);
        net.link.update(true, None, None);
        net.link.target(remote);
        net.link.state().direct.as_mut().unwrap().1 -= Duration::from_secs(3);
        let body: Value = serde_json::from_str(&net.link_exchange("", false).unwrap()).unwrap();
        assert_eq!(
            body["want"],
            format!("p:{}", hex(&key_bytes(remote).unwrap()))
        );
        assert!(net.link_exchange(&"x".repeat(140001), false).is_err());
        assert!(net.link_exchange(r#"{"rooms":[0,0,0,0]}"#, false).is_err());
        net.link.connected(remote);
        assert!(!net.link_exchange("", false).unwrap().contains("p:"));
        net.link.update(false, None, None);
        assert!(net.link_exchange("", false).unwrap().is_empty());
    }
}
