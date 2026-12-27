//! Real sockets, real redb, no mDNS, loopback-only seed addresses.
use spiritchat_p2p_core::{
    Command, Multiaddr, NetworkConfig, P2pEvent, P2pNode, PeerId, PRIVATE_DHT_PROTOCOL,
};
use tempfile::TempDir;
use tokio::time::{timeout, Duration};

fn start(seed: u8, dir: &TempDir, bootstrap: Vec<Multiaddr>, listen_port: Option<u16>) -> P2pNode {
    P2pNode::spawn_network(
        [seed; 32],
        dir.path().join("ledger.redb"),
        NetworkConfig {
            mdns: false,
            bootstrap,
            listen_port,
            serve_circuits: false,
        },
    )
    .unwrap()
}
async fn address(n: &mut P2pNode) -> Multiaddr {
    timeout(Duration::from_secs(6), async {
        loop {
            if let Some(P2pEvent::ListeningOn(addr)) = n.next_event().await {
                if addr.to_string().starts_with("/ip4/127.0.0.1/tcp/") {
                    return addr.with_p2p(n.local_peer_id()).unwrap();
                }
            }
        }
    })
    .await
    .expect("listener")
}
async fn identified(n: &mut P2pNode, expected: PeerId) {
    timeout(Duration::from_secs(22), async {
        loop {
            if let Some(P2pEvent::PeerIdentified { peer, .. }) = n.next_event().await {
                if peer == expected {
                    break;
                }
            }
        }
    })
    .await
    .expect("independent peer not reached")
}
async fn stop(mut n: P2pNode) {
    n.command(Command::Shutdown).unwrap();
    timeout(Duration::from_secs(5), async {
        while n.next_event().await.is_some() {}
    })
    .await
    .unwrap()
}
#[tokio::test]
async fn pins_are_atomic_identity_bound_and_persistent() {
    assert!(spiritchat_p2p_core::public_dht_bootstrap_addresses().is_empty());
    assert_ne!(PRIVATE_DHT_PROTOCOL.as_ref(), "/ipfs/kad/1.0.0");
    let (da, db) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let mut a = start(50, &da, vec![], None);
    let mut b = start(51, &db, vec![], None);
    let addr = address(&mut a).await;
    let net = b.network();
    net.set_bootstrap(vec![addr.clone(), addr.clone()]).unwrap();
    assert!(net.set_bootstrap(vec![address(&mut b).await]).is_err());
    assert!(net
        .set_bootstrap(vec!["/ip4/127.0.0.1/tcp/7777".parse().unwrap()])
        .is_err());
    assert!(net.set_bootstrap(vec![addr.clone(); 33]).is_err());
    assert_eq!(net.bootstrap(), vec![addr.clone()]);
    identified(&mut b, a.local_peer_id()).await;
    stop(b).await;
    let mut b = start(51, &db, vec![], None);
    assert_eq!(b.network().bootstrap(), vec![addr]);
    identified(&mut b, a.local_peer_id()).await;
    stop(b).await;
    stop(a).await;
}

#[tokio::test]
async fn alternative_discovered_by_kad_survives_loss_of_seed_and_cold_restart() {
    let dirs: Vec<_> = (0..4).map(|_| TempDir::new().unwrap()).collect();
    let mut seed = start(61, &dirs[0], vec![], None);
    let first = address(&mut seed).await;
    let mut alt = start(62, &dirs[1], vec![first.clone()], None);
    let alternative = address(&mut alt).await;
    let alt_id = alt.local_peer_id();
    identified(&mut seed, alt_id).await;
    let mut client = start(63, &dirs[2], vec![first], None);
    // No explicit introduction to alt, no public discovery.
    identified(&mut client, alt_id).await;
    stop(seed).await;
    stop(client).await;
    assert!(std::fs::read_to_string(dirs[2].path().join("ledger.peers"))
        .unwrap()
        .contains(&alt_id.to_string()));
    let mut client = start(63, &dirs[2], vec![], None);
    identified(&mut client, alt_id).await;
    let mut newcomer = start(64, &dirs[3], vec![alternative], None);
    identified(&mut newcomer, alt_id).await;
    let mut lobby = alt.subscribe("games/lobby/1").await.unwrap();
    let wrong = client.subscribe("other/v1").await.unwrap();
    assert!(wrong.send(alt_id, vec![0]).await.is_err());
    let sender = newcomer.subscribe("games/lobby/1").await.unwrap();
    assert!(sender.send(alt_id, vec![0; 65537]).await.is_err());
    sender.send(alt_id, b"join".to_vec()).await.unwrap();
    let packet = timeout(Duration::from_secs(4), lobby.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(packet.from, newcomer.local_peer_id());
    assert_eq!(packet.bytes, b"join");
    drop((lobby, wrong, sender));
    stop(client).await;
    stop(newcomer).await;
    stop(alt).await;
}

#[tokio::test]
async fn automatic_reconnect_after_partition() {
    let (da, db) = (TempDir::new().unwrap(), TempDir::new().unwrap());
    let mut a = start(70, &da, vec![], None);
    let peer = a.local_peer_id();
    let addr = address(&mut a).await;
    let port = addr
        .to_string()
        .split('/')
        .nth(4)
        .unwrap()
        .parse::<u16>()
        .unwrap();
    let mut b = start(71, &db, vec![addr], None);
    identified(&mut b, peer).await;
    stop(a).await;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let a = start(70, &da, vec![], Some(port));
    identified(&mut b, peer).await;
    stop(a).await;
    stop(b).await;
}
