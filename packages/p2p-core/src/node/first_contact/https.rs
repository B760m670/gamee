use super::*;

// Neither node has a listener, peer address, mDNS or a bootstrap peer.
async fn link_pair(live: bool) {
    use serde_json::{json, Value};
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let alice_id = IdentityKeyPair::generate(&mut OsRng);
    let bob_id = IdentityKeyPair::generate(&mut OsRng);
    let name = format!("field{:016x}", rand::random::<u64>());
    initial_claim(&bob_id, &name, b.path());
    let mut alice = phone(&alice_id, a.path());
    let bob = phone(&bob_id, b.path());
    let controls = [alice.network(), bob.network()];
    for c in &controls {
        assert!(c.bootstrap().is_empty());
        assert!(c.link_exchange("", false).unwrap().is_empty());
    }
    let keys = cards(&bob, &bob_id);
    let peer = bob.local_peer_id();
    bob.command(Command::ConfigureInternet {
        enabled: true,
        username: Some(name.clone()),
    })
    .unwrap();
    alice
        .command(Command::ConfigureInternet {
            enabled: true,
            username: None,
        })
        .unwrap();
    alice
        .command(Command::FindInternetUsername {
            username: name.clone(),
        })
        .unwrap();
    let session = async {
        wait_for(&mut alice, "sync via HTTPS", |e| {
            matches!(e,P2pEvent::ChainSyncCompleted{peer:p,height:1} if p==peer).then_some(())
        })
        .await;
        alice
            .command(Command::QueryUsernameOwner {
                username: name.clone(),
            })
            .unwrap();
        let owner = wait_for(&mut alice, "name verification", |e| match e {
            P2pEvent::UsernameOwnerResolved {
                owner_public_key, ..
            } => Some(owner_public_key),
            _ => None,
        })
        .await;
        assert_eq!(owner, bob_id.public_key().to_bytes());
        println!("Verified name via local ledger");
        exchange(alice, bob, alice_id, bob_id, keys).await;
        println!("Verified encrypted first contact, receipt and reply");
    };
    let pumps = async {
        let mut clients = live.then(|| [Client::new(), Client::new()]);
        let started = std::time::Instant::now();
        let mut previous = [String::new(), String::new()];
        let mut matched = false;
        loop {
            tokio::time::sleep(Duration::from_millis(if live { 170 } else { 8 })).await;
            let req: Vec<_> = controls
                .iter()
                .enumerate()
                .map(|(i, c)| c.link_exchange(&previous[i], false).unwrap())
                .collect();
            if req.iter().any(String::is_empty) {
                continue;
            }
            assert!(!req
                .iter()
                .any(|r| r.contains(&name) || r.contains("hello from Alice")));
            if let Some([ca, cb]) = clients.take() {
                let ((ca, a), (cb, b)) =
                    tokio::join!(ca.post(req[0].clone()), cb.post(req[1].clone()));
                clients = Some([ca, cb]);
                if std::env::var_os("SPIRIT_LINK_TIMING").is_some() {
                    eprintln!(
                        "{:?} response sizes: {}, {}",
                        started.elapsed(),
                        a.len(),
                        b.len()
                    );
                }
                previous = [a, b];
                continue;
            }
            let req: Vec<Value> = req
                .iter()
                .map(|s| serde_json::from_str(s).unwrap())
                .collect();
            if !matched {
                assert_eq!(req[1]["tag"].as_str().unwrap().len(), 64);
                assert_eq!(
                    req[0]["want"],
                    format!("n:{}", req[1]["tag"].as_str().unwrap())
                );
                matched = true;
            }
            for i in 0..2 {
                let other = &req[1 - i];
                let mut frame = other["frames"]
                    .get(0)
                    .cloned()
                    .unwrap_or_else(|| json!({"n":0,"ack":0,"data":""}));
                frame["peer"] = other["peer"].clone();
                frame["id"] = json!("0123456789abcdef0123456789abcdef");
                previous[i] = json!({"rooms":[frame]}).to_string();
            }
        }
    };
    tokio::select! { _=session=>(),_=pumps=>unreachable!() }
    for c in controls {
        let stop = c.link_exchange("", true).unwrap();
        if live && !stop.is_empty() {
            Client::new().post(stop).await;
        }
        assert!(c.bootstrap().is_empty());
    }
}

#[tokio::test]
async fn no_address_lookup_and_encrypted_reply_over_opaque_pipes() {
    link_pair(false).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "explicit live check with ephemeral identities, Node 24 and public HTTPS"]
async fn live_spirit_link() {
    assert_eq!(std::env::var("SPIRIT_LINK_LIVE").as_deref(), Ok("1"));
    link_pair(true).await
}

struct Client {
    process: std::process::Child,
    out: std::io::BufReader<std::process::ChildStdout>,
}
impl Client {
    fn new() -> Self {
        use std::process::{Command, Stdio};
        let mut process = Command::new("node")
            .args(["--use-env-proxy", "../../tests/field/link.mjs"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let out = std::io::BufReader::new(process.stdout.take().unwrap());
        Self { process, out }
    }
    async fn post(mut self, body: String) -> (Self, String) {
        use std::io::{BufRead, Write};
        tokio::task::spawn_blocking(move || {
            writeln!(self.process.stdin.as_mut().unwrap(), "{body}").unwrap();
            let mut reply = String::new();
            assert!(self.out.read_line(&mut reply).unwrap() > 0);
            (self, reply)
        })
        .await
        .unwrap()
    }
}
impl Drop for Client {
    fn drop(&mut self) {
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}
