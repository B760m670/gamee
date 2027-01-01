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
    let numeric = matches!(
        addr.iter().next(),
        Some(Protocol::Ip4(_) | Protocol::Ip6(_))
    );
    match parts.next()? {
        Protocol::Tcp(1..=65535) => {
            if numeric && matches!(addr.iter().nth(2), Some(Protocol::Wss(p)) if p == "/") {
                parts.next();
            }
        }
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
                "expected a direct TCP, QUIC or IP-based WSS address with a different /p2p/PeerId"
                    .into(),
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

// Pure data. Reading the release list never requires an HTTP/DNS lookup.
const BUNDLED: &str = include_str!("../operator-seeds.txt");
const MAX_CANDIDATES: usize = 16;

#[derive(Default)]
struct Discovery {
    lan: Vec<(Instant, Multiaddr)>,
    release: Vec<Multiaddr>,
    directory: Option<(Instant, Vec<Multiaddr>)>,
}

// Internet rosters must not direct a phone toward its own LAN or arbitrary
// DNS targets. The sole privileged port exception is TLS WebSocket on 443.
fn public_endpoint(addr: &Multiaddr) -> bool {
    let mut parts = addr.iter();
    let ip_ok = match parts.next() {
        Some(Protocol::Ip4(ip)) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && a != 0
                && a < 224
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 198 && (b == 18 || b == 19))
                && !(a == 192 && ((b == 0 && c == 0) || (b == 88 && c == 99)))
        }
        Some(Protocol::Ip6(ip)) => {
            let [a, b, ..] = ip.segments();
            (0x2000..=0x3fff).contains(&a)
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8))
                && a != 0x2002
                && !(a == 0x3fff && b < 0x1000)
        }
        _ => false,
    };
    ip_ok
        && match parts.next() {
            Some(Protocol::Tcp(1024..) | Protocol::Udp(1024..)) => true,
            Some(Protocol::Tcp(443)) => matches!(parts.next(), Some(Protocol::Wss(p)) if p == "/"),
            _ => false,
        }
}

fn roster(local: PeerId, text: &str) -> Result<Vec<Multiaddr>> {
    let invalid = || P2pError::Setup("invalid public operator list".into());
    if !text.is_ascii() || text.len() > 8192 {
        return Err(invalid());
    }
    let mut peers = Vec::new();
    let mut networks = HashMap::new();
    let mut identities = HashMap::new();
    for line in text
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('#'))
    {
        if line.len() > 384 {
            return Err(invalid());
        }
        let addr: Multiaddr = line.parse().map_err(|_| invalid())?;
        let id = direct(&addr, false).ok_or_else(invalid)?;
        if !public_endpoint(&addr) || addr.to_string() != line {
            return Err(invalid());
        }
        if id == local || peers.contains(&addr) {
            continue;
        }
        let subnet = networks.entry(prefix(&addr)).or_insert(0);
        let count = identities.entry(id).or_insert(0);
        if peers.len() >= MAX_CANDIDATES || *subnet >= 4 || *count >= 3 {
            return Err(invalid());
        }
        *subnet += 1;
        *count += 1;
        peers.push(addr);
    }
    Ok(peers)
}

#[derive(Clone)]
pub struct NetworkControl {
    pub(crate) link: Arc<crate::link::Link>,
    pub(crate) local: PeerId,
    file: PathBuf,
    manual: Arc<Mutex<Vec<Multiaddr>>>,
    discovery: Arc<Mutex<Discovery>>,
    pub(crate) volunteer: Arc<Mutex<crate::VolunteerStatus>>,
    pub(crate) relay_changed: Arc<tokio::sync::Notify>,
}
impl NetworkControl {
    pub fn volunteer_status(&self) -> crate::VolunteerStatus {
        *self.volunteer.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Consent belongs to this local identity only. Persist before enabling.
    /// On a write failure the existing state stays visible to the caller.
    pub fn set_volunteer_relay(&self, enabled: bool) -> Result<()> {
        let mut status = self.volunteer.lock().unwrap_or_else(|e| e.into_inner());
        if status.requested == enabled {
            return Ok(());
        }
        let path = self.file.with_extension("volunteer");
        if enabled {
            write(&path, &format!("relay-v1 {}\n", self.local))
                .map_err(|e| P2pError::Setup(e.to_string()))?;
        } else if let Err(err) = fs::remove_file(path) {
            if err.kind() != std::io::ErrorKind::NotFound {
                return Err(P2pError::Setup(err.to_string()));
            }
        }
        status.requested = enabled;
        self.relay_changed.notify_one();
        Ok(())
    }

    /// A DNS-SD result is a short-lived dial hint. Never use a TXT-provided
    /// address or promote one to storage before transport + Identify.
    pub fn observe_lan_peer(&self, addr: Multiaddr) -> Result<()> {
        let mut parts = addr.iter();
        let private = match parts.next() {
            Some(Protocol::Ip4(ip)) => ip.is_private() && !matches!(ip.octets()[3], 0 | 255),
            Some(Protocol::Ip6(ip)) => ip.segments()[0] & 0xfe00 == 0xfc00,
            _ => false,
        };
        if !private
            || !matches!(parts.next(), Some(Protocol::Tcp(1024..)))
            || !matches!(parts.next(), Some(Protocol::P2p(_)))
            || !direct(&addr, false).is_some_and(|id| id != self.local)
        {
            return Err(P2pError::Setup("invalid local service".into()));
        }
        let mut discovery = self.discovery.lock().unwrap_or_else(|e| e.into_inner());
        let lan = &mut discovery.lan;
        let now = Instant::now();
        lan.retain(|(until, a)| *until > now && a != &addr);
        if lan.len() < MAX_CANDIDATES
            && lan
                .iter()
                .filter(|(_, a)| a.iter().next() == addr.iter().next())
                .count()
                < 4
        {
            lan.push((now + Duration::from_secs(90), addr));
        }
        Ok(())
    }

    /// Explicit opt-in for the Spirit applications. Standalone SDK users
    /// and isolated networks never join a release network implicitly.
    pub fn use_release_directory(&self) -> Result<()> {
        self.discovery
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .release = roster(self.local, BUNDLED)?;
        Ok(())
    }

    /// The caller controls where the supplemental list comes from. It can
    /// only add candidates, never edit pins, release seeds or learned paths.
    pub fn set_public_directory(&self, text: &str) -> Result<u32> {
        let peers = roster(self.local, text)?;
        let count = peers.len() as u32;
        self.discovery
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .directory = Some((Instant::now() + Duration::from_secs(3600), peers));
        Ok(count)
    }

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
                link: Default::default(),
                local,
                file,
                manual: Arc::new(Mutex::new(pins(local, entries)?)),
                discovery: Default::default(),
                volunteer: Arc::new(Mutex::new(crate::VolunteerStatus {
                    requested: read(&db.with_extension("volunteer"))
                        .is_ok_and(|value| value == format!("relay-v1 {local}\n")),
                    ..Default::default()
                })),
                relay_changed: Default::default(),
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
        // A network change can make a previously losing route the only way back.
        self.retry.retain(|a, _| direct(a, true) != Some(peer));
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
    ) -> Vec<(PeerId, Vec<Multiaddr>)> {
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
        // Shuffle across sources. A full roster cannot evict pins or
        // permanently starve previously authenticated addresses.
        {
            let mut hints = self
                .control
                .discovery
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let now = Instant::now();
            learned.extend(hints.release.iter().cloned());
            hints.lan.retain(|(until, _)| *until > now);
            learned.extend(hints.lan.iter().map(|(_, a)| a.clone()));
            if let Some((until, directory)) = &hints.directory {
                if *until > now {
                    learned.extend(directory.iter().cloned());
                }
            }
        }
        let mut rng = rand::thread_rng();
        addresses.shuffle(&mut rng);
        learned.shuffle(&mut rng);
        let explicit = addresses.len();
        addresses.extend(learned);
        self.retry.retain(|a, _| addresses.contains(a));
        let mut result: Vec<(PeerId, Vec<Multiaddr>)> = vec![];
        let now = Instant::now();
        for (i, addr) in addresses.into_iter().enumerate() {
            let Some(peer) = direct(&addr, true) else {
                continue;
            };
            if connected.contains(&peer) || self.retry.get(&addr).is_some_and(|r| r.next > now) {
                continue;
            }
            // One authenticated dial races up to three paths. Duplicate
            // sources cannot use up slots or postpone another transport.
            if let Some((_, routes)) = result.iter_mut().find(|(id, _)| *id == peer) {
                if routes.len() < 3 && !routes.contains(&addr) {
                    routes.push(addr);
                }
            } else if result.len() < 4 && (i < explicit || outbound + result.len() < 16) {
                result.push((peer, vec![addr]));
            }
        }
        result
    }

    /// Skipping a peer that is already dialing is not a network failure.
    pub fn scheduled(&mut self, routes: Vec<Multiaddr>) {
        let now = Instant::now();
        let mut rng = rand::thread_rng();
        for addr in routes {
            let r = self.retry.entry(addr).or_insert(Retry {
                next: now,
                failures: 0,
            });
            let wait = 2u64 << r.failures.min(7);
            r.next = now + Duration::from_millis(rng.gen_range(wait * 750..=wait * 1250));
            r.failures = r.failures.saturating_add(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn volunteering_is_bound_to_the_local_identity_and_defaults_to_off() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("ledger.redb");
        let me = PeerId::random();
        let open = |id| Peers::open(id, &db, vec![]).unwrap().control;
        assert!(!open(me).volunteer_status().requested);
        open(me).set_volunteer_relay(true).unwrap();
        assert!(open(me).volunteer_status().requested);
        assert!(!open(PeerId::random()).volunteer_status().requested);
        open(me).set_volunteer_relay(false).unwrap();
        assert!(!open(me).volunteer_status().requested);
        std::fs::write(db.with_extension("volunteer"), "relay-v1 garbage").unwrap();
        assert!(!open(me).volunteer_status().requested);
    }

    #[test]
    fn one_peer_races_three_distinct_transports_and_only_tls_can_use_public_443() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("ledger.redb");
        let mut peers = Peers::open(PeerId::random(), &db, vec![]).unwrap();
        let id = PeerId::random();
        let tcp = format!("/ip4/8.8.8.8/tcp/41417/p2p/{id}");
        let quic = format!("/ip4/8.8.8.8/udp/41417/quic-v1/p2p/{id}");
        let wss = format!("/ip4/8.8.8.8/tcp/443/wss/p2p/{id}");
        for invalid in [
            wss.replace("/wss/", "/"),
            wss.replace("/wss/", "/ws/"),
            wss.replace("/tcp/", "/udp/"),
            wss.replace("443", "22"),
            wss.replace("8.8.8.8", "127.0.0.1"),
            wss.replace("ip4/8.8.8.8", "dns/operator.example"),
        ] {
            assert!(peers.control.set_public_directory(&invalid).is_err());
        }
        let roster = format!("{tcp}\n{quic}\n{wss}\n{tcp}");
        assert_eq!(peers.control.set_public_directory(&roster).unwrap(), 3);
        let empty = HashSet::new();
        let pending = peers.due(&empty, 0);
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].0, id);
        let routes = pending[0].1.clone();
        assert_eq!(routes.len(), 3);
        assert!(routes.contains(&wss.parse().unwrap()));
        assert_eq!(peers.due(&empty, 0).len(), 1);
        peers.scheduled(routes);
        assert!(peers.due(&empty, 0).is_empty());
        peers.confirmed(id, wss.parse().unwrap());
        assert_eq!(peers.due(&empty, 0)[0].1.len(), 3);
        assert!(peers.due(&HashSet::from([id]), 1).is_empty());
    }

    #[test]
    fn bounded_public_and_local_discovery_have_separate_trust_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("ledger.redb");
        let local = PeerId::random();
        let mut peers = Peers::open(local, &db, vec![]).unwrap();
        let control = peers.control.clone();
        assert!(roster(local, BUNDLED).is_ok());
        let id = PeerId::random();
        let lan = format!("/ip4/192.168.10.2/tcp/41417/p2p/{id}");
        let public = format!("/ip6/2600::7/udp/41417/quic-v1/p2p/{id}");
        assert_eq!(
            control
                .set_public_directory(&format!("# v1\n{public}\n{public}"))
                .unwrap(),
            1
        );
        for bad in [
            "127.0.0.1",
            "0.1.1.1",
            "100.64.1.1",
            "169.254.1.1",
            "192.0.2.1",
            "198.18.1.1",
            "224.0.0.1",
            "255.255.255.255",
        ] {
            let text = lan.replace("192.168.10.2", bad);
            assert!(control.set_public_directory(&text).is_err());
            assert!(control.observe_lan_peer(text.parse().unwrap()).is_err());
        }
        for bad in [
            "::1",
            "fc00::1",
            "fe80::1",
            "::ffff:c0a8:101",
            "2001:db8::1",
            "2002::1",
            "3fff::1",
        ] {
            assert!(control
                .set_public_directory(&public.replace("2600::7", bad))
                .is_err());
        }
        for bad in [
            lan.clone(),
            public.replace("41417", "22"),
            public.replace("ip6/2600::7", "dns/operator.example"),
            format!("{public}/p2p-circuit"),
            "#".repeat(8193),
        ] {
            assert!(control.set_public_directory(&bad).is_err());
        }
        assert!(control.observe_lan_peer(public.parse().unwrap()).is_err());
        assert_eq!(peers.due(&HashSet::new(), 0)[0].1[0].to_string(), public);
        control.set_public_directory("").unwrap();
        control.observe_lan_peer(lan.parse().unwrap()).unwrap();
        assert_eq!(peers.due(&HashSet::new(), 0)[0].1[0].to_string(), lan);
        assert!(control.bootstrap().is_empty());
        assert!(!db.with_extension("peers").exists());
        assert!(!db.with_extension("bootstrap").exists());
        control.discovery.lock().unwrap().lan[0].0 = Instant::now();
        assert!(peers.due(&HashSet::new(), 0).is_empty());
        assert!(peers.retry.is_empty());
    }

    #[tokio::test]
    async fn fresh_client_skips_dead_operator_and_restarts_from_verified_route() {
        use crate::{Command, P2pEvent, P2pNode};
        use tokio::time::timeout;
        let dirs: Vec<_> = (0..3).map(|_| tempfile::tempdir().unwrap()).collect();
        let start = |i: usize| {
            P2pNode::spawn_network(
                [10 + i as u8; 32],
                dirs[i].path().join("ledger.redb"),
                NetworkConfig {
                    mdns: false,
                    ..Default::default()
                },
            )
            .unwrap()
        };
        async fn endpoint(node: &mut P2pNode) -> Multiaddr {
            loop {
                if let Some(P2pEvent::ListeningOn(a)) = node.next_event().await {
                    if a.to_string().starts_with("/ip4/127.0.0.1/tcp/") {
                        return a.with_p2p(node.local_peer_id()).unwrap();
                    }
                }
            }
        }
        async fn stop(mut node: P2pNode) {
            node.command(Command::Shutdown).unwrap();
            while node.next_event().await.is_some() {}
        }
        timeout(Duration::from_secs(30), async {
            let mut first = start(0);
            let mut other = start(1);
            let dead = endpoint(&mut first).await;
            let good = endpoint(&mut other).await;
            stop(first).await;
            for round in 0..2 {
                let mut client = start(2);
                assert!(client.network().bootstrap().is_empty());
                if round == 0 {
                    // Only this test injects loopback instead of public addresses.
                    client.network().discovery.lock().unwrap().release =
                        vec![dead.clone(), good.clone()];
                }
                loop {
                    if let Some(P2pEvent::PeerIdentified { peer, .. }) = client.next_event().await {
                        assert_eq!(peer, other.local_peer_id());
                        break;
                    }
                }
                stop(client).await;
                let cache = fs::read_to_string(dirs[2].path().join("ledger.peers")).unwrap();
                assert!(cache.contains(&good.to_string()));
                assert!(!cache.contains(&dead.to_string()));
            }
            stop(other).await;
        })
        .await
        .unwrap();
    }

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
            vec![(pin, peers.control.bootstrap())]
        );
        peers.scheduled(peers.control.bootstrap());
        assert!(peers.due(&HashSet::new(), 16).is_empty());
        assert_eq!(peers.due(&HashSet::new(), 0).len(), 4);
    }
}
