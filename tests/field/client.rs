//! End-to-end client fixture. Each process knows just its own key and one entry point.
//! No test interfaces in the node, no shared identity, address book or ledger.
#[cfg(test)]
use crate as spiritchat_p2p_core;
use rand_core::OsRng;
use spiritchat_crypto_core::{
    handshake,
    identity::{AgreementKeyPair, IdentityKeyPair},
    prekey::{PrekeyBundle, PrekeyStore},
    ratchet::{envelope, DoubleRatchet},
};
use spiritchat_ledger_core::{Block, Transaction};
#[cfg(not(test))]
use spiritchat_p2p_core::NetworkConfig;
use spiritchat_p2p_core::{peer_id_from_public_key, Command, P2pEvent as Event, P2pNode, PeerId};
use std::{collections::HashSet, time::Duration};

const NAME: &str = "fieldtest";
const CARD: &[u8] = b"spiritchat-contact-card-v1";

async fn next(node: &mut P2pNode) -> Event {
    let e = node.next_event().await.expect("node stopped");
    match &e {
        Event::DialFailed { reason, .. }
        | Event::AddressAnnouncementFailed { reason }
        | Event::RelayReservationFailed { reason } => eprintln!("Route: {reason}"),
        Event::InternetSearch { stage, .. } => println!("Search {stage}"),
        Event::ChainSyncCompleted { height, .. } => println!("Ledger {height}"),
        Event::BlobFetchFailed { reason, .. } | Event::EnvelopeDeliveryFailed { reason, .. } => {
            panic!("{reason}")
        }
        Event::PeerDiscoveredLocally(_) => panic!("local discovery is disabled"),
        _ => (),
    }
    e
}

async fn receive(node: &mut P2pNode) -> (PeerId, Vec<u8>) {
    loop {
        if let Event::EnvelopeReceived { from, bytes } = next(node).await {
            return (from, bytes);
        }
    }
}

async fn recipient(mut node: P2pNode, id: IdentityKeyPair) {
    let agreement = AgreementKeyPair::generate(&mut OsRng);
    let mut keys = PrekeyStore::generate(&id, &mut OsRng, 2);
    let bundle = keys.live_contact_bundle(id.public_key(), agreement.sign_with(&id), &mut OsRng);
    node.command(Command::SetSingleUseBlobs {
        id: CARD.to_vec(),
        values: vec![bundle.to_bytes()],
    })
    .unwrap();
    let transaction =
        Transaction::new_claim(&id, NAME, 1, Block::genesis().hash(), [1; 8]).unwrap();
    node.command(Command::SubmitUsernameClaim { transaction })
        .unwrap();
    node.command(Command::StartMining {
        public_key: id.public_key().to_bytes(),
    })
    .unwrap();
    node.command(Command::ConfigureInternet {
        enabled: true,
        username: Some(NAME.into()),
    })
    .unwrap();
    let (mut claimed, mut reserved, mut published) = (false, false, false);
    while !(claimed && reserved && published) {
        match next(&mut node).await {
            Event::UsernameClaimResult { queued, .. } => assert!(queued),
            Event::NewBlockMined { .. } => {
                node.command(Command::StopMining).unwrap();
                node.command(Command::QueryUsernameOwner {
                    username: NAME.into(),
                })
                .unwrap();
            }
            Event::UsernameOwnerResolved {
                owner_public_key, ..
            } => {
                assert_eq!(owner_public_key, id.public_key().to_bytes());
                claimed = true;
                println!("Verified local claim");
            }
            Event::ListeningOn(a) if a.to_string().contains("/p2p-circuit") => {
                reserved = true;
                println!("Reserved circuit");
            }
            Event::AddressesAnnounced if reserved => published = true,
            _ => (),
        }
    }
    println!("READY");
    let (from, bytes) = receive(&mut node).await;
    assert_eq!(bytes[0], 0);
    let end = 3 + usize::from(u16::from_be_bytes([bytes[1], bytes[2]]));
    let initial = handshake::InitialMessage::from_bytes(&bytes[3..end]).unwrap();
    assert_eq!(
        peer_id_from_public_key(&initial.initiator_identity.to_bytes()).unwrap(),
        from
    );
    let secret = handshake::respond(&agreement, &mut keys, &initial).unwrap();
    let mut session = DoubleRatchet::init_responder(&secret, keys.clone_signed_prekey_secret());
    let (header, ciphertext) = envelope::decode(&bytes[end..]).unwrap();
    assert_eq!(
        session.decrypt(&header, ciphertext, b"").unwrap(),
        b"field hello"
    );
    println!("Recipient authenticated and decrypted first message");
    let (header, ciphertext) = session.encrypt(b"field reply", b"").unwrap();
    node.command(Command::SendEnvelope {
        to: from,
        bytes: envelope::encode(&header, &ciphertext),
    })
    .unwrap();
    loop {
        if matches!(next(&mut node).await,Event::EnvelopeDelivered{to} if to==from) {
            break;
        }
    }
}

async fn sender(mut node: P2pNode, id: IdentityKeyPair) {
    node.command(Command::ConfigureInternet {
        enabled: true,
        username: None,
    })
    .unwrap();
    node.command(Command::FindInternetUsername {
        username: NAME.into(),
    })
    .unwrap();
    let mut connected = HashSet::new();
    let mut tick = tokio::time::interval(Duration::from_secs(3));
    let mut contact = None;
    let peer = loop {
        tokio::select! {
            _=tick.tick()=> {
                if let Some(peer)=contact {
                    node.command(Command::Dial{peer,known_addresses:vec![]}).unwrap();
                } else {
                    node.command(Command::QueryUsernameOwner{username:NAME.into()}).unwrap();
                }
            },
            event=next(&mut node)=>match event {
                Event::UsernameOwnerResolved{username,owner_public_key,claimed_at_height} if username==NAME=>{
                    assert_eq!(claimed_at_height,1);
                    contact=Some(peer_id_from_public_key(&owner_public_key).unwrap());
                    println!("Sender verified username from ledger");
                    tick.reset_immediately();
                }
                Event::PeerConnected(p)=>{connected.insert(p);}
                Event::PeerDisconnected(p)=>{connected.remove(&p);}
                _=>()
            }
        }
        if let Some(p) = contact.filter(|p| connected.contains(p)) {
            break p;
        }
    };
    node.command(Command::FetchBlob {
        peer,
        id: CARD.to_vec(),
    })
    .unwrap();
    let bundle = loop {
        if let Event::BlobFetched { peer: p, id, bytes } = next(&mut node).await {
            if p == peer && id == CARD {
                break PrekeyBundle::from_bytes(&bytes).unwrap();
            }
        }
    };
    bundle.verify().unwrap();
    assert_eq!(
        peer_id_from_public_key(&bundle.identity.to_bytes()).unwrap(),
        peer
    );
    let agreement = AgreementKeyPair::generate(&mut OsRng);
    let start = handshake::initiate(&mut OsRng, &id, &agreement, &bundle).unwrap();
    let mut session = DoubleRatchet::init_initiator(
        &mut OsRng,
        &start.shared_secret,
        bundle.signed_prekey.public,
    );
    let (header, ciphertext) = session.encrypt(b"field hello", b"").unwrap();
    let initial = start.initial_message.to_bytes();
    let mut bytes = vec![0];
    bytes.extend(u16::try_from(initial.len()).unwrap().to_be_bytes());
    bytes.extend(initial);
    bytes.extend(envelope::encode(&header, &ciphertext));
    node.command(Command::SendEnvelope { to: peer, bytes })
        .unwrap();
    let (from, bytes) = receive(&mut node).await;
    assert_eq!(from, peer);
    let (header, ciphertext) = envelope::decode(&bytes).unwrap();
    assert_eq!(
        session.decrypt(&header, ciphertext, b"").unwrap(),
        b"field reply"
    );
    println!("Sender decrypted reply");
    // Keep transport alive for the acknowledgement to reach the recipient.
    tokio::time::sleep(Duration::from_secs(1)).await;
}

#[cfg(not(test))]
#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1);
    let role = args.next().unwrap();
    let seed = args.next();
    assert!(args.next().is_none());
    let dir = tempfile::tempdir().unwrap();
    let id = IdentityKeyPair::generate(&mut OsRng);
    let node = P2pNode::spawn_network(
        id.to_bytes(),
        dir.path().join("ledger.redb"),
        NetworkConfig {
            mdns: false,
            bootstrap: vec![],
            ..Default::default()
        },
    )
    .unwrap();
    assert!(node.network().bootstrap().is_empty());
    if role == "volunteer" {
        assert!(seed.is_none());
        let mut node = node;
        let control = node.network();
        assert!(!control.volunteer_status().requested);
        control.set_volunteer_relay(true).unwrap();
        let mut tcp = None;
        let mut announced = false;
        let mut forwarded = false;
        loop {
            tokio::select! {
                e = node.next_event() => match e.expect("helper stopped") {
                    Event::ListeningOn(a) if a.to_string().starts_with("/ip4/10.72.1.1/tcp/") => {
                        tcp = Some(a.to_string());
                    }
                    _ => {}
                },
                _ = tokio::time::sleep(Duration::from_millis(100)) => {}
            }
            let status = control.volunteer_status();
            if status.enabled && !announced {
                if let Some(address) = &tcp {
                    println!("CLIENT {} {}", node.local_peer_id(), address.rsplit('/').next().unwrap());
                    announced = true;
                }
            }
            if status.accepted > 0 && !forwarded {
                println!("Volunteer carried circuit");
                forwarded = true;
            }
        }
    }
    // Simulated OS service resolution, followed by real transport + Identify.
    node.network().observe_lan_peer(seed.unwrap().parse().unwrap()).unwrap();
    exchange(role, node, id).await;
}

// Built only in the Rust unit test executable. The release CLI and apps
// have no test root, trust override, or dependency on these variables.
#[cfg(test)]
#[tokio::test]
#[ignore = "run via tests/field/run.sh wss inside the disposable network namespaces"]
async fn wss_client() {
    use libp2p::websocket::tls;
    let role = std::env::var("FIELD_ROLE").unwrap();
    let endpoint = std::env::var("FIELD_ENDPOINT").unwrap();
    let root = std::fs::read(std::env::var_os("FIELD_CA").unwrap()).unwrap();
    let mut tls = tls::Config::builder();
    tls.add_trust(&tls::Certificate::new(root)).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let id = IdentityKeyPair::generate(&mut OsRng);
    let node = super::first_contact::phone_with_tls(&id, dir.path(), Some(tls.finish()));
    // Like a mobile client with all three operator addresses, no inbound path.
    let tcp = endpoint.replace("/tcp/443/wss/", "/tcp/41417/");
    let quic = endpoint.replace("/tcp/443/wss/", "/udp/41417/quic-v1/");
    node.network()
        .set_bootstrap(vec![
            tcp.parse().unwrap(),
            quic.parse().unwrap(),
            endpoint.parse().unwrap(),
        ])
        .unwrap();
    exchange(role, node, id).await;
    let cache = std::fs::read_to_string(dir.path().join("ledger.peers")).unwrap();
    assert!(
        cache.contains(&endpoint),
        "no authenticated WSS route in cache"
    );
    println!("Verified WSS/443");
}

async fn exchange(role: String, node: P2pNode, id: IdentityKeyPair) {
    tokio::time::timeout(Duration::from_secs(100), async {
        match role.as_str() {
            "recipient" => recipient(node, id).await,
            "sender" => sender(node, id).await,
            _ => panic!("invalid role"),
        }
    })
    .await
    .expect("field test timed out");
}
