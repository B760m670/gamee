//! Exercise the real transport without mDNS, a public bootstrap, direct phone
//! listeners, a username, or an address for the other phone.
use super::*;
use rand_core::OsRng;
use spiritchat_crypto_core::{
    handshake,
    identity::{AgreementKeyPair, IdentityKeyPair},
    prekey::{PrekeyBundle, PrekeyStore},
    ratchet::{envelope, DoubleRatchet},
};
use std::path::Path;

fn phone(identity: &IdentityKeyPair, dir: &Path) -> P2pNode {
    phone_with_tls(identity, dir, None)
}

pub(super) fn phone_with_tls(identity: &IdentityKeyPair, dir: &Path, tls: Option<libp2p::websocket::tls::Config>) -> P2pNode {
    let seed = identity.to_bytes();
    let peers = bootstrap::Peers::open(identity::peer_id_from_seed(&seed).unwrap(), &dir.join("ledger.redb"), vec![]).unwrap();
    let mut swarm = build_swarm(identity::keypair_from_seed(&seed).unwrap(), false, false, tls, &peers.control).unwrap();
    swarm.behaviour_mut().mdns = None.into();
    let local_peer_id = *swarm.local_peer_id();
    let (secret, public) = mix::routing_keypair_from_seed(&seed);
    let (command_tx, commands) = mpsc::unbounded_channel();
    let (events, event_rx) = mpsc::unbounded_channel();

    let network = peers.control.clone();
    let task = tokio::spawn(run_event_loop(
        swarm, peers,
        ChainStore::open(&dir.join("ledger.redb")).unwrap(),
        mailbox::MailboxStore::open(&dir.join("mailbox.redb")).unwrap(),
        secret,
        public,
        commands,
        events,
    ));
    P2pNode {
        network, local_peer_id,
        command_tx,
        event_rx,
        _task: task,
    }
}

async fn wait_for<T>(
    node: &mut P2pNode,
    description: &str,
    check: impl Fn(P2pEvent) -> Option<T>,
) -> T {
    tokio::time::timeout(Duration::from_secs(30), async {
        while let Some(event) = node.next_event().await {
            match event {
                P2pEvent::DialFailed { reason, .. }
                | P2pEvent::RelayReservationFailed { reason }
                | P2pEvent::BlobFetchFailed { reason, .. }
                | P2pEvent::EnvelopeDeliveryFailed { reason, .. }
                | P2pEvent::AddressAnnouncementFailed { reason } => {
                    panic!("{description}: {reason}")
                }
                other => {
                    if let Some(value) = check(other) {
                        return value;
                    }
                }
            }
        }
        panic!("event loop stopped during {description}");
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {description}"))
}

#[tokio::test]
async fn first_encrypted_message_over_a_reserved_circuit() {
    let relay_dir = tempfile::tempdir().unwrap();
    let alice_dir = tempfile::tempdir().unwrap();
    let bob_dir = tempfile::tempdir().unwrap();
    let mut relay =
        P2pNode::spawn_relay([33; 32], vec![], None, relay_dir.path().join("ledger.redb")).unwrap();
    let addr = wait_for(&mut relay, "relay address", |event| match event {
        P2pEvent::ListeningOn(a)
            if is_publishable(&a) && matches!(a.iter().last(), Some(Protocol::Tcp(_))) =>
        {
            Some(a)
        }
        _ => None,
    })
    .await;
    let dial_relay = || Command::Dial {
        peer: relay.local_peer_id(),
        known_addresses: vec![addr.clone()],
    };
    let alice_id = IdentityKeyPair::generate(&mut OsRng);
    let bob_id = IdentityKeyPair::generate(&mut OsRng);
    let mut bob = phone(&bob_id, bob_dir.path());
    let keys = cards(&bob, &bob_id);
    bob.command(dial_relay()).unwrap();
    wait_for(&mut bob, "reservation", |event| match event {
        P2pEvent::ListeningOn(a) if a.iter().any(|p| p == Protocol::P2pCircuit) => Some(()),
        _ => None,
    })
    .await;
    wait_for(&mut bob, "circuit publication", |e| {
        matches!(e, P2pEvent::AddressesAnnounced).then_some(())
    })
    .await;

    let mut alice = phone(&alice_id, alice_dir.path());
    alice.command(dial_relay()).unwrap();
    wait_for(&mut alice, "identify relay", |e| {
        matches!(e, P2pEvent::PeerIdentified { peer, .. } if peer == relay.local_peer_id())
            .then_some(())
    })
    .await;
    let bob_peer = identity::peer_id_from_public_key(&bob_id.public_key().to_bytes()).unwrap();
    alice
        .command(Command::Dial {
            peer: bob_peer,
            known_addresses: vec![],
        })
        .unwrap();
    wait_for(&mut alice, "dial by identity", |e| {
        matches!(e, P2pEvent::PeerConnected(p) if p == bob_peer).then_some(())
    })
    .await;
    exchange(alice, bob, alice_id, bob_id, keys).await;
}

async fn wait_mode(control: &bootstrap::NetworkControl, enabled: bool) {
    tokio::time::timeout(Duration::from_secs(4), async {
        while control.volunteer_status().enabled != enabled {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }).await.unwrap();
}

#[tokio::test]
async fn three_clients_exchange_after_consent_then_revoke_without_an_operator() {
    let dirs: Vec<_> = (0..3).map(|_| tempfile::tempdir().unwrap()).collect();
    let db = dirs[0].path().join("ledger.redb");
    let mut helper = P2pNode::spawn_network([47; 32], db.clone(),
        crate::NetworkConfig { mdns: false, ..Default::default() }).unwrap();
    let control = helper.network();
    assert!(!control.volunteer_status().requested);
    let id = helper.local_peer_id();
    let addr = wait_for(&mut helper, "direct address", |event| match event {
        P2pEvent::ListeningOn(a) if relay_endpoint(&a) && matches!(a.iter().last(), Some(Protocol::Tcp(_))) =>
            Some(a.with_p2p(id).unwrap()),
        _ => None
    }).await;
    let alice_id = IdentityKeyPair::generate(&mut OsRng);
    let bob_id = IdentityKeyPair::generate(&mut OsRng);
    // Neither endpoint listens. Neither knows the other's IP or address.
    let mut bob = phone(&bob_id, dirs[1].path());
    let keys = cards(&bob, &bob_id);
    bob.network().set_bootstrap(vec![addr.clone()]).unwrap();
    wait_for(&mut bob, "initial non-relay connection", |e| {
        matches!(e, P2pEvent::PeerIdentified { peer, .. } if peer == id).then_some(())
    }).await;
    assert_eq!(control.volunteer_status().reservations, 0);
    control.set_volunteer_relay(true).unwrap();
    wait_mode(&control, true).await;
    wait_for(&mut bob, "automatic reservation after opt-in", |e| {
        matches!(e, P2pEvent::ListeningOn(a) if a.iter().any(|p| p == Protocol::P2pCircuit)).then_some(())
    }).await;
    wait_for(&mut bob, "address publication", |e| matches!(e, P2pEvent::AddressesAnnounced).then_some(())).await;
    let mut alice = phone(&alice_id, dirs[2].path());
    alice.network().set_bootstrap(vec![addr]).unwrap();
    wait_for(&mut alice, "second reservation", |e| {
        matches!(e, P2pEvent::ListeningOn(a) if a.iter().any(|p| p == Protocol::P2pCircuit)).then_some(())
    }).await;
    let peer = bob.local_peer_id();
    alice.command(Command::Dial { peer, known_addresses: vec![] }).unwrap();
    wait_for(&mut alice, "dial over volunteer", |e| {
        matches!(e, P2pEvent::PeerConnected(p) if p == peer).then_some(())
    }).await;
    assert!(control.volunteer_status().reservations >= 2);
    exchange(alice, bob, alice_id, bob_id, keys).await;
    assert!(control.volunteer_status().accepted > 0);
    control.set_volunteer_relay(false).unwrap();
    wait_mode(&control, false).await;
    assert_eq!(control.volunteer_status().reservations, 0);
    assert_eq!(helper.local_peer_id(), id);
    helper.command(Command::Shutdown).unwrap();
    while helper.next_event().await.is_some() {}
    let restarted = P2pNode::spawn([47; 32], db).unwrap();
    assert!(!restarted.network().volunteer_status().requested);
    restarted.command(Command::Shutdown).unwrap();
}

#[tokio::test]
async fn wss_fallback_validates_tls_and_delivers_encrypted_first_contact() {
    use libp2p::websocket::tls;
    let ip = routed_source_address("0.0.0.0:0", "192.0.2.1:9").expect("test host IPv4 route");
    let ca = rcgen::generate_simple_self_signed(vec![ip.to_string()]).unwrap();
    let bind = std::net::SocketAddr::new(ip, 0);
    let listener = crate::WssListener::from_pem(bind, ca.cert.pem().as_bytes(),
        ca.key_pair.serialize_pem().as_bytes()).unwrap();
    let mut trust = tls::Config::builder();
    trust.add_trust(&tls::Certificate::new(ca.cert.der().to_vec())).unwrap();
    let tls = trust.finish();
    let dirs: Vec<_> = (0..4).map(|_| tempfile::tempdir().unwrap()).collect();
    let mut relay = P2pNode::spawn_network_with_wss([34; 32], dirs[0].path().join("ledger.redb"),
        crate::NetworkConfig { mdns: false, serve_circuits: true, ..Default::default() }, Some(listener)).unwrap();
    let relay_id = relay.local_peer_id();
    let wss = wait_for(&mut relay, "WSS address", |event| match event {
        P2pEvent::ListeningOn(a) if matches!(a.iter().last(), Some(Protocol::Wss(_))) =>
            Some(a.with_p2p(relay_id).unwrap()),
        _ => None,
    }).await;

    // Real production client roots must reject the ephemeral test certificate.
    let mut stranger = phone(&IdentityKeyPair::generate(&mut OsRng), dirs[1].path());
    stranger.command(Command::Dial { peer: relay_id, known_addresses: vec![wss.clone()] }).unwrap();
    tokio::time::timeout(Duration::from_secs(8), async {
        while let Some(event) = stranger.next_event().await {
            match event {
                P2pEvent::PeerConnected(_) => panic!("untrusted TLS accepted"),
                P2pEvent::DialFailed { peer: Some(p), .. } if p == relay_id => return,
                _ => {}
            }
        }
        panic!("client exited before TLS check");
    }).await.unwrap();
    stranger.command(Command::Shutdown).unwrap();

    // Both clients have no direct listener. An unresponsive TCP endpoint
    // must not delay the concurrent TLS route for the same PeerId.
    let blackhole = std::net::TcpListener::bind((ip, 0)).unwrap();
    let blocked = Multiaddr::from(ip).with(Protocol::Tcp(blackhole.local_addr().unwrap().port()))
        .with_p2p(relay_id).unwrap();
    let bob_id = IdentityKeyPair::generate(&mut OsRng);
    let mut bob = phone_with_tls(&bob_id, dirs[2].path(), Some(tls.clone()));
    let keys = cards(&bob, &bob_id);
    bob.network().set_bootstrap(vec![blocked, wss.clone()]).unwrap();
    let path = wait_for(&mut bob, "WSS relay reservation", |event| match event {
        P2pEvent::ListeningOn(a) if a.to_string().starts_with(&format!("{wss}/p2p-circuit/")) => Some(a),
        _ => None,
    }).await;
    let saved = std::fs::read_to_string(dirs[2].path().join("ledger.peers")).unwrap();
    assert!(saved.contains(&wss.to_string()));
    assert_eq!(saved.lines().count(), 1);
    let alice_id = IdentityKeyPair::generate(&mut OsRng);
    let mut alice = phone_with_tls(&alice_id, dirs[3].path(), Some(tls));
    let peer = bob.local_peer_id();
    // Model a pending direct dial from Kademlia. A newly resolved circuit
    // must not be discarded just because the silent socket is still open.
    let silent = Multiaddr::from(ip).with(Protocol::Tcp(blackhole.local_addr().unwrap().port()));
    alice.command(Command::Dial { peer, known_addresses: vec![silent] }).unwrap();
    alice.command(Command::Dial { peer, known_addresses: vec![path] }).unwrap();
    wait_for(&mut alice, "WSS circuit only", |e| {
        matches!(e, P2pEvent::PeerConnected(id) if id == peer).then_some(())
    }).await;
    exchange(alice, bob, alice_id, bob_id, keys).await;
}

fn cards(bob: &P2pNode, bob_id: &IdentityKeyPair) -> (AgreementKeyPair, PrekeyStore) {
    let bob_agreement = AgreementKeyPair::generate(&mut OsRng);
    let mut prekeys = PrekeyStore::generate(bob_id, &mut OsRng, 2);
    let card_id = b"spiritchat-contact-card-v1".to_vec();
    let values = (0..2)
        .map(|_| {
            prekeys
                .live_contact_bundle(
                    bob_id.public_key(),
                    bob_agreement.sign_with(bob_id),
                    &mut OsRng,
                )
                .to_bytes()
        })
        .collect();
    bob.command(Command::SetSingleUseBlobs {
        id: card_id.clone(),
        values,
    })
    .unwrap();
    (bob_agreement, prekeys)
}

async fn exchange(
    mut alice: P2pNode,
    mut bob: P2pNode,
    alice_id: IdentityKeyPair,
    bob_id: IdentityKeyPair,
    (bob_agreement, prekeys): (AgreementKeyPair, PrekeyStore),
) {
    let bob_peer = bob.local_peer_id();
    let card_id = b"spiritchat-contact-card-v1".to_vec();
    alice
        .command(Command::FetchBlob {
            peer: bob_peer,
            id: card_id.clone(),
        })
        .unwrap();
    let bytes = wait_for(&mut alice, "contact card", |e| match e {
        P2pEvent::BlobFetched { peer, id, bytes } if peer == bob_peer && id == card_id => {
            Some(bytes)
        }
        _ => None,
    })
    .await;
    let bundle = PrekeyBundle::from_bytes(&bytes).unwrap();
    bundle.verify().unwrap();
    assert_eq!(bundle.identity.to_bytes(), bob_id.public_key().to_bytes());

    // A second fetch before the first handshake completes must not receive
    // the same one-time key. Both handshakes must survive store restoration.
    alice
        .command(Command::FetchBlob {
            peer: bob_peer,
            id: card_id.clone(),
        })
        .unwrap();
    let second = wait_for(&mut alice, "second card", |e| match e {
        P2pEvent::BlobFetched { peer, id, bytes } if peer == bob_peer && id == card_id => {
            Some(bytes)
        }
        _ => None,
    })
    .await;
    let second = PrekeyBundle::from_bytes(&second).unwrap();
    assert!(bundle.one_time_prekey.is_some() && second.one_time_prekey.is_some());
    assert_ne!(bundle.one_time_prekey, second.one_time_prekey);
    wait_for(&mut bob, "refill request", |e| {
        matches!(e, P2pEvent::SingleUseBlobsExhausted {id} if id == card_id).then_some(())
    })
    .await;
    let mut prekeys = PrekeyStore::from_bytes(&prekeys.to_bytes()).unwrap();

    // Match ChatManager.frameHandshake and the wire format used by FfiRatchet.
    let agreement = AgreementKeyPair::generate(&mut OsRng);
    let session = handshake::initiate(&mut OsRng, &alice_id, &agreement, &bundle).unwrap();
    let mut sender = DoubleRatchet::init_initiator(
        &mut OsRng,
        &session.shared_secret,
        bundle.signed_prekey.public,
    );
    let (header, encrypted) = sender.encrypt(b"hello from Alice", b"").unwrap();
    let initial = session.initial_message.to_bytes();
    let mut bytes = vec![0];
    bytes.extend_from_slice(&u16::try_from(initial.len()).unwrap().to_be_bytes());
    bytes.extend(initial);
    bytes.extend(envelope::encode(&header, &encrypted));
    alice
        .command(Command::SendEnvelope {
            to: bob_peer,
            bytes,
        })
        .unwrap();
    let bytes = wait_for(&mut bob, "first message", |e| match e {
        P2pEvent::EnvelopeReceived { from, bytes } if from == alice.local_peer_id() => Some(bytes),
        _ => None,
    })
    .await;
    assert_eq!(bytes[0], 0);
    let end = 3 + usize::from(u16::from_be_bytes([bytes[1], bytes[2]]));
    let initial = handshake::InitialMessage::from_bytes(&bytes[3..end]).unwrap();
    assert_eq!(
        initial.initiator_identity.to_bytes(),
        alice_id.public_key().to_bytes()
    );
    let secret = handshake::respond(&bob_agreement, &mut prekeys, &initial).unwrap();
    let mut receiver = DoubleRatchet::init_responder(&secret, prekeys.clone_signed_prekey_secret());
    let (header, ciphertext) = envelope::decode(&bytes[end..]).unwrap();
    assert_eq!(
        receiver.decrypt(&header, ciphertext, b"").unwrap(),
        b"hello from Alice"
    );
    let other = handshake::initiate(
        &mut OsRng,
        &IdentityKeyPair::generate(&mut OsRng),
        &AgreementKeyPair::generate(&mut OsRng),
        &second,
    )
    .unwrap();
    let other_secret =
        handshake::respond(&bob_agreement, &mut prekeys, &other.initial_message).unwrap();
    assert_eq!(other.shared_secret.as_bytes(), other_secret.as_bytes());
    let mut restarted = PrekeyStore::from_bytes(&prekeys.to_bytes()).unwrap();
    assert!(handshake::respond(&bob_agreement, &mut restarted, &initial).is_err());
    wait_for(&mut alice, "transport receipt", |e| {
        matches!(e, P2pEvent::EnvelopeDelivered {to} if to == bob_peer).then_some(())
    })
    .await;
    let (header, encrypted) = receiver.encrypt(b"reply", b"").unwrap();
    bob.command(Command::SendEnvelope {
        to: alice.local_peer_id(),
        bytes: envelope::encode(&header, &encrypted),
    })
    .unwrap();
    let reply = wait_for(&mut alice, "reply", |e| match e {
        P2pEvent::EnvelopeReceived { from, bytes } if from == bob_peer => Some(bytes),
        _ => None,
    })
    .await;
    let (header, ciphertext) = envelope::decode(&reply).unwrap();
    assert_eq!(sender.decrypt(&header, ciphertext, b"").unwrap(), b"reply");
}

// This router only runs standard libp2p protocols. It never learns a
// SpiritChat claim, never mines and cannot serve a contact card or chat.
#[derive(libp2p::swarm::NetworkBehaviour)]
struct Router {
    identify: identify::Behaviour,
    kad: kad::Behaviour<kad::store::MemoryStore>,
    hop: libp2p::relay::Behaviour,
}

async fn public_router() -> (PeerId, Multiaddr, JoinHandle<()>) {
    public_router_with_bootstrap(None).await
}

async fn public_router_with_bootstrap(
    bootstrap: Option<(PeerId, Multiaddr)>,
) -> (PeerId, Multiaddr, JoinHandle<()>) {
    let mut router = libp2p::SwarmBuilder::with_new_identity()
        .with_tokio()
        .with_tcp(
            tcp::Config::default(),
            noise::Config::new,
            yamux::Config::default,
        )
        .unwrap()
        .with_behaviour(|key| {
            let id = key.public().to_peer_id();
            let mut kad = kad::Behaviour::with_config(id, kad::store::MemoryStore::new(id), kad::Config::new(behaviour::PRIVATE_DHT_PROTOCOL));
            kad.set_mode(Some(kad::Mode::Server));
            Router {
                identify: identify::Behaviour::new(identify::Config::new(
                    "/test/1".into(),
                    key.public(),
                )),
                kad,
                hop: libp2p::relay::Behaviour::new(id, Default::default()),
            }
        })
        .unwrap()
        .with_swarm_config(|config| config.with_idle_connection_timeout(Duration::from_secs(90)))
        .build();
    let id = *router.local_peer_id();
    router
        .listen_on("/ip4/0.0.0.0/tcp/0".parse().unwrap())
        .unwrap();
    let address = loop {
        if let SwarmEvent::NewListenAddr { address, .. } = router.select_next_some().await {
            if is_publishable(&address) {
                router.add_external_address(address.clone());
                break address;
            }
        }
    };
    if let Some((peer, addr)) = bootstrap {
        router.behaviour_mut().kad.add_address(&peer, addr);
    }
    (
        id,
        address,
        tokio::spawn(async move {
            loop {
                router.select_next_some().await;
            }
        }),
    )
}

fn initial_claim(owner: &IdentityKeyPair, name: &str, path: &Path) {
    let mut chain = ChainStore::open(&path.join("ledger.redb")).unwrap();
    let previous = chain.tip_hash();
    let transactions = vec![Transaction::new_claim(owner, name, 1, previous, [1; 8]).unwrap()];
    let difficulty = chain.expected_difficulty().unwrap();
    let target = expand_target(difficulty);
    let mut header = BlockHeader {
        version: 1,
        height: 1,
        prev_hash: previous,
        timestamp: now_unix(),
        tx_commitment: Block::compute_tx_commitment(&transactions),
        difficulty_target: difficulty,
        nonce: 0,
        miner_public_key: [0; 32],
    };
    while !header.hash().meets_target(&target) {
        header.nonce += 1;
    }
    chain
        .try_apply(
            Block {
                header,
                transactions,
            },
            now_unix(),
        )
        .unwrap();
}

#[tokio::test]
async fn public_provider_reaches_an_isolated_phone_by_name() {
    discover_and_exchange(false).await
}

#[tokio::test]
async fn search_before_bootstrap_recovers_across_separate_routers() {
    discover_and_exchange(true).await
}

async fn discover_and_exchange(cold_start: bool) {
    let (router, addr, task) = public_router().await;
    let dial = || Command::Dial {
        peer: router,
        known_addresses: vec![addr.clone()],
    };
    let alice_dir = tempfile::tempdir().unwrap();
    let bob_dir = tempfile::tempdir().unwrap();
    let bob_id = IdentityKeyPair::generate(&mut OsRng);
    initial_claim(&bob_id, "username", bob_dir.path());
    let mut bob = phone(&bob_id, bob_dir.path());
    let bob_peer = bob.local_peer_id();
    bob.command(dial()).unwrap();
    wait_for(&mut bob, "ordinary HOP peer", |e| {
        matches!(e,P2pEvent::PeerIdentified {peer,supports_chain_sync:false} if peer==router)
            .then_some(())
    })
    .await;
    bob.command(Command::ConfigureInternet {
        enabled: true,
        username: Some("username".into()),
    })
    .unwrap();
    wait_for(&mut bob, "public reservation", |e| match e {
        P2pEvent::ListeningOn(a) if a.iter().any(|p| p == Protocol::P2pCircuit) => Some(a),
        _ => None,
    })
    .await;
    tokio::time::sleep(Duration::from_secs(4)).await;
    let alice_id = IdentityKeyPair::generate(&mut OsRng);
    let mut alice = phone(&alice_id, alice_dir.path());
    let keys = cards(&bob, &bob_id);
    if !cold_start {
        alice.command(dial()).unwrap();
        wait_for(&mut alice, "discovery router", |e| {
            matches!(e,P2pEvent::PeerIdentified {peer,..} if peer==router).then_some(())
        })
        .await;
    }
    alice
        .command(Command::ConfigureInternet {
            enabled: true,
            username: None,
        })
        .unwrap();
    alice
        .command(Command::FindInternetUsername {
            username: "Username".into(),
        })
        .unwrap();
    let other = if cold_start {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let (entry, endpoint, other) =
            public_router_with_bootstrap(Some((router, addr.clone()))).await;
        alice
            .command(Command::Dial {
                peer: entry,
                known_addresses: vec![endpoint],
            })
            .unwrap();
        Some(other)
    } else {
        None
    };
    wait_for(&mut alice, "verified username sync over a circuit", |e| {
        matches!(e,P2pEvent::ChainSyncCompleted{peer,height:1} if peer==bob_peer).then_some(())
    })
    .await;
    alice
        .command(Command::QueryUsernameOwner {
            username: "username".into(),
        })
        .unwrap();
    let owner = wait_for(&mut alice, "ledger owner", |e| match e {
        P2pEvent::UsernameOwnerResolved {
            owner_public_key, ..
        } => Some(owner_public_key),
        _ => None,
    })
    .await;
    assert_eq!(owner, bob_id.public_key().to_bytes());
    if let Some(other) = other {
        exchange(alice, bob, alice_id, bob_id, keys).await;
        other.abort();
        task.abort();
        return;
    }
    bob.command(Command::ConfigureInternet {
        enabled: false,
        username: None,
    })
    .unwrap();
    wait_for(&mut bob, "withdraw route", |e| match e {
        P2pEvent::ListenAddressExpired(a) if a.iter().any(|p| p == Protocol::P2pCircuit) => {
            Some(())
        }
        _ => None,
    })
    .await;
    task.abort();
}

#[tokio::test]
async fn public_provider_key_only_contact_and_reply() {
    internet_qr(false, false).await
}

#[tokio::test]
async fn public_provider_qr_route_without_directory_and_reply() {
    internet_qr(true, false).await
}

#[tokio::test]
async fn expired_qr_falls_back_to_live_provider_without_reverse_scan() {
    internet_qr(false, true).await
}

async fn internet_qr(with_hint: bool, stale: bool) {
    let (router, addr, task) = public_router().await;
    let dial = || Command::Dial {
        peer: router,
        known_addresses: vec![addr.clone()],
    };
    let alice_dir = tempfile::tempdir().unwrap();
    let bob_dir = tempfile::tempdir().unwrap();
    let alice_id = IdentityKeyPair::generate(&mut OsRng);
    let bob_id = IdentityKeyPair::generate(&mut OsRng);
    let mut bob = phone(&bob_id, bob_dir.path());
    let keys = cards(&bob, &bob_id);
    bob.command(Command::ConfigureInternet {
        enabled: true,
        username: None,
    })
    .unwrap();
    bob.command(dial()).unwrap();
    let path = wait_for(&mut bob, "standard HOP reservation", |e| match e {
        P2pEvent::ListeningOn(a) if a.iter().any(|p| p == Protocol::P2pCircuit) => Some(a),
        _ => None,
    })
    .await;
    let mut alice = phone(&alice_id, alice_dir.path());
    let peer = identity::peer_id_from_public_key(&bob_id.public_key().to_bytes()).unwrap();
    let mut previous_router = None;
    let known_addresses = if with_hint {
        // No listeners, public discovery or DHT bootstrap on the scanner.
        vec![path]
    } else {
        alice.command(dial()).unwrap();
        wait_for(&mut alice, "discover router", |e| {
            matches!(e,P2pEvent::PeerIdentified{peer,..} if peer==router).then_some(())
        })
        .await;
        alice
            .command(Command::ConfigureInternet {
                enabled: true,
                username: None,
            })
            .unwrap();
        tokio::time::sleep(Duration::from_secs(4)).await;
        if stale {
            // The QR still names Bob but his old relay is no longer reachable.
            let (old, endpoint, old_task) = public_router().await;
            previous_router = Some(old_task);
            vec![endpoint
                .with(Protocol::P2p(old))
                .with(Protocol::P2pCircuit)
                .with(Protocol::P2p(peer))]
        } else {
            vec![]
        }
    };
    alice
        .command(Command::Dial {
            peer,
            known_addresses,
        })
        .unwrap();
    wait_for(&mut alice, "contact by key", |e| {
        matches!(e, P2pEvent::PeerConnected(p) if p==peer).then_some(())
    })
    .await;
    exchange(alice, bob, alice_id, bob_id, keys).await;
    if let Some(task) = previous_router {
        task.abort()
    }
    task.abort();
}

mod https;
