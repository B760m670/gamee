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
    let seed = identity.to_bytes();
    let mut swarm = build_swarm(identity::keypair_from_seed(&seed).unwrap(), false).unwrap();
    swarm.behaviour_mut().mdns = None.into();
    let local_peer_id = *swarm.local_peer_id();
    let (secret, public) = mix::routing_keypair_from_seed(&seed);
    let (command_tx, commands) = mpsc::unbounded_channel();
    let (events, event_rx) = mpsc::unbounded_channel();
    let task = tokio::spawn(run_event_loop(
        swarm,
        ChainStore::open(&dir.join("ledger.redb")).unwrap(),
        mailbox::MailboxStore::open(&dir.join("mailbox.redb")).unwrap(),
        secret,
        public,
        commands,
        events,
    ));
    P2pNode {
        local_peer_id,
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
    let bob_agreement = AgreementKeyPair::generate(&mut OsRng);
    let mut prekeys = PrekeyStore::generate(&bob_id, &mut OsRng, 2);
    let card_id = b"spiritchat-contact-card-v1".to_vec();
    let mut bob = phone(&bob_id, bob_dir.path());
    let values = (0..2)
        .map(|_| {
            prekeys
                .live_contact_bundle(
                    bob_id.public_key(),
                    bob_agreement.sign_with(&bob_id),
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
}
