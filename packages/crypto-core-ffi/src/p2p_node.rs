//! UniFFI bridge for `spiritchat_p2p_core::P2pNode`.
//!
//! UniFFI's async export mechanism polls futures with its own
//! executor-agnostic scheduler — driven by callbacks from the calling
//! Swift/Kotlin side, not by an ambient Tokio reactor — so anything that
//! touches p2p-core's internal `tokio::spawn`/channels has to explicitly
//! run on a real Tokio runtime owned by this module, not just be awaited
//! inline as if one were already there.

use std::str::FromStr;
use std::sync::{Arc, OnceLock};

use spiritchat_ledger_core::{Block, Transaction};
use spiritchat_p2p_core::{Command, Multiaddr, P2pNode, PeerId};
use tokio::runtime::Runtime;
use tokio::sync::{mpsc, Mutex as AsyncMutex};

use crate::error::{FfiError, FfiResult};
use crate::p2p_event::FfiP2pEvent;

fn ledger_err(reason: impl std::fmt::Display) -> FfiError {
    FfiError::P2p { reason: reason.to_string() }
}

fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .expect("failed to start the P2P runtime")
    })
}

/// Derives the libp2p `PeerId` a raw 32-byte Ed25519 public key would
/// produce as a network identity. Lets a resolved username claim (which
/// only carries a public key, see `identity_fingerprint_of_public_key`) be
/// turned into something dialable via `dial`, without the claim needing to
/// separately publish its PeerId.
#[uniffi::export]
pub fn p2p_peer_id_from_public_key(public_key: Vec<u8>) -> FfiResult<String> {
    spiritchat_p2p_core::peer_id_from_public_key(&public_key)
        .map(|peer_id| peer_id.to_string())
        .map_err(|err| FfiError::P2p { reason: err.to_string() })
}

/// The value `deposit_to_mailbox`/`retrieve_from_mailbox` both need as
/// `shared_material` — a stable, order-independent combination of two
/// peers' long-term identity public keys, computable by either side
/// without ever having talked to the other yet. See
/// `spiritchat_p2p_core::shared_material_from_identity_keys`'s own doc
/// comment for why order-independence is what makes this work at all.
#[uniffi::export]
pub fn p2p_mailbox_shared_material(own_identity_public_key: Vec<u8>, peer_identity_public_key: Vec<u8>) -> Vec<u8> {
    spiritchat_p2p_core::shared_material_from_identity_keys(&own_identity_public_key, &peer_identity_public_key)
}

/// A rough, honest lower-bound estimate (in bytes/hour) of this device's
/// own background data cost from Loopix dummy traffic alone, at the real
/// cadence this crate actually uses (`mix_dummy_traffic_interval_secs`,
/// not a duplicated/hardcoded copy of it) — real messaging traffic on top
/// of this is unaccounted for, deliberately, since it varies with actual
/// usage rather than being a constant hum. See
/// `spiritchat_p2p_core::estimated_dummy_traffic_bytes_per_hour`'s own doc
/// comment for exactly what this does and doesn't count. Meant for an
/// honesty-first Settings display, the same spirit as this project's
/// existing ledger/mailbox disclosures, not a hard guarantee.
#[uniffi::export]
pub fn p2p_estimated_mix_dummy_traffic_bytes_per_hour() -> u64 {
    let interval = std::time::Duration::from_secs(spiritchat_p2p_core::mix_dummy_traffic_interval_secs());
    spiritchat_p2p_core::estimated_dummy_traffic_bytes_per_hour(interval)
}

fn parse_peer_id(text: &str) -> FfiResult<PeerId> {
    PeerId::from_str(text).map_err(|err| FfiError::P2p {
        reason: format!("invalid peer id {text:?}: {err}"),
    })
}

fn parse_multiaddr(text: &str) -> FfiResult<Multiaddr> {
    Multiaddr::from_str(text).map_err(|err| FfiError::P2p {
        reason: format!("invalid multiaddr {text:?}: {err}"),
    })
}

fn parse_multiaddrs(texts: &[String]) -> FfiResult<Vec<Multiaddr>> {
    texts.iter().map(|text| parse_multiaddr(text)).collect()
}

#[derive(uniffi::Record)]
pub struct FfiVolunteerStatus {
    pub requested: bool,
    pub enabled: bool,
    pub reservations: u32,
    pub circuits: u32,
    pub accepted: u32,
}

#[derive(uniffi::Object)]
pub struct FfiP2pNode {
    network: spiritchat_p2p_core::NetworkControl,
    command_tx: mpsc::UnboundedSender<Command>,
    // Only ever locked by `next_event` — commands go straight through
    // `command_tx` above without needing this at all, so a `next_event`
    // loop running continuously never blocks a `dial`/`send_envelope` call
    // (or vice versa).
    event_loop: Arc<AsyncMutex<P2pNode>>,
    local_peer_id: PeerId,
}

#[uniffi::export]
impl FfiP2pNode {
    /// Starts a node using `identity_seed` — the same 32-byte seed as
    /// `FfiIdentity::secret_bytes()` — and joins the scoped DHT via saved
    /// peers, manual bootstrap addresses or local discovery.
    /// `ledger_data_dir` is a writable file path in a per-identity directory for
    /// the `@username` ledger's on-disk database — the first state this
    /// crate persists directly rather than leaving to the app (see
    /// `spiritchat_p2p_core::P2pNode::spawn`'s doc comment); the caller
    /// (Swift on iOS) is responsible for picking it, the same way
    /// `BlobStore.swift` already picks its own cache directory.
    #[uniffi::constructor]
    pub fn spawn(identity_seed: Vec<u8>, ledger_data_dir: String) -> FfiResult<Arc<Self>> {
        let seed: [u8; 32] = identity_seed.try_into().map_err(|bytes: Vec<u8>| FfiError::P2p {
            reason: format!("identity seed must be exactly 32 bytes, got {}", bytes.len()),
        })?;

        // P2pNode::spawn's internal tokio::spawn call needs an active
        // runtime context on the calling thread; `.enter()` provides that
        // without needing a full `block_on` since the call itself is
        // synchronous.
        let _guard = runtime().enter();
        let node = P2pNode::spawn(seed, ledger_data_dir.into())?;

        Ok(Self::from_node(node))
    }

    #[uniffi::constructor]
    pub fn spawn_operator(identity_seed: Vec<u8>, ledger_data_dir: String, port: u16,
                          addresses: Vec<String>, mdns: bool) -> FfiResult<Arc<Self>> {
        let seed: [u8; 32] = identity_seed.try_into().map_err(|_| ledger_err("expected 32 bytes"))?;
        let _guard = runtime().enter();
        let node = P2pNode::spawn_network(seed, ledger_data_dir.into(), spiritchat_p2p_core::NetworkConfig {
            listen_port: Some(port), bootstrap: parse_bootstrap(&addresses)?, mdns, serve_circuits: true,
        })?;
        node.command(Command::AnnouncePublicRelay)?;
        Ok(Self::from_node(node))
    }

    pub fn observe_lan_peer(&self, address: String) -> FfiResult<()> {
        if address.len() > 384 { return Err(ledger_err("invalid LAN address")); }
        self.network.observe_lan_peer(parse_multiaddr(&address)?)?;
        Ok(())
    }

    pub fn link_exchange(&self, response: String, stop: bool) -> FfiResult<String> {
        if self.command_tx.is_closed() { return Err(ledger_err("node stopped")); }
        Ok(self.network.link_exchange(&response, stop)?)
    }

    pub fn set_public_directory(&self, text: String) -> FfiResult<u32> {
        Ok(self.network.set_public_directory(&text)?)
    }

    pub fn volunteer_status(&self) -> FfiVolunteerStatus {
        let status = self.network.volunteer_status();
        FfiVolunteerStatus {
            requested: status.requested, enabled: status.enabled,
            reservations: status.reservations, circuits: status.circuits, accepted: status.accepted,
        }
    }

    pub fn set_volunteer_relay(&self, enabled: bool) -> FfiResult<()> {
        if self.command_tx.is_closed() { return Err(ledger_err("node stopped")); }
        Ok(self.network.set_volunteer_relay(enabled)?)
    }

    pub fn bootstrap_peers(&self) -> Vec<String> {
        self.network.bootstrap().iter().map(ToString::to_string).collect()
    }

    pub fn set_bootstrap_peers(&self, addresses: Vec<String>) -> FfiResult<()> {
        self.network.set_bootstrap(parse_bootstrap(&addresses)?)?;
        Ok(())
    }

    /// This node's PeerId, base58-encoded (libp2p's standard text form).
    pub fn local_peer_id(&self) -> String {
        self.local_peer_id.to_string()
    }

    pub fn dial(&self, peer_id: String, known_addresses: Vec<String>) -> FfiResult<()> {
        let peer = parse_peer_id(&peer_id)?;
        let known_addresses = parse_multiaddrs(&known_addresses)?;
        self.send(Command::Dial { peer, known_addresses })
    }

    pub fn configure_internet(&self, enabled: bool, username: Option<String>) -> FfiResult<()> {
        self.send(Command::ConfigureInternet { enabled, username })
    }

    pub fn find_internet_username(&self, username: String) -> FfiResult<()> {
        self.send(Command::FindInternetUsername { username })
    }

    /// Looks up `peer_id`'s currently-advertised addresses in the public
    /// DHT. Answered by a `PeerAddressesResolved`/`PeerAddressResolutionFailed`
    /// event from `next_event`.
    pub fn resolve_peer_addresses(&self, peer_id: String) -> FfiResult<()> {
        let peer = parse_peer_id(&peer_id)?;
        self.send(Command::ResolvePeerAddresses { peer })
    }

    /// Publishes this node's own current addresses to the DHT. Re-run
    /// periodically and after the address set changes (e.g. a new relay
    /// reservation) — DHT records expire and other peers'
    /// `resolve_peer_addresses` calls only find what was last published.
    pub fn announce_addresses(&self, addresses: Vec<String>) -> FfiResult<()> {
        let addresses = parse_multiaddrs(&addresses)?;
        self.send(Command::AnnounceAddresses { addresses })
    }

    /// Sends an already end-to-end-encrypted envelope (an X3DH initial
    /// message or Double Ratchet ciphertext from `spiritchat_crypto_core`)
    /// to a connected peer. Dial first if not already connected — this
    /// does not implicitly dial.
    pub fn send_envelope(&self, peer_id: String, bytes: Vec<u8>) -> FfiResult<()> {
        let peer = parse_peer_id(&peer_id)?;
        self.send(Command::SendEnvelope { to: peer, bytes })
    }

    /// Asks a relay-capable peer, reachable at `relay_address`, to reserve
    /// a slot so this node can be dialed through it while behind NAT. That
    /// peer is just another network participant who opted in to relaying
    /// — not infrastructure this project runs.
    pub fn reserve_relay_slot(&self, relay_address: String) -> FfiResult<()> {
        let relay_address = parse_multiaddr(&relay_address)?;
        self.send(Command::ReserveRelaySlot { relay_address })
    }

    /// Registers `bytes` as a blob this node will serve to any peer that
    /// asks for it by `id` — the content-addressed hosting mechanism for
    /// things like this device's own avatar. There is no server or CDN:
    /// peers fetch it directly from this device over the same connection
    /// used for everything else. Held only in memory; call this again on
    /// every launch (the app already has the bytes on disk).
    pub fn set_local_blob(&self, id: Vec<u8>, bytes: Vec<u8>) -> FfiResult<()> {
        self.send(Command::SetLocalBlob { id, bytes })
    }

    pub fn set_single_use_blobs(&self, id: Vec<u8>, values: Vec<Vec<u8>>) -> FfiResult<()> {
        self.send(Command::SetSingleUseBlobs { id, values })
    }

    /// Stops serving the blob registered under `id`.
    pub fn clear_local_blob(&self, id: Vec<u8>) -> FfiResult<()> {
        self.send(Command::ClearLocalBlob { id })
    }

    /// Requests the blob `id` from `peer_id`, who must have registered it
    /// via `set_local_blob` (or be caching a copy). Dial first if not
    /// already connected. Answered by a `BlobFetched`/`BlobFetchFailed`
    /// event from `next_event`.
    pub fn fetch_blob(&self, peer_id: String, id: Vec<u8>) -> FfiResult<()> {
        let peer = parse_peer_id(&peer_id)?;
        self.send(Command::FetchBlob { peer, id })
    }

    /// Publishes this node's own current contact card into the public
    /// DHT, keyed by `owner_identity_public_key` — unlike `set_local_blob`
    /// (which needs a live connection to fetch), this survives the
    /// publisher going offline, which is what makes a *first* message to
    /// someone currently offline possible at all. Re-run periodically
    /// (DHT records expire). Answered by a
    /// `ContactCardAnnounced`/`ContactCardAnnouncementFailed` event.
    pub fn announce_contact_card(&self, owner_identity_public_key: Vec<u8>, card: Vec<u8>) -> FfiResult<()> {
        self.send(Command::AnnounceContactCard { owner_identity_public_key, card })
    }

    /// Looks up whatever contact card is currently published for
    /// `owner_identity_public_key` — the fallback once a direct dial/blob
    /// fetch has failed and no ratchet session exists yet. Answered by a
    /// `ContactCardResolved`/`ContactCardResolutionFailed` event.
    pub fn resolve_contact_card(&self, owner_identity_public_key: Vec<u8>) -> FfiResult<()> {
        self.send(Command::ResolveContactCard { owner_identity_public_key })
    }

    /// Publishes this account's encrypted recovery backup into the public
    /// DHT, keyed by its identity public key. `backup` must be ciphertext
    /// from `recovery_backup_encrypt` — never plaintext; every DHT node
    /// that stores it sees only bytes it cannot read. Re-run periodically
    /// and whenever the backed-up data changes. Answered by a
    /// `RecoveryBackupAnnounced`/`RecoveryBackupAnnouncementFailed` event.
    pub fn announce_recovery_backup(&self, owner_identity_public_key: Vec<u8>, backup: Vec<u8>) -> FfiResult<()> {
        self.send(Command::AnnounceRecoveryBackup { owner_identity_public_key, backup })
    }

    /// Looks up the recovery backup published for `owner_identity_public_key`
    /// — what a fresh install runs right after restoring from a phrase.
    /// Answered by a `RecoveryBackupResolved`/`RecoveryBackupResolutionFailed`
    /// event; decrypt the result with `recovery_backup_decrypt`.
    pub fn resolve_recovery_backup(&self, owner_identity_public_key: Vec<u8>) -> FfiResult<()> {
        self.send(Command::ResolveRecoveryBackup { owner_identity_public_key })
    }

    /// Publishes this node's own current avatar content id into the
    /// Spirit DHT, keyed by its own peer id — the pointer, not the avatar
    /// bytes themselves (those still need a live connection via
    /// `fetch_blob`, same as before). Re-run periodically (DHT records
    /// expire) and whenever the avatar changes. Answered by an
    /// `AvatarPointerAnnounced`/`AvatarPointerAnnouncementFailed` event.
    pub fn announce_avatar_pointer(&self, avatar_content_id: Vec<u8>) -> FfiResult<()> {
        self.send(Command::AnnounceAvatarPointer { avatar_content_id })
    }

    /// Looks up whatever avatar content id is currently published for
    /// `peer_id` — lets a caller learn which id to `fetch_blob` even while
    /// `peer_id` is currently offline. Answered by an
    /// `AvatarPointerResolved`/`AvatarPointerResolutionFailed` event.
    pub fn resolve_avatar_pointer(&self, peer_id: String) -> FfiResult<()> {
        let owner = parse_peer_id(&peer_id)?;
        self.send(Command::ResolveAvatarPointer { owner })
    }

    /// Publishes `claim` under the DHT key derived from `username`.
    /// `claim` should be self-certifying (e.g. a public key plus a
    /// signature over the username — see `identity_verify`) since this
    /// layer doesn't verify it; a plain DHT can't arbitrate who claimed a
    /// name first, so this doesn't reserve it against a determined second
    /// claimant, only against accidental collisions. Answered by
    /// `UsernameAnnounced`/`UsernameAnnouncementFailed`.
    pub fn announce_username(&self, username: String, claim: Vec<u8>) -> FfiResult<()> {
        self.send(Command::AnnounceUsername { username, claim })
    }

    /// Looks up whatever claim is currently published for `username`.
    /// Answered by `UsernameResolved`/`UsernameResolutionFailed` — verify
    /// the returned claim (`identity_verify`) before trusting it; this
    /// layer only fetches whatever bytes are stored, it doesn't check them.
    pub fn resolve_username(&self, username: String) -> FfiResult<()> {
        self.send(Command::ResolveUsername { username })
    }

    /// Broadcasts an already-signed `@username` claim (see
    /// `ledger_build_username_claim`) to the ledger's mempool topic, so
    /// any connected peer's miner — not just this node's own, if it mines
    /// at all — can pick it up and include it in a block. This alone does
    /// not confirm the name; watch for `ChainTipChanged` events and
    /// re-check via `query_username_owner` to see whether/when it lands.
    pub fn submit_username_claim(&self, transaction_bytes: Vec<u8>) -> FfiResult<()> {
        let transaction: Transaction = bincode::deserialize(&transaction_bytes).map_err(ledger_err)?;
        self.send(Command::SubmitUsernameClaim { transaction })
    }

    /// Submits an already-mined, `bincode`-encoded ledger block — for the
    /// mining loop (see `start_mining`) to publish what it finds, and for
    /// tests. Validates and applies it locally exactly like a block
    /// received over gossip, then gossips it onward.
    pub fn submit_mined_block(&self, block_bytes: Vec<u8>) -> FfiResult<()> {
        let block: Block = bincode::deserialize(&block_bytes).map_err(ledger_err)?;
        self.send(Command::SubmitMinedBlock { block })
    }

    /// Answers from this node's own local materialized ledger state only
    /// — no network round trip, since once synced this node's view of the
    /// chain *is* the answer. Answered by
    /// `UsernameOwnerResolved`/`UsernameOwnerNotFound`.
    pub fn query_username_owner(&self, username: String) -> FfiResult<()> {
        self.send(Command::QueryUsernameOwner { username })
    }

    /// Asks `peer_id` for its current ledger chain tip and, if it's
    /// heavier than this node's own, fetches and applies whatever blocks
    /// are missing. Answered by `ChainSyncCompleted`/`ChainSyncFailed`.
    /// Dial first if not already connected.
    pub fn request_chain_sync(&self, peer_id: String) -> FfiResult<()> {
        let peer = parse_peer_id(&peer_id)?;
        self.send(Command::RequestChainSync { peer })
    }

    /// This node's own current ledger chain tip — needed to build a new
    /// claim's anchor (see `ledger_build_username_claim`). Answered
    /// synchronously (no network round trip) by a `ChainTipChanged` event
    /// on `next_event`.
    pub fn query_chain_tip(&self) -> FfiResult<()> {
        self.send(Command::QueryChainTip)
    }

    /// Starts (or restarts, if already mining) this node's mining loop,
    /// attributing any block it mines to `public_key` — a raw 32-byte
    /// Ed25519 key, not necessarily the same key as this node's own
    /// identity (a miner is an attribution/reward target, not a claimant).
    /// Runs continuously until `stop_mining`. The app is responsible for
    /// deciding *when* mining should run (e.g. only foreground + charging
    /// — see the project plan's `MiningController`); this call does not
    /// itself gate on either. Successful blocks surface as `NewBlockMined`
    /// from `next_event`.
    pub fn start_mining(&self, public_key: Vec<u8>) -> FfiResult<()> {
        let public_key: [u8; 32] = public_key.try_into().map_err(|bytes: Vec<u8>| FfiError::P2p {
            reason: format!("mining public key must be exactly 32 bytes, got {}", bytes.len()),
        })?;
        self.send(Command::StartMining { public_key })
    }

    /// Stops the mining loop started by `start_mining`. A no-op if not
    /// currently mining.
    pub fn stop_mining(&self) -> FfiResult<()> {
        self.send(Command::StopMining)
    }

    /// Deposits `envelope` into whichever mix relay ends up as the
    /// Sphinx path's final hop — serverless offline delivery for when a
    /// direct `send_envelope` genuinely fails. `shared_material` should
    /// come from `p2p_mailbox_shared_material` (or, once a session
    /// exists, an X3DH shared secret) — see that function's own doc
    /// comment. Fire-and-forget: success isn't itself confirmed, only a
    /// routing failure surfaces, as `MixForwardFailed` from `next_event`.
    pub fn deposit_to_mailbox(&self, shared_material: Vec<u8>, envelope: Vec<u8>) -> FfiResult<()> {
        self.send(Command::DepositToMailbox { shared_material, envelope, first_hop_receipt: None })
    }

    /// Waits for the entry relay's transport acknowledgement. This gives
    /// no information about later hops or whether the recipient got it.
    pub async fn deposit_to_mailbox_confirm_first_hop(
        &self, shared_material: Vec<u8>, envelope: Vec<u8>,
    ) -> FfiResult<()> {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        self.send(Command::DepositToMailbox { shared_material, envelope, first_hop_receipt: Some(sender) })?;
        receiver.await.map_err(|_| FfiError::P2p { reason: "P2P node stopped before the relay answered".into() })?
            .map_err(|reason| FfiError::P2p { reason })
    }

    /// Anonymously asks whether anything is currently queued under
    /// `shared_material`'s current-epoch mailbox tag — the exact tag a
    /// matching `deposit_to_mailbox` would have used. A match surfaces as
    /// `MailboxEnvelopeRetrieved` from `next_event`; no reply at all
    /// means nothing is currently queued (there is no explicit "not
    /// found" answer — see `Command::RetrieveFromMailbox`'s own doc
    /// comment for why). Answers with at most one envelope per call; call
    /// again after receiving one to check for another.
    pub fn retrieve_from_mailbox(&self, shared_material: Vec<u8>) -> FfiResult<()> {
        self.send(Command::RetrieveFromMailbox { shared_material })
    }

    /// Broadcasts this node's own Sphinx routing public key so other
    /// nodes can discover it as a usable mix relay — opt-in mix
    /// participation. The app layer decides whether/when to call this
    /// (e.g. gated the same way mining is, on foreground + charging).
    pub fn announce_mix_relay(&self) -> FfiResult<()> {
        self.send(Command::AnnounceMixRelay)
    }

    /// Turns this node's sustained Loopix dummy-traffic generation on or
    /// off — off by default at spawn. Meant to be called alongside
    /// `announce_mix_relay`, gated by the same policy (e.g.
    /// `MixRelayController` on iOS): passive forwarding for others needs
    /// no gate at all (cheap, only happens when asked), but continuously
    /// originating cover/loop packets is an ongoing cost worth an explicit
    /// on/off switch.
    pub fn set_mix_dummy_traffic_active(&self, enabled: bool) -> FfiResult<()> {
        self.send(Command::SetMixDummyTrafficActive { enabled })
    }

    /// Cleanly stops this node — after this, `next_event` returns `None`.
    /// For "sign out": the identity this node was built from is going
    /// away, and a new one needs a new node, not a reused one. Dropping
    /// every `FfiP2pNode` reference alone isn't enough while something
    /// (e.g. an active `next_event` polling loop) still holds one.
    pub fn shutdown(&self) -> FfiResult<()> {
        self.send(Command::Shutdown)
    }

    /// Waits for the next event. Call this in a loop — it never stops on
    /// its own; it only returns `None` after `shutdown()`.
    pub async fn next_event(&self) -> Option<FfiP2pEvent> {
        let event_loop = Arc::clone(&self.event_loop);
        runtime()
            .spawn(async move {
                let mut node = event_loop.lock().await;
                node.next_event().await
            })
            .await
            .expect("the p2p event loop task panicked")
            .map(FfiP2pEvent::from)
    }
}

impl FfiP2pNode {
    fn send(&self, command: Command) -> FfiResult<()> {
        self.command_tx.send(command).map_err(|_| FfiError::P2p {
            reason: "the p2p node has shut down".to_string(),
        })
    }
}

fn parse_bootstrap(addresses: &[String]) -> FfiResult<Vec<Multiaddr>> {
    if addresses.len() > 32 || addresses.iter().any(|s| s.len() > 512) {
        return Err(ledger_err("invalid bootstrap list"));
    }
    parse_multiaddrs(addresses)
}

impl FfiP2pNode {
    fn from_node(node: P2pNode) -> Arc<Self> {
        // A bad release list must never block LAN, cached peers or explicit pins.
        let _ = node.network().use_release_directory();
        Arc::new(Self {
            network: node.network(),
            command_tx: node.command_sender(),
            local_peer_id: node.local_peer_id(),
            event_loop: Arc::new(AsyncMutex::new(node)),
        })
    }
}
