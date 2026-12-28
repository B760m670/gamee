//! A newcomer only knows a regular, non-relaying chat client. The helper
//! opts in once. No mDNS, manual provider commands or operator binaries.
use spiritchat_p2p_core::{Command, Multiaddr, NetworkConfig, P2pEvent, P2pNode};
use std::time::Duration;
use tempfile::TempDir;
use tokio::time::timeout;

fn chat(seed: u8, home: &TempDir, bootstrap: Vec<Multiaddr>) -> P2pNode {
    P2pNode::spawn_network(
        [seed; 32],
        home.path().join("ledger.redb"),
        NetworkConfig {
            mdns: false,
            bootstrap,
            ..Default::default()
        },
    )
    .unwrap()
}

async fn next(node: &mut P2pNode) -> P2pEvent {
    node.next_event()
        .await
        .expect("client stopped unexpectedly")
}

#[tokio::test]
async fn a_new_client_automatically_discovers_and_keeps_an_unlisted_volunteer() {
    let dirs: Vec<_> = (0..4).map(|_| tempfile::tempdir().unwrap()).collect();
    let mut neighbor = chat(73, &dirs[0], vec![]);
    let anchor = timeout(Duration::from_secs(5), async {
        loop {
            if let P2pEvent::ListeningOn(a) = next(&mut neighbor).await {
                if a.to_string().starts_with("/ip4/127.0.0.1/tcp/") {
                    break a.with_p2p(neighbor.local_peer_id()).unwrap();
                }
            }
        }
    })
    .await
    .expect("neighbor did not start");
    assert!(!neighbor.network().volunteer_status().requested);

    let mut helper = chat(74, &dirs[1], vec![anchor.clone()]);
    let control = helper.network();
    let id = helper.local_peer_id();
    control.set_volunteer_relay(true).unwrap();
    timeout(Duration::from_secs(30), async {
        while !matches!(next(&mut helper).await, P2pEvent::PublicRelayAnnounced) {}
    })
    .await
    .expect("the volunteer did not advertise in the private DHT");

    let mut newcomer = chat(75, &dirs[2], vec![anchor]);
    let mut discovered = false;
    let mut reservation = None;
    let result = timeout(Duration::from_secs(30), async {
        while !discovered || reservation.is_none() {
            match next(&mut newcomer).await {
                P2pEvent::PublicRelayDiscovered { peer } if peer == id => discovered = true,
                P2pEvent::ListeningOn(a)
                    if a.to_string().contains(&format!("/p2p/{id}/p2p-circuit/")) =>
                {
                    reservation = Some(a)
                }
                _ => {}
            }
        }
    })
    .await;
    assert!(
        result.is_ok(),
        "discovered={discovered}, reservation={reservation:?}"
    );
    let route = reservation.unwrap();
    let first = neighbor.local_peer_id();
    neighbor.command(Command::Shutdown).unwrap();
    timeout(Duration::from_secs(10), async {
        loop {
            match next(&mut newcomer).await {
                P2pEvent::PeerDisconnected(p) if p == first => break,
                P2pEvent::ListenAddressExpired(a) if a == route => panic!("premature expiry"),
                _ => {}
            }
        }
    })
    .await
    .expect("the first peer did not go offline");
    assert!(control.volunteer_status().reservations >= 1);
    // A fourth, entirely fresh client gets only the resulting circuit
    // address, as in an invitation. Prove it actually works after losing
    // the original seed, not just that a listener is still in the cache.
    let mut caller = chat(76, &dirs[3], vec![]);
    let target = newcomer.local_peer_id();
    let before = control.volunteer_status().accepted;
    caller
        .command(Command::Dial {
            peer: target,
            known_addresses: vec![route.clone()],
        })
        .unwrap();
    timeout(Duration::from_secs(15), async {
        while !matches!(next(&mut caller).await, P2pEvent::PeerConnected(p) if p == target) {}
    })
    .await
    .expect("an invitation must still work when the seed is gone");
    assert!(control.volunteer_status().accepted > before);
    // The client only loses the reservation once the helper revokes it.
    control.set_volunteer_relay(false).unwrap();
    timeout(Duration::from_secs(10), async {
        while !matches!(next(&mut newcomer).await, P2pEvent::ListenAddressExpired(a) if a == route)
        {
        }
    })
    .await
    .expect("the volunteer route did not expire");
    assert!(!control.volunteer_status().enabled);
    caller.command(Command::Shutdown).unwrap();
    newcomer.command(Command::Shutdown).unwrap();
    helper.command(Command::Shutdown).unwrap();
}
