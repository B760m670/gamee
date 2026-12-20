//! Optional public discovery. Provider records contain a routing hint only.
//! A lookup never produces a contact, an owner, a chat, or a send on its own.
//! The existing authenticated connection and validated ledger are authoritative.
use super::*;
use libp2p::core::transport::ListenerId;
use libp2p::kad::RecordKey;
use sha2::{Digest, Sha256};
use std::collections::{HashSet, VecDeque};

#[derive(Default)]
pub(super) struct Discovery {
    pub(super) enabled: bool,
    name: Option<String>,
    candidates: VecDeque<(PeerId, Multiaddr)>,
    listener: Option<ListenerId>,
    next_attempt: Option<Instant>,
    advertised: Vec<RecordKey>,
    last_path: Option<Multiaddr>,
    last_announcement: Option<Instant>,
    announcements: HashSet<QueryId>,
    retry_announcement: Option<Instant>,
    lookups: HashMap<QueryId, Lookup>,
    search: Option<NameSearch>,
}

struct Lookup {
    target: Option<PeerId>,
    tried: HashSet<PeerId>,
}

// One action in the UI covers a short bootstrap period. An empty DHT can
// finish immediately on launch, long before the first peer is identified.
struct NameSearch {
    name: String,
    started: Instant,
    next_query: Instant,
    attempts: usize,
    candidates: HashSet<PeerId>,
    stage: &'static str,
}

impl NameSearch {
    fn report(&mut self, events: &mpsc::UnboundedSender<P2pEvent>, stage: &'static str) {
        if self.stage != stage {
            self.stage = stage;
            let _ = events.send(P2pEvent::InternetSearch {
                username: self.name.clone(),
                stage: stage.into(),
            });
        }
    }
}

// A SHA2-256 multihash compatible with the public provider protocol. The
// namespace prevents aliasing an IPFS file. A guessed username can be
// tested against this value, so this is strictly opt-in.
fn key(kind: &str, value: &str) -> RecordKey {
    let digest = Sha256::digest(format!("/spiritchat/online/1/{kind}/{value}"));
    let mut bytes = vec![0x12, 0x20];
    bytes.extend_from_slice(&digest);
    RecordKey::new(&bytes)
}

fn valid_name(s: &str) -> bool {
    (5..=32).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

impl Discovery {
    pub(super) fn remember_relay(&mut self, peer: PeerId, address: &Multiaddr) {
        // Only use authenticated, directly dialed HOP peers. In particular,
        // never dial an IP that an unrelated peer supplied in Identify.
        if self.candidates.iter().any(|(p, _)| *p == peer) {
            return;
        }
        let Ok(address) = address.clone().with_p2p(peer) else {
            return;
        };
        if self.candidates.len() >= 32 {
            self.candidates.pop_front();
        }
        self.candidates.push_back((peer, address));
    }

    pub(super) fn disconnected(&mut self, peer: PeerId) {
        self.candidates.retain(|(p, _)| *p != peer);
    }

    fn lookup(&mut self, swarm: &mut Swarm<Behaviour>, key: RecordKey, target: Option<PeerId>) {
        let id = swarm.behaviour_mut().kad_public.get_providers(key);
        self.lookups.insert(
            id,
            Lookup {
                target,
                tried: HashSet::new(),
            },
        );
    }

    pub(super) fn find_name(
        &mut self,
        swarm: &mut Swarm<Behaviour>,
        name: &str,
        events: &mpsc::UnboundedSender<P2pEvent>,
    ) {
        let name = username::normalize(name);
        if !valid_name(&name) {
            return;
        }
        self.cancel_search(swarm);
        let now = Instant::now();
        self.search = Some(NameSearch {
            name,
            started: now,
            next_query: now,
            attempts: 0,
            candidates: HashSet::new(),
            stage: "",
        });
        self.poll_search(swarm, events);
    }

    fn cancel_search(&mut self, swarm: &mut Swarm<Behaviour>) {
        self.search = None;
        self.lookups.retain(|id, q| {
            if q.target.is_some() {
                return true;
            }
            if let Some(mut query) = swarm.behaviour_mut().kad_public.query_mut(id) {
                query.finish();
            }
            false
        });
    }

    fn poll_search(
        &mut self,
        swarm: &mut Swarm<Behaviour>,
        events: &mpsc::UnboundedSender<P2pEvent>,
    ) {
        let Some(search) = self.search.as_mut() else {
            return;
        };
        let now = Instant::now();
        let connected = search.candidates.iter().any(|p| swarm.is_connected(p));
        if now.duration_since(search.started) >= Duration::from_secs(60) {
            let status = if connected {
                "unconfirmed"
            } else if !search.candidates.is_empty() {
                "unreachable"
            } else if search.attempts == 0 {
                "offline"
            } else {
                "missing"
            };
            search.report(events, status);
            self.cancel_search(swarm);
            return;
        }
        if connected {
            search.report(events, "syncing");
            return;
        }
        if now < search.next_query
            || search.attempts >= 4
            || self.lookups.values().any(|q| q.target.is_none())
            || self.lookups.len() >= 8
        {
            return;
        }
        if swarm.behaviour_mut().kad_public.kbuckets().next().is_none() {
            search.report(events, "waiting");
            return;
        }
        let name_key = key("name", &search.name);
        search.report(
            events,
            if search.attempts == 0 {
                "looking"
            } else {
                "retrying"
            },
        );
        search.next_query = now + Duration::from_secs([6, 12, 21, 21][search.attempts]);
        search.attempts += 1;
        self.lookup(swarm, name_key, None);
    }

    pub(super) fn find_peer(&mut self, swarm: &mut Swarm<Behaviour>, peer: PeerId) -> bool {
        if !self.enabled || self.lookups.len() >= 8 {
            return false;
        }
        if !self.lookups.values().any(|q| q.target == Some(peer)) {
            self.lookup(swarm, key("peer", &peer.to_string()), Some(peer));
        }
        true
    }

    fn stop_announcing(&mut self, swarm: &mut Swarm<Behaviour>) {
        self.announcements.clear();
        self.retry_announcement = None;
        for key in self.advertised.drain(..) {
            swarm.behaviour_mut().kad_public.stop_providing(&key);
        }
        self.last_path = None;
        self.last_announcement = None;
    }
}

pub(super) fn configure(
    swarm: &mut Swarm<Behaviour>,
    pending: &mut Pending,
    enabled: bool,
    username: Option<String>,
) {
    let d = &mut pending.internet;
    let name = username
        .map(|s| username::normalize(&s))
        .filter(|n| valid_name(n));
    if enabled == d.enabled && d.name == name {
        return;
    }
    d.enabled = enabled;
    d.name = name;
    d.stop_announcing(swarm);
    if !enabled {
        d.cancel_search(swarm);
        for id in d.lookups.keys() {
            if let Some(mut query) = swarm.behaviour_mut().kad_public.query_mut(id) {
                query.finish();
            }
        }
        if let Some(listener) = d.listener.take() {
            if pending.circuit_listener == Some(listener) {
                pending.circuit_listener = None;
                swarm.remove_listener(listener);
            }
        }
        // Keep pending query IDs until completion so that a waiting direct
        // send gets a failure event instead of being stuck in 'dialing'.
        d.next_attempt = None;
    }
}

pub(super) fn maintain(
    swarm: &mut Swarm<Behaviour>,
    pending: &mut Pending,
    store: &ChainStore,
    addresses: &[Multiaddr],
    events: &mpsc::UnboundedSender<P2pEvent>,
) {
    let d = &mut pending.internet;
    if !d.enabled {
        return;
    }
    if let Some(search) = d.search.as_mut() {
        if store.username_owner(&search.name).is_some() {
            search.report(events, "resolved");
            d.cancel_search(swarm);
        } else {
            d.poll_search(swarm, events);
        }
    }
    let now = Instant::now();
    if pending.circuit_listener.is_none() && d.next_attempt.is_none_or(|t| t <= now) {
        if let Some((peer, addr)) = d.candidates.pop_front() {
            if swarm.is_connected(&peer) {
                d.next_attempt = Some(now + Duration::from_secs(12));
                match swarm.listen_on(addr.clone().with(Protocol::P2pCircuit)) {
                    Ok(id) => {
                        d.listener = Some(id);
                        pending.circuit_listener = Some(id);
                    }
                    Err(e) => {
                        let _ = events.send(P2pEvent::RelayReservationFailed {
                            reason: e.to_string(),
                        });
                    }
                }
                d.candidates.push_back((peer, addr));
            }
        }
    }

    let me = *swarm.local_peer_id();
    let Some(path) = addresses.iter().find(|a| {
        a.iter().any(|p| p == Protocol::P2pCircuit) && a.iter().last() == Some(Protocol::P2p(me))
    }) else {
        d.stop_announcing(swarm);
        return;
    };
    if swarm.behaviour_mut().kad_public.kbuckets().next().is_none() {
        // A successful start_providing call alone does not mean any
        // directory actually received the record.
        d.stop_announcing(swarm);
        return;
    }
    let mut keys = vec![key("peer", &me.to_string())];
    if let Some(name) = &d.name {
        if store
            .username_owner(name)
            .and_then(|owner| identity::peer_id_from_public_key(&owner.owner_public_key).ok())
            == Some(me)
        {
            keys.push(key("name", name));
        }
    }
    if d.last_path.as_ref() == Some(path)
        && keys == d.advertised
        && d.retry_announcement.is_none_or(|t| t > now)
        && d.last_announcement
            .is_some_and(|t| t.elapsed() < Duration::from_secs(600))
    {
        return;
    }
    d.stop_announcing(swarm);
    for k in keys {
        if let Ok(id) = swarm.behaviour_mut().kad_public.start_providing(k.clone()) {
            d.announcements.insert(id);
            d.advertised.push(k);
        }
    }
    d.last_announcement = Some(now);
    d.last_path = Some(path.clone());
}

pub(super) fn on_query(
    swarm: &mut Swarm<Behaviour>,
    pending: &mut Pending,
    events: &mpsc::UnboundedSender<P2pEvent>,
    id: QueryId,
    result: &QueryResult,
    last: bool,
) -> bool {
    if pending.internet.announcements.remove(&id) {
        if matches!(result, QueryResult::StartProviding(Err(_))) {
            pending.internet.retry_announcement = Some(Instant::now() + Duration::from_secs(45));
        }
        return true;
    }
    let Some(lookup) = pending.internet.lookups.get_mut(&id) else {
        return false;
    };
    let mut refresh = Vec::new();
    if let QueryResult::GetProviders(Ok(kad::GetProvidersOk::FoundProviders {
        providers, ..
    })) = result
    {
        for &peer in providers {
            if !pending.internet.enabled
                || peer == *swarm.local_peer_id()
                || lookup.target.is_some_and(|expected| expected != peer)
                || lookup.tried.len() >= 3
                || !lookup.tried.insert(peer)
            {
                continue;
            }
            if lookup.target.is_none() {
                let Some(search) = pending.internet.search.as_mut() else {
                    continue;
                };
                if search.candidates.len() >= 3 && !search.candidates.contains(&peer) {
                    continue;
                }
                search.candidates.insert(peer);
                search.report(events, "connecting");
            }
            if swarm.is_connected(&peer) {
                if pending.ledger_peers.contains(&peer) {
                    refresh.push(peer);
                }
            } else {
                // Use the provider's addresses while the query is still live.
                dial_peer(swarm, peer, vec![], events);
            }
        }
    }
    if last {
        if let Some(q) = pending.internet.lookups.remove(&id) {
            if let Some(peer) = q.target.filter(|_| q.tried.is_empty()) {
                if !swarm.is_connected(&peer) {
                    dial_peer(swarm, peer, vec![], events);
                }
            }
        }
    }
    for peer in refresh {
        request_chain_sync(swarm, pending, peer);
    }
    true
}
