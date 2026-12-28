//! A fresh node discovers a standing relay through an independent DHT-only
//! peer, reserves a circuit, and submits a mailbox deposit.

use std::time::Duration;

use futures::StreamExt;
use libp2p::{
    identify, kad, noise, swarm::SwarmEvent, tcp, yamux, Multiaddr, PeerId, SwarmBuilder,
};
use spiritchat_p2p_core::{Command, P2pEvent, P2pNode};

const WAIT_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(libp2p::swarm::NetworkBehaviour)]
struct TestDht {
    kad: kad::Behaviour<kad::store::MemoryStore>,
    identify: identify::Behaviour,
}

async fn dht_hub(scoped: bool) -> (PeerId, Multiaddr, tokio::task::JoinHandle<()>) {
    let mut hub = SwarmBuilder::with_new_identity()
        .with_tokio()
        .with_tcp(
            tcp::Config::default(),
            noise::Config::new,
            yamux::Config::default,
        )
        .unwrap()
        .with_behaviour(move |key| {
            let peer = key.public().to_peer_id();
            let mut kad = kad::Behaviour::with_config(
                peer,
                kad::store::MemoryStore::new(peer),
                if scoped {
                    kad::Config::new(spiritchat_p2p_core::PRIVATE_DHT_PROTOCOL)
                } else {
                    kad::Config::default()
                },
            );
            kad.set_mode(Some(kad::Mode::Server));
            TestDht {
                kad,
                identify: identify::Behaviour::new(identify::Config::new(
                    "/test-spirit/1".into(),
                    key.public(),
                )),
            }
        })
        .unwrap()
        .build();
    let peer = *hub.local_peer_id();
    hub.listen_on("/ip4/127.0.0.1/tcp/0".parse().unwrap())
        .unwrap();
    let address = tokio::time::timeout(WAIT_TIMEOUT, async {
        loop {
            if let SwarmEvent::NewListenAddr { address, .. } = hub.select_next_some().await {
                return address;
            }
        }
    })
    .await
    .unwrap();
    let task = tokio::spawn(async move {
        loop {
            if let SwarmEvent::Behaviour(TestDhtEvent::Identify(identify::Event::Received {
                peer_id,
                info,
                ..
            })) = hub.select_next_some().await
            {
                for address in info.listen_addrs {
                    hub.behaviour_mut().kad.add_address(&peer_id, address);
                }
            }
        }
    });
    (peer, address, task)
}

async fn wait_for_event(node: &mut P2pNode, mut matches: impl FnMut(P2pEvent) -> bool) {
    tokio::time::timeout(WAIT_TIMEOUT, async {
        while let Some(event) = node.next_event().await {
            if matches(event) {
                return;
            }
        }
        panic!("event stream closed");
    })
    .await
    .expect("expected event did not arrive");
}

#[tokio::test]
async fn a_fresh_node_discovers_a_standing_relay_and_deposits_through_it() {
    let relay_dir = tempfile::tempdir().unwrap();
    let phone_dir = tempfile::tempdir().unwrap();
    let (hub_peer, hub_address, hub_task) = dht_hub(true).await;
    let mut relay = P2pNode::spawn_network(
        [102; 32],
        relay_dir.path().join("ledger.redb"),
        spiritchat_p2p_core::NetworkConfig {
            mdns: false,
            serve_circuits: true,
            ..Default::default()
        },
    )
    .unwrap();
    let mut phone = P2pNode::spawn_network(
        [103; 32],
        phone_dir.path().join("ledger.redb"),
        spiritchat_p2p_core::NetworkConfig {
            mdns: false,
            ..Default::default()
        },
    )
    .unwrap();
    let relay_peer = relay.local_peer_id();

    relay
        .command(Command::Dial {
            peer: hub_peer,
            known_addresses: vec![hub_address.clone()],
        })
        .unwrap();
    wait_for_event(
        &mut relay,
        |event| matches!(event, P2pEvent::PeerIdentified { peer, .. } if peer == hub_peer),
    )
    .await;
    relay.command(Command::AnnouncePublicRelay).unwrap();
    wait_for_event(&mut relay, |event| match event {
        P2pEvent::PublicRelayAnnounced => true,
        P2pEvent::PublicRelayAnnouncementFailed { reason } => {
            panic!("relay announcement failed: {reason}")
        }
        _ => false,
    })
    .await;

    phone
        .command(Command::Dial {
            peer: hub_peer,
            known_addresses: vec![hub_address],
        })
        .unwrap();
    let mut announcements = tokio::time::interval(Duration::from_secs(1));
    let (mut hub_ready, mut discovered, mut mix_ready, mut circuit_ready) =
        (false, false, false, false);
    let result = tokio::time::timeout(WAIT_TIMEOUT, async {
        while !hub_ready || !discovered || !mix_ready || !circuit_ready {
            tokio::select! {
                _ = announcements.tick() => relay.command(Command::AnnounceMixRelay).unwrap(),
                Some(event) = phone.next_event() => match event {
                    P2pEvent::PeerIdentified { peer, supports_chain_sync: false } if peer == hub_peer => {
                        hub_ready = true;
                        phone.command(Command::DiscoverPublicRelays).unwrap();
                    }
                    P2pEvent::PublicRelayDiscovered { peer } if peer == relay_peer => discovered = true,
                    P2pEvent::MixRelayDiscovered { peer } if peer == relay_peer => mix_ready = true,
                    P2pEvent::ListeningOn(address) if address.to_string().contains("/p2p-circuit") => circuit_ready = true,
                    P2pEvent::RelayReservationFailed { reason } => panic!("relay reservation failed: {reason}"),
                    _ => {}
                },
            }
        }
    }).await;
    assert!(
        result.is_ok(),
        "hub={hub_ready}, provider={discovered}, mix={mix_ready}, circuit={circuit_ready}"
    );

    let (receipt, accepted) = tokio::sync::oneshot::channel();
    phone
        .command(Command::DepositToMailbox {
            first_hop_receipt: Some(receipt),
            shared_material: b"test pairwise mailbox key".to_vec(),
            envelope: b"opaque encrypted envelope".to_vec(),
        })
        .unwrap();
    tokio::time::timeout(WAIT_TIMEOUT, accepted)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    wait_for_event(&mut relay, |event| {
        matches!(event, P2pEvent::MailboxDepositStored)
    })
    .await;
    hub_task.abort();
}

#[tokio::test]
async fn default_kademlia_peer_cannot_seed_private_discovery() {
    let dir = tempfile::tempdir().unwrap();
    let (peer, address, hub) = dht_hub(false).await;
    let mut node = P2pNode::spawn_network(
        [79; 32],
        dir.path().join("ledger.redb"),
        spiritchat_p2p_core::NetworkConfig {
            bootstrap: vec![address.with_p2p(peer).unwrap()],
            mdns: false,
            ..Default::default()
        },
    )
    .unwrap();
    wait_for_event(
        &mut node,
        |event| matches!(event, P2pEvent::PeerIdentified { peer: id, .. } if id == peer),
    )
    .await;
    node.command(Command::AnnouncePublicRelay).unwrap();
    assert!(tokio::time::timeout(
        Duration::from_secs(2),
        wait_for_event(&mut node, |event| matches!(
            event,
            P2pEvent::PublicRelayAnnounced | P2pEvent::PublicRelayAnnouncementFailed { .. }
        ))
    )
    .await
    .is_err());
    assert!(!dir.path().join("ledger.peers").exists());
    hub.abort();
}
