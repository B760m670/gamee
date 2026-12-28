//! Common operator runtime for both desktop entry points.
mod blocked_syscall;

use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use spiritchat_p2p_core::{
    NetworkConfig, public_key_bytes_from_seed, Command, Multiaddr, P2pEvent,
    P2pNode, PeerId,
};

/// How often the mix routing key is re-broadcast to the gossip directory.
/// Gossip only reaches peers connected *at broadcast time*, so a standing
/// relay has to keep repeating itself for the benefit of whoever connected
/// since the last round — 30s matches the app's own retrieval-sweep
/// cadence, bounding a fresh peer's time-to-usable-relay to about one tick.
const MIX_RELAY_ANNOUNCE_INTERVAL: Duration = Duration::from_secs(30);

/// How often the current listen addresses are re-published to the DHT
/// rendezvous record (records expire; same reason the app re-announces).
const ADDRESS_ANNOUNCE_INTERVAL: Duration = Duration::from_secs(10 * 60);

/// How many dial failures are printed in full before the log switches to
/// periodic totals. Enough to diagnose a relay that cannot bootstrap —
/// where the first failures are the whole story — without letting a
/// healthy relay's ordinary DHT churn fill the journal.
const DIAL_FAILURES_LOGGED_IN_FULL: u64 = 20;
/// After that, one line per this many failures, so the rate stays visible.
const DIAL_FAILURE_SUMMARY_EVERY: u64 = 500;
/// The same treatment for connections: the first few prove the relay
/// reached the network, and after that a peer count every so often says
/// more than a line per peer.
const PEER_EVENTS_LOGGED_IN_FULL: u64 = 10;

struct Config {
    data_dir: PathBuf,
    port: Option<u16>,
    wss: Option<spiritchat_p2p_core::WssListener>,
    bootstrap: Vec<Multiaddr>,
    cover_traffic: bool,
    /// Share of one core mining may use, 1-100. See `--mine-intensity`.
    mine_intensity: u8,
    mine: bool,
    mdns: bool,
    release_seeds: bool,
    save_bootstrap: bool,
}

const USAGE: &str = "
Spirit Node (preview)
  spirit-node [options]
  --data-dir PATH        Private persistent directory (default ./spirit-node-data)
  --port PORT            Fixed port for TCP and QUIC (default 0, automatic)
  --wss-bind IP:PORT     Extra TLS WebSocket listener, e.g. 0.0.0.0:443
  --wss-cert PATH        PEM certificate chain with IP SAN, leaf first
  --wss-key PATH         PEM private key for the listener, restricted file access
  --bootstrap MULTIADDR  Direct TCP, QUIC or IP-based WSS ending in /p2p/PEER, repeatable
  --save-bootstrap       Replace saved pins with these entries (empty clears pins)
  --no-mdns              Disable LAN discovery
  --no-release-seeds     Ignore the operator addresses bundled in this release
  --mine                 Opt in to ledger mining on one CPU core
  --mine-intensity 1-100 Percentage of that core, default 25
  --cover-traffic        Opt in to cover traffic
  --no-mine / --no-cover-traffic  Disable either option
  --help                 Print this message
The legacy spiritchat-relay executable keeps ./spiritchat-relay-data and enables
mining and cover traffic by default. Both use the same data and network protocols.
";

fn parse_args(legacy: bool) -> Result<Config, String> {
    let mut config = Config {
        data_dir: PathBuf::from(if legacy { "./spiritchat-relay-data" } else { "./spirit-node-data" }),
        port: None,
        wss: None,
        bootstrap: Vec::new(),
        cover_traffic: legacy,
        mine: legacy,
        mdns: true,
        release_seeds: true,
        save_bootstrap: false,
        // A quarter of one core by default rather than all of it. The
        // natural place to run a standing relay is a machine that already
        // does something else, and while miners are few this costs the
        // network nothing — difficulty retargets to whatever rate the
        // miners supply, so claims confirm just as promptly.
        mine_intensity: 25,
    };
    let (mut wss_bind, mut wss_cert, mut wss_key) = (None, None, None);
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--data-dir" => {
                let value = args.next().ok_or("--data-dir needs a path")?;
                config.data_dir = PathBuf::from(value);
            }
            "--port" => {
                let value = args.next().ok_or("--port needs a port number")?;
                config.port = Some(value.parse().map_err(|_| format!("not a valid port: {value}"))?);
            }
            "--wss-bind" => {
                let bind = args.next().ok_or("--wss-bind needs IP:PORT")?;
                wss_bind = Some(bind.parse().map_err(|_| "invalid WSS socket address")?);
            }
            "--wss-cert" => wss_cert = Some(args.next().ok_or("--wss-cert needs a path")?),
            "--wss-key" => wss_key = Some(args.next().ok_or("--wss-key needs a path")?),
            "--bootstrap" => {
                let value = args.next().ok_or("--bootstrap needs a multiaddr")?;
                config.bootstrap.push(value.parse().map_err(|_| format!("not a valid multiaddr: {value}"))?);
            }
            "--save-bootstrap" => config.save_bootstrap = true,
            "--no-mdns" => config.mdns = false,
            "--no-release-seeds" => config.release_seeds = false,
            "--mine" => config.mine = true,
            "--cover-traffic" => config.cover_traffic = true,
            "--no-cover-traffic" => config.cover_traffic = false,
            "--no-mine" => config.mine = false,
            "--mine-intensity" => {
                let value = args.next().ok_or("--mine-intensity needs a percentage")?;
                let percent: u8 = value.parse().map_err(|_| format!("not a percentage: {value}"))?;
                if !(1..=100).contains(&percent) {
                    return Err(format!("--mine-intensity must be between 1 and 100, got {percent}"));
                }
                config.mine_intensity = percent;
            }
            "--help" | "-h" => {
                print!("{USAGE}");
                std::process::exit(0);
            }
            other => return Err(format!("unknown argument: {other}\n\n{USAGE}")),
        }
    }
    config.wss = match (wss_bind, wss_cert, wss_key) {
        (None, None, None) => None,
        (Some(bind), Some(chain), Some(key)) => {
            let chain = std::fs::read(chain).map_err(|e| format!("reading WSS certificate: {e}"))?;
            let key = std::fs::read(key).map_err(|e| format!("reading WSS key: {e}"))?;
            Some(spiritchat_p2p_core::WssListener::from_pem(bind, &chain, &key)
                .map_err(|e| e.to_string())?)
        }
        _ => return Err("supply --wss-bind, --wss-cert and --wss-key together".into()),
    };
    Ok(config)
}

/// Loads the 32-byte identity seed, generating (and persisting) one on
/// first run. The seed *is* this relay's identity — its PeerId, its mix
/// routing key, everything — so it lives in the data dir and never
/// changes across restarts; a relay whose identity churned on every start
/// would invalidate every provider/rendezvous record pointing at it.
fn load_or_create_seed(data_dir: &PathBuf) -> std::io::Result<[u8; 32]> {
    let path = data_dir.join("identity.seed");
    match std::fs::read(&path) {
        Ok(bytes) if bytes.len() == 32 => {
            let mut seed = [0u8; 32];
            seed.copy_from_slice(&bytes);
            Ok(seed)
        }
        Ok(_) => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("{} exists but isn't exactly 32 bytes — refusing to guess; delete it to generate a fresh identity", path.display()),
        )),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            let seed: [u8; 32] = rand::random();
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut file = opts.open(&path)?;
            file.write_all(&seed)?;
            file.sync_all()?;
            Ok(seed)
        }
        Err(err) => Err(err),
    }
}

fn log(message: &str) {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    println!("[{now}] {message}");
    // Piped/service stdout is block-buffered — flush so an operator
    // tailing journald/logs sees lines as they happen, not in bursts.
    let _ = std::io::stdout().flush();
}

async fn shutdown() {
    #[cfg(unix)]
    if let Ok(mut term) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
        tokio::select! {
            _ = term.recv() => return,
            _ = tokio::signal::ctrl_c() => return,
        }
    }
    let _ = tokio::signal::ctrl_c().await;
}

#[tokio::main]
pub async fn run(legacy: bool) {
    // Before anything else, so a host that forbids a system call says so
    // instead of leaving a bare "Bad system call" behind. Costs one
    // `sigaction` and changes nothing on a host that forbids nothing.
    blocked_syscall::report_blocked_syscalls();

    let config = match parse_args(legacy) {
        Ok(config) => config,
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(2);
        }
    };

    if let Err(err) = std::fs::create_dir_all(&config.data_dir) {
        eprintln!("cannot create data dir {}: {err}", config.data_dir.display());
        std::process::exit(1);
    }
    let seed = match load_or_create_seed(&config.data_dir) {
        Ok(seed) => seed,
        Err(err) => {
            eprintln!("cannot load or create the identity seed: {err}");
            std::process::exit(1);
        }
    };

    let options = NetworkConfig {
        bootstrap: config.bootstrap.clone(),
        listen_port: config.port,
        serve_circuits: true,
        mdns: config.mdns,
    };
    let mut node = match P2pNode::spawn_network_with_wss(
        seed, config.data_dir.join("ledger.redb"), options, config.wss,
    ) {
        Ok(node) => node,
        Err(err) => {
            eprintln!("failed to start the P2P node: {err}");
            std::process::exit(1);
        }
    };

    if config.release_seeds {
        if let Err(error) = node.network().use_release_directory() {
            eprintln!("ignoring release seeds: {error}");
        }
    }
    if config.save_bootstrap {
        if let Err(error) = node.network().set_bootstrap(config.bootstrap.clone()) {
            eprintln!("cannot save bootstrap list: {error}");
            std::process::exit(1);
        }
    }
    let shutdown = shutdown();
    tokio::pin!(shutdown);
    log(&format!("standing relay up — peer id {}", node.local_peer_id()));
    log(&format!("data dir: {}", config.data_dir.display()));

    // Deferred internally until the first connection lands (see
    // `needs_dht_peer`), so it's safe to issue immediately.
    let _ = node.command(Command::AnnouncePublicRelay);
    if config.cover_traffic {
        let _ = node.command(Command::SetMixDummyTrafficActive { enabled: true });
    }
    if config.mine {
        // Blocks are attributed to the *public* half of this relay's
        // identity — never the seed, which is its private key and would be
        // published to the network in every block header we mined.
        match public_key_bytes_from_seed(&seed) {
            Ok(public_key) => {
                let _ = node.command(Command::SetMiningIntensity { percent: config.mine_intensity });
                let _ = node.command(Command::StartMining { public_key });
                log(&format!(
                    "mining the @username ledger at {}% of one core (--mine-intensity to change, --no-mine to disable)",
                    config.mine_intensity
                ));
            }
            Err(err) => {
                // Not fatal: a relay that can't mine is still a useful relay,
                // and refusing to start would take message delivery down over
                // a feature that is strictly additive.
                log(&format!("not mining — cannot derive this relay's public key: {err}"));
            }
        }
    } else {
        log("mining disabled (--no-mine) — this relay won't confirm @username claims");
    }

    let mut listen_addresses: Vec<Multiaddr> = Vec::new();
    // Counters behind the log rate limits — see the constants above.
    let mut dial_failures: u64 = 0;
    let mut peer_events: u64 = 0;
    let mut connected_peers: std::collections::HashSet<PeerId> = Default::default();
    let mut mix_announce_ticker = tokio::time::interval(MIX_RELAY_ANNOUNCE_INTERVAL);
    let mut address_announce_ticker = tokio::time::interval(ADDRESS_ANNOUNCE_INTERVAL);

    loop {
        tokio::select! {
            _ = &mut shutdown => {
                log("shutting down");
                let _ = node.command(Command::Shutdown);
                let _ = tokio::time::timeout(Duration::from_secs(5),async {
                    while node.next_event().await.is_some() {}
                }).await;
                return;
            }
            _ = mix_announce_ticker.tick() => {
                let _ = node.command(Command::AnnounceMixRelay);
            }
            _ = address_announce_ticker.tick() => {
                if !listen_addresses.is_empty() {
                    let _ = node.command(Command::AnnounceAddresses { addresses: listen_addresses.clone() });
                }
            }
            event = node.next_event() => {
                let Some(event) = event else {
                    log("event loop stopped — exiting");
                    return;
                };
                match &event {
                    P2pEvent::ListeningOn(address) => {
                        if !listen_addresses.contains(address) {
                            listen_addresses.push(address.clone());
                            let _ = node.command(Command::AnnounceAddresses { addresses: listen_addresses.clone() });
                        }
                    }
                    // The steady-state hum (cover traffic, gossip) isn't
                    // worth a log line each; connections, deposits, and
                    // failures are what an operator actually watches for.
                    P2pEvent::ListenAddressExpired(expired) => listen_addresses.retain(|a|a != expired),
                    P2pEvent::PeerDiscoveredLocally(_) => {}
                    _ => {}
                }
                match event {
                    // Same reasoning as the dial failures: the first
                    // connections are what tell an operator the relay
                    // reached the network at all, and after that a peer
                    // count is more informative than a line per peer — a
                    // relay on the Spirit DHT churns through hundreds.
                    P2pEvent::PeerConnected(peer) => {
                        connected_peers.insert(peer);
                        peer_events += 1;
                        if peer_events <= PEER_EVENTS_LOGGED_IN_FULL {
                            log(&format!("peer connected: {peer}"));
                        } else if peer_events % 100 == 0 {
                            log(&format!("connected peers: {}", connected_peers.len()));
                        }
                    }
                    P2pEvent::PeerDisconnected(peer) => {
                        connected_peers.remove(&peer);
                        peer_events += 1;
                        if peer_events <= PEER_EVENTS_LOGGED_IN_FULL {
                            log(&format!("peer disconnected: {peer}"));
                        }
                    }
                    P2pEvent::ListeningOn(address) => log(&format!("listening on {address}/p2p/{}",node.local_peer_id())),
                    P2pEvent::PublicRelayAnnounced => log("announced as a standing relay in the DHT"),
                    P2pEvent::PublicRelayAnnouncementFailed { reason } => log(&format!("standing-relay announcement FAILED: {reason}")),

                    // Why a relay fails to reach the network, rather than
                    // silence. A relay that never connects to anything logs
                    // its listen addresses and then nothing at all, which is
                    // indistinguishable from one that is working — the
                    // bootstrap dials fail, and `_ => {}` below used to
                    // swallow every one of them. Observed on a real
                    // deployment: zero peers, zero diagnostics, no way to
                    // tell a DNS problem from a firewall one from a bug.
                    //
                    // Rate-limited, because once a relay *is* on the DHT it
                    // dials a stream of peers it just learned about, and a
                    // steady fraction of those fail for reasons nobody needs
                    // told: transports this build has no support for
                    // (webrtc-direct, webtransport, ws), peers that have gone
                    // away, hosts that never answer. Unlimited, that is
                    // thousands of lines a day filling an operator's journal.
                    // The cap keeps the diagnostic value — a relay that
                    // cannot bootstrap still prints its first failures, which
                    // is exactly when they are read — while the periodic
                    // total keeps the ongoing rate visible.
                    P2pEvent::DialFailed { peer, reason } => {
                        dial_failures += 1;
                        if dial_failures <= DIAL_FAILURES_LOGGED_IN_FULL {
                            match peer {
                                Some(peer) => log(&format!("dial FAILED to {peer}: {reason}")),
                                None => log(&format!("dial FAILED: {reason}")),
                            }
                            if dial_failures == DIAL_FAILURES_LOGGED_IN_FULL {
                                log(&format!(
                                    "(further dial failures will be summarised, not listed — \
                                     a running relay fails plenty of them harmlessly)"
                                ));
                            }
                        } else if dial_failures % DIAL_FAILURE_SUMMARY_EVERY == 0 {
                            log(&format!("dial failures so far: {dial_failures}"));
                        }
                    }
                    // Deliberately not logged: `identify` fires for every
                    // peer the DHT walk touches, says nothing a connection
                    // hasn't already said, and on a public relay is pure
                    // volume.
                    P2pEvent::PeerIdentified { .. } => {}
                    P2pEvent::PeerDiscoveredLocally(peer) => log(&format!("peer discovered on the local network: {peer}")),
                    P2pEvent::AddressesAnnounced => log("own addresses published to the DHT"),
                    P2pEvent::RelayReservationFailed { reason } => log(&format!("relay reservation FAILED: {reason}")),
                    P2pEvent::MixRelayDiscovered { peer } => log(&format!("mix relay discovered: {peer}")),
                    P2pEvent::PublicRelayDiscovered { peer } => log(&format!("standing relay discovered: {peer}")),

                    P2pEvent::MailboxDepositStored => log("mailbox deposit accepted into the cache"),
                    P2pEvent::MixForwardFailed { reason } => log(&format!("mix forward failed: {reason}")),
                    P2pEvent::AddressAnnouncementFailed { reason } => log(&format!("address announcement failed: {reason}")),
                    P2pEvent::ChainTipChanged { height, .. } => log(&format!("ledger tip now at height {height}")),
                    P2pEvent::ChainSyncCompleted { height, .. } => log(&format!("ledger synced, now at height {height}")),
                    // Distinct from the tip moving, which also fires for blocks
                    // received from other peers: this one is a block *this*
                    // relay found, so it's the only line that tells an operator
                    // their mining is actually contributing.
                    P2pEvent::NewBlockMined { height } => log(&format!("mined block at height {height}")),
                    _ => {}
                }
            }
        }
    }
}
