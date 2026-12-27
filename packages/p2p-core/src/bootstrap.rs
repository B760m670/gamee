//! Independent transport configuration. Does not depend on the ledger,
//! a mailbox, user names or a mobile runtime.
use crate::{Multiaddr, P2pError, PeerId, Result};
use libp2p::multiaddr::Protocol;
use rand::{seq::SliceRandom, Rng};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const MAX_PINS: usize = 32;
const MAX_KNOWN: usize = 128;
const MAX_BYTES: u64 = 128 * 1024;
const TTL: u64 = 30 * 86400;

#[derive(Clone, Debug)]
pub struct NetworkConfig {
    /// Additional startup-only addresses. Persisted pins are merged with these.
    pub bootstrap: Vec<Multiaddr>,
    pub listen_port: Option<u16>,
    pub serve_circuits: bool,
    pub mdns: bool,
}
impl Default for NetworkConfig {
    fn default() -> Self {
        Self {
            bootstrap: Vec::new(),
            listen_port: None,
            serve_circuits: false,
            mdns: true,
        }
    }
}

/// Kept for old callers. No third-party addresses are compiled into the node.
pub fn public_dht_bootstrap_addresses() -> Vec<Multiaddr> {
    Vec::new()
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(crate) fn direct(addr: &Multiaddr, manual: bool) -> Option<PeerId> {
    if addr.len() > 384 {
        return None;
    }
    let mut parts = addr.iter();
    match parts.next()? {
        Protocol::Ip4(ip)
            if !ip.is_unspecified()
                && !ip.is_multicast()
                && !ip.is_broadcast()
                && !ip.is_link_local() => {}
        Protocol::Ip6(ip)
            if !ip.is_unspecified()
                && !ip.is_multicast()
                && ip.segments()[0] & 0xffc0 != 0xfe80 => {}
        Protocol::Dns(name) | Protocol::Dns4(name) | Protocol::Dns6(name)
            if manual
                && !name.is_empty()
                && name.len() <= 253
                && name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-') => {}
        _ => return None,
    }
    match parts.next()? {
        Protocol::Tcp(1..=65535) => {}
        Protocol::Udp(1..=65535) if parts.next()? == Protocol::QuicV1 => {}
        _ => return None,
    }
    match parts.next()? {
        Protocol::P2p(peer) if parts.next().is_none() => Some(peer),
        _ => None,
    }
}

fn prefix(a: &Multiaddr) -> Vec<u8> {
    match a.iter().next() {
        Some(Protocol::Ip4(i)) => i.octets()[..3].to_vec(),
        Some(Protocol::Ip6(i)) => i.octets()[..6].to_vec(),
        _ => vec![],
    }
}
fn pins(local: PeerId, entries: Vec<Multiaddr>) -> Result<Vec<Multiaddr>> {
    if entries.len() > MAX_PINS {
        return Err(P2pError::Setup("too many bootstrap addresses".into()));
    }
    let mut out = Vec::new();
    for a in entries {
        if !direct(&a, true).is_some_and(|id| id != local) {
            return Err(P2pError::Setup(
                "expected a direct TCP or QUIC address with a different /p2p/PeerId".into(),
            ));
        }
        if !out.contains(&a) {
            out.push(a);
        }
    }
    Ok(out)
}
fn read(path: &Path) -> std::io::Result<String> {
    let mut text = String::new();
    match fs::File::open(path) {
        Ok(f) => {
            f.take(MAX_BYTES + 1).read_to_string(&mut text)?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e),
    }
    if text.len() as u64 > MAX_BYTES {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    Ok(text)
}
fn write(path: &Path, data: &str) -> std::io::Result<()> {
    let temp = path.with_extension(format!("{}.tmp", rand::random::<u64>()));
    let mut opts = OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts.open(&temp)?;
    let result = (|| {
        file.write_all(data.as_bytes())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result
}

#[derive(Clone)]
pub struct NetworkControl {
    local: PeerId,
    file: PathBuf,
    manual: Arc<Mutex<Vec<Multiaddr>>>,
}
impl NetworkControl {
    pub fn bootstrap(&self) -> Vec<Multiaddr> {
        self.manual
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
    /// Commit the complete, validated list before making it visible to the swarm.
    pub fn set_bootstrap(&self, entries: Vec<Multiaddr>) -> Result<()> {
        let entries = pins(self.local, entries)?;
        let text: String = entries.iter().map(|a| format!("{a}\n")).collect();
        let mut guard = self.manual.lock().unwrap_or_else(|e| e.into_inner());
        write(&self.file, &text).map_err(|e| P2pError::Setup(e.to_string()))?;
        *guard = entries;
        Ok(())
    }
}

struct Retry {
    next: Instant,
    failures: u8,
}

pub(crate) struct Peers {
    pub control: NetworkControl,
    startup: Vec<Multiaddr>,
    seen: Vec<(u64, Multiaddr)>,
    retry: HashMap<Multiaddr, Retry>,
    dirty: bool,
    flush_at: Instant,
    file: PathBuf,
}
impl Peers {
    pub fn open(local: PeerId, db: &Path, startup: Vec<Multiaddr>) -> Result<Self> {
        let file = db.with_extension("bootstrap");
        let text = read(&file).map_err(|e| P2pError::Setup(e.to_string()))?;
        let entries: Vec<Multiaddr> = text
            .lines()
            .filter(|s| !s.trim().is_empty())
            .map(|s| {
                s.trim()
                    .parse()
                    .map_err(|_| P2pError::Setup("invalid bootstrap file".into()))
            })
            .collect::<Result<_>>()?;
        let mut peers = Self {
            control: NetworkControl {
                local,
                file,
                manual: Arc::new(Mutex::new(pins(local, entries)?)),
            },
            startup: pins(local, startup)?,
            file: db.with_extension("peers"),
            seen: vec![],
            retry: HashMap::new(),
            dirty: false,
            flush_at: Instant::now(),
        };
        // A corrupt cache is disposable. Invalid explicit pins must be reported.
        let text = read(&peers.file).unwrap_or_default();
        for line in text.lines().take(MAX_KNOWN) {
            if let Some((time, addr)) = line.split_once(' ') {
                if let (Ok(time), Ok(addr)) = (time.parse::<u64>(), addr.parse::<Multiaddr>()) {
                    if time <= now() && now().saturating_sub(time) < TTL {
                        peers.insert(time, addr);
                    }
                }
            }
        }
        peers.dirty = false;
        Ok(peers)
    }
    fn insert(&mut self, time: u64, addr: Multiaddr) {
        let Some(peer) = direct(&addr, false) else {
            return;
        };
        if peer == self.control.local {
            return;
        }
        if let Some((stamp, _)) = self.seen.iter_mut().find(|(_, a)| a == &addr) {
            if time.saturating_sub(*stamp) >= 3600 {
                *stamp = time;
                self.dirty = true;
            }
            return;
        }
        let network = prefix(&addr);
        for (limit, same_peer) in [(2, true), (8, false), (MAX_KNOWN, false)] {
            let mut matches: Vec<_> = self
                .seen
                .iter()
                .enumerate()
                .filter(|(_, (_, a))| {
                    if same_peer {
                        direct(a, false) == Some(peer)
                    } else {
                        limit == MAX_KNOWN || prefix(a) == network
                    }
                })
                .map(|(i, (t, _))| (*t, i))
                .collect();
            if matches.len() >= limit {
                matches.sort_unstable();
                self.seen.remove(matches[0].1);
            }
        }
        self.seen.push((time, addr));
        self.dirty = true;
    }
    /// Only promote the endpoint of a successful outbound authenticated
    /// connection, after Identify has confirmed support for our DHT.
    pub fn confirmed(&mut self, peer: PeerId, addr: Multiaddr) {
        let Ok(addr) = addr.with_p2p(peer) else {
            return;
        };
        self.retry.remove(&addr);
        self.insert(now(), addr);
        if self.flush_at <= Instant::now() {
            self.flush();
        }
    }
    pub fn flush(&mut self) {
        if self.dirty {
            let data: String = self
                .seen
                .iter()
                .map(|(t, a)| format!("{t} {a}\n"))
                .collect();
            match write(&self.file, &data) {
                Ok(()) => self.dirty = false,
                Err(err) => eprintln!("Could not persist peer cache: {err}"),
            }
            self.flush_at = Instant::now() + Duration::from_secs(5);
        }
    }
    pub fn due(
        &mut self,
        connected: &HashSet<PeerId>,
        outbound: usize,
    ) -> Vec<(PeerId, Multiaddr)> {
        if self.flush_at <= Instant::now() {
            self.flush();
        }
        let mut addresses = self.control.bootstrap();
        addresses.extend(self.startup.clone());
        let mut learned: Vec<_> = self
            .seen
            .iter()
            .filter(|(time, _)| now().saturating_sub(*time) < TTL)
            .map(|(_, a)| a.clone())
            .collect();
        let mut rng = rand::thread_rng();
        addresses.shuffle(&mut rng);
        learned.shuffle(&mut rng);
        let explicit = addresses.len();
        addresses.extend(learned);
        self.retry.retain(|a, _| addresses.contains(a));
        let mut result = vec![];
        let mut unique = HashSet::new();
        for (i, addr) in addresses.into_iter().enumerate() {
            // Inbound traffic cannot use up our budget for seeking diverse
            // neighbours. Always try explicit pins, including during churn.
            if i >= explicit && outbound + result.len() >= 16 {
                break;
            }
            let Some(peer) = direct(&addr, true) else {
                continue;
            };
            if connected.contains(&peer) || unique.contains(&peer) {
                continue;
            }
            let r = self.retry.entry(addr.clone()).or_insert(Retry {
                next: Instant::now(),
                failures: 0,
            });
            if r.next > Instant::now() {
                continue;
            }
            let wait = 2u64 << r.failures.min(7);
            r.next =
                Instant::now() + Duration::from_millis(rng.gen_range(wait * 750..=wait * 1250));
            r.failures = r.failures.saturating_add(1);
            unique.insert(peer);
            result.push((peer, addr));
            if result.len() >= 4 {
                break;
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn diversity_caps_and_pins_survive_cache_churn() {
        let dir = tempfile::tempdir().unwrap();
        let ledger = dir.path().join("ledger.redb");
        let mut peers = Peers::open(PeerId::random(), &ledger, vec![]).unwrap();
        let pin = PeerId::random();
        peers
            .control
            .set_bootstrap(vec![format!("/ip4/192.0.2.1/tcp/1234/p2p/{pin}")
                .parse()
                .unwrap()])
            .unwrap();
        let peer = PeerId::random();
        for n in 1..=20 {
            peers.confirmed(peer, format!("/ip4/192.0.2.2/tcp/{n}").parse().unwrap());
        }
        assert_eq!(peers.seen.len(), 2);
        for n in 1..=20 {
            peers.confirmed(
                PeerId::random(),
                format!("/ip4/192.0.2.{n}/tcp/1234").parse().unwrap(),
            );
        }
        assert_eq!(peers.seen.len(), 8);
        assert_eq!(
            peers.due(&HashSet::new(), 16),
            vec![(pin, peers.control.bootstrap()[0].clone())]
        );
        assert!(peers.due(&HashSet::new(), 16).is_empty());
        assert_eq!(peers.due(&HashSet::new(), 0).len(), 4);
    }
}
