use libp2p::{Multiaddr, PeerId};
use spiritchat_ledger_core::{Block, Transaction};

/// What the app asks this crate's event loop to do. Sent over a channel
/// rather than called directly, since the `Swarm` only exists inside the
/// background task driving it (see `node.rs`).
#[derive(Debug)]
pub enum Command {
    #[doc(hidden)]
    Subscribe { namespace: String, tx: tokio::sync::mpsc::Sender<crate::service::Packet>, done: tokio::sync::oneshot::Sender<crate::Result<()>> },
    #[doc(hidden)]
    SendPacket { namespace: String, to: PeerId, bytes: Vec<u8>, done: tokio::sync::oneshot::Sender<crate::Result<()>> },
    /// Opt in per identity. Only confirmed names owned by this node may be advertised.
    ConfigureInternet { enabled: bool, username: Option<String> },
    /// Explicit user action. A provider is a connection hint, never a username owner.
    FindInternetUsername { username: String },
    /// Connect to `peer`. If `known_addresses` is empty, dials via
    /// the peer's private DHT record, falling back to locally known addresses.
    Dial { peer: PeerId, known_addresses: Vec<Multiaddr> },

    /// Look up `peer`'s currently-advertised addresses in the Spirit DHT
    /// (see `rendezvous.rs`). Answered with
    /// `P2pEvent::PeerAddressesResolved`/`PeerAddressResolutionFailed`.
    ResolvePeerAddresses { peer: PeerId },

    /// Publish this node's own current addresses to the DHT under its own
    /// PeerId, so `ResolvePeerAddresses` from another peer can find them.
    /// Re-run periodically (DHT records expire) and after the address set
    /// changes (e.g. a new relay reservation).
    AnnounceAddresses { addresses: Vec<Multiaddr> },

    /// Send an already-encrypted envelope to a connected peer. Queue a
    /// `Dial` first if not yet connected — this does not implicitly dial.
    SendEnvelope { to: PeerId, bytes: Vec<u8> },

    /// Ask a relay-capable peer, reachable at `relay_address`, to reserve
    /// a slot so this node can be dialed through it while behind NAT. That
    /// peer is just another participant on the network that opted in to
    /// relaying traffic for others — not infrastructure this project runs.
    /// Success shows up as `P2pEvent::ListeningOn` with a `/p2p-circuit`
    /// address; publish it via `AnnounceAddresses` so others can reach it.
    ReserveRelaySlot { relay_address: Multiaddr },

    /// Registers `bytes` as a blob this node will serve to any peer that
    /// asks for it by `id` (e.g. this device's own current avatar,
    /// content-addressed by its own hash) — until `ClearLocalBlob` removes
    /// it, it's replaced by another `SetLocalBlob` with the same `id`, or
    /// this node restarts (nothing is persisted by this crate). Peers fetch
    /// it directly over a connection to this node; nothing is uploaded
    /// anywhere in advance.
    SetLocalBlob { id: Vec<u8>, bytes: Vec<u8> },

    /// Replace the value with a finite pool. Each fetch removes a different
    /// entry before replying, even when multiple requests arrive together.
    SetSingleUseBlobs { id: Vec<u8>, values: Vec<Vec<u8>> },

    /// Stops serving the blob registered under `id`.
    ClearLocalBlob { id: Vec<u8> },

    /// Requests the blob `id` from `peer`, who must have it registered via
    /// `SetLocalBlob` (or be a third party choosing to cache and re-serve a
    /// copy — an app-layer policy, not something this crate arranges).
    /// Dial first if not already connected. Answered by
    /// `P2pEvent::BlobFetched`/`BlobFetchFailed`.
    FetchBlob { peer: PeerId, id: Vec<u8> },

    /// Publishes this node's own current contact card (an opaque prekey
    /// bundle — see `SetLocalBlob`'s own doc comment for why this crate
    /// never inspects one) into the Spirit DHT, keyed by
    /// `owner_identity_public_key` (see `contact_card::record_key_for`)
    /// rather than a fixed blob id fetched over a live connection. Unlike
    /// `SetLocalBlob`, a DHT record survives this node going offline, as
    /// long as the handful of nodes Kademlia replicated it to still hold
    /// it — the only way a *first* message to this node can ever reach it
    /// while it's offline. Re-run periodically (DHT records expire), the
    /// same as `AnnounceAddresses`. Answered by
    /// `P2pEvent::ContactCardAnnounced`/`ContactCardAnnouncementFailed`.
    AnnounceContactCard { owner_identity_public_key: Vec<u8>, card: Vec<u8> },

    /// Looks up whatever contact card is currently published for
    /// `owner_identity_public_key` — the fallback `ChatManager` tries once
    /// a direct `FetchBlob` (or the dial before it) has failed and no
    /// ratchet session with this identity exists yet, so there's still a
    /// path to a first message even though the recipient isn't reachable
    /// right now. Answered by
    /// `P2pEvent::ContactCardResolved`/`ContactCardResolutionFailed`.
    ResolveContactCard { owner_identity_public_key: Vec<u8> },

    /// Publishes this account's encrypted recovery backup into the public
    /// DHT, keyed by `owner_identity_public_key` (see
    /// `recovery_backup::record_key_for`). `backup` is opaque ciphertext
    /// to this crate — encrypted by `spiritchat_crypto_core::backup` under
    /// a key only the recovery-phrase holder can derive, so every DHT node
    /// that stores or replicates it learns nothing. Re-run periodically
    /// (DHT records expire) and whenever the backed-up data changes.
    /// Answered by `P2pEvent::RecoveryBackupAnnounced`/
    /// `RecoveryBackupAnnouncementFailed`.
    AnnounceRecoveryBackup { owner_identity_public_key: Vec<u8>, backup: Vec<u8> },

    /// Looks up whatever recovery backup is currently published for
    /// `owner_identity_public_key` — what a fresh install runs right after
    /// restoring an identity from its phrase, so profile/contacts come
    /// back from the network instead of starting empty. Answered by
    /// `P2pEvent::RecoveryBackupResolved`/`RecoveryBackupResolutionFailed`;
    /// a record that fails to decrypt on the caller's side is treated the
    /// same as no record (the DHT is a public, writable store — only the
    /// AEAD tag decides what's really ours).
    ResolveRecoveryBackup { owner_identity_public_key: Vec<u8> },

    /// Publishes this node's own current avatar *content id* (not the
    /// image bytes — those still need `SetLocalBlob`/`FetchBlob`, since
    /// they're genuinely content-addressed) into the Spirit DHT, keyed by
    /// this node's own `PeerId` (see `avatar_pointer::record_key_for`).
    /// Lets a peer discover which content id to `FetchBlob` for even
    /// before ever fetching it directly, and even while this node is
    /// currently offline — though the content bytes themselves still need
    /// a live connection either way. Re-run periodically (DHT records
    /// expire) and whenever the avatar changes. Answered by
    /// `P2pEvent::AvatarPointerAnnounced`/`AvatarPointerAnnouncementFailed`.
    AnnounceAvatarPointer { avatar_content_id: Vec<u8> },

    /// Looks up whatever avatar content id `owner` currently has
    /// published. A resolved id still needs an ordinary `FetchBlob` from
    /// `owner` to get the actual image bytes — this only answers *what*
    /// to ask for, the same way `ResolveContactCard` only answers what a
    /// mailbox deposit should be encrypted for, not whether the recipient
    /// is reachable. Answered by
    /// `P2pEvent::AvatarPointerResolved`/`AvatarPointerResolutionFailed`.
    ResolveAvatarPointer { owner: PeerId },

    /// Sends an already-built Sphinx packet (`mix::build_packet`) to
    /// `first_hop`, the first node in whatever path the caller chose.
    /// Every hop after that is handled automatically by this crate's own
    /// event loop, peeling and re-forwarding as `MixPacket` requests arrive
    /// — the caller never talks to intermediate hops directly, only
    /// receives `P2pEvent::MixPacketArrived` if and when this node itself
    /// ends up being a path's final hop. Requires an existing connection
    /// to `first_hop`, same as `SendEnvelope`.
    SendMixPacket { first_hop: PeerId, packet_bytes: Vec<u8> },

    /// Announces this node as a *standing* relay in the Spirit DHT, under
    /// the single well-known provider key every node discovers by (see
    /// `public_relay.rs` for why gossip alone can't bootstrap a brand new
    /// install into the mix). Kademlia keeps re-publishing the provider
    /// record on its own schedule for as long as this node runs — this is
    /// a one-shot opt-in, not something to re-issue on a timer the way
    /// `AnnounceAddresses` is. Meant for nodes on always-on machines (see
    /// `packages/relay-node`); a phone that's foreground-and-charging
    /// gains nothing by announcing here that `AnnounceMixRelay` doesn't
    /// already give it, and would only pollute the provider set with
    /// entries that go dark minutes later. Answered by
    /// `P2pEvent::PublicRelayAnnounced`/`PublicRelayAnnouncementFailed`.
    AnnouncePublicRelay,

    /// Enumerates currently-announced standing relays from the Spirit DHT
    /// and dials any that aren't already connected — the event loop also
    /// runs this by itself whenever its mix-relay directory is empty (see
    /// `run_event_loop`), so a fresh install converges on the mix without
    /// the app layer doing anything; this command exists for the moments
    /// the app *knows* a retry is warranted right now (a user pressing
    /// "retry" on a stuck message) rather than on the next sweep. Each
    /// relay found surfaces as `P2pEvent::PublicRelayDiscovered`; a
    /// successful dial then flows through the ordinary
    /// `PeerConnected`/gossip path that populates the mix-relay directory.
    DiscoverPublicRelays,

    /// Broadcasts this node's own Sphinx routing public key to
    /// `behaviour::mix_relay_directory_topic()`, so other nodes can
    /// discover it as a usable mix hop even before ever directly
    /// exchanging mix traffic with it. Purely a discovery signal — a
    /// sender still needs to `Dial` a chosen relay for the first hop of
    /// any path, and intermediate-hop forwarding still resolves through
    /// each relay's own connectivity-based bookkeeping, not this
    /// announcement. The app layer decides when/whether to call this at
    /// all (mix-relay participation is opt-in).
    AnnounceMixRelay,

    /// Deposits `envelope` (an already-encrypted message, same bytes
    /// `SendEnvelope` would carry directly) into the mailbox cache of
    /// whichever mix relay ends up as the Sphinx path's final hop —
    /// serverless offline delivery for when the recipient isn't reachable
    /// right now. `shared_material` must be a value both sender and
    /// recipient can compute independently and identically (an X3DH
    /// shared secret if a session already exists, or else a stable,
    /// order-independent combination of both peers' known long-term
    /// public keys) — it never leaves this device; only
    /// `mailbox::mailbox_tag(shared_material, epoch)`'s output, an opaque
    /// tag, ever crosses the network. The proof-of-work stamp this
    /// requires is mined on a blocking thread, mirroring the ledger's own
    /// mining loop, so this command returns immediately; delivery is
    /// fire-and-forget from the sender's point of view (mirroring
    /// `SendMixPacket`'s own ack-only wire semantics) — a chosen relay
    /// being unreachable at all surfaces as `P2pEvent::MixForwardFailed`,
    /// same as any other mix send failure.
    DepositToMailbox {
        shared_material: Vec<u8>,
        envelope: Vec<u8>,
        /// Completes when the entry relay acknowledges the request, or the attempt fails.
        first_hop_receipt: Option<tokio::sync::oneshot::Sender<Result<(), String>>>,
    },

    /// Asks whichever mix relay ends up as the query's Sphinx path final
    /// hop whether anything is currently queued under
    /// `mailbox::mailbox_tag(shared_material, current_epoch)` — the exact
    /// tag a sender's `DepositToMailbox` for this same `shared_material`
    /// would have deposited under. The query carries a SURB (Single Use
    /// Reply Block) so a relay holding a match can route the answer back
    /// without ever learning who asked; a match surfaces as
    /// `P2pEvent::MailboxEnvelopeRetrieved`. Silence (no reply within
    /// however long the caller chooses to wait) means nothing is
    /// currently queued — there is no explicit "not found" reply, since
    /// that would need answering *every* query, real or empty, which
    /// defeats the point of a relay only spending effort on real matches.
    /// A single query answers with at most one envelope (a SURB is
    /// single-use by design); if more than one message is queued, a
    /// caller wanting all of them needs to issue this again once it's
    /// received (or given up waiting for) the previous reply — the same
    /// "one at a time" shape `ChatManager`'s own outbox already uses on
    /// the sending side.
    ///
    /// This query's own path's final hop is picked *deterministically*:
    /// whichever currently known and connected relay's `PeerId` is closest
    /// to this tag under Kademlia's own XOR distance metric — the same
    /// relay a matching `DepositToMailbox` for this tag would have
    /// converged on, rather than an independent random pick. Honestly:
    /// this converges only as
    /// well as sender and recipient's known-relay sets actually overlap
    /// (weaker right after either side discovers a brand new relay the
    /// other hasn't yet, strengthens as the mix relay directory settles —
    /// the same "improves as the network grows" shape true of everything
    /// else built on it), not a network-wide guarantee the way a live
    /// Kademlia `get_closest_peers` query across the whole DHT would be.
    /// `ChatManager`'s own periodic retrieval sweep still retries on an
    /// ordinary schedule regardless, since silence (nothing queued yet, or
    /// a still-diverged view of who's closest) looks the same either way.
    RetrieveFromMailbox { shared_material: Vec<u8> },

    /// Publishes `claim` under the DHT key derived from `username` (see
    /// `username::record_key_for`). `claim` is opaque to this crate — the
    /// app layer is responsible for making it self-certifying (e.g. a
    /// public key plus a signature over the username, so nobody but the
    /// key's owner can publish a claim for it), since this crate has no
    /// cryptographic verification of its own. A DHT alone cannot arbitrate
    /// *who claimed a name first* the way a blockchain or a server could —
    /// publishing here does not reserve the name against a determined
    /// second claimant, only against accidental or casual collisions.
    /// Callers that care should `ResolveUsername` first and treat a
    /// different existing claim as "taken".
    AnnounceUsername { username: String, claim: Vec<u8> },

    /// Looks up whatever claim is currently published for `username`.
    /// Answered by `P2pEvent::UsernameResolved`/`UsernameResolutionFailed`.
    ///
    /// Deprecated: this is the DHT-based best-effort claim system (see
    /// `username.rs`'s own doc comment for exactly what it can't
    /// guarantee). It's being replaced by the `@username` ledger below
    /// (`SubmitUsernameClaim`/`QueryUsernameOwner`), which gives a real
    /// first-claim-wins guarantee instead of an advisory one — kept for
    /// now only so the already-shipped DHT-based feature keeps working
    /// until the app layer cuts over to the ledger.
    ResolveUsername { username: String },

    /// Broadcasts an already-signed `@username` claim to the ledger's
    /// mempool topic, so *any* connected peer's miner (not just this
    /// node's own, if it mines at all) can pick it up and include it in a
    /// block. This alone does not reserve or confirm the name — it only
    /// gets the claim in front of the network; watch for
    /// `P2pEvent::ChainTipChanged` to see whether/when it actually lands.
    SubmitUsernameClaim { transaction: Transaction },

    /// Submits an already-mined, already-valid `@username` ledger block —
    /// validates and applies it locally exactly like one received over
    /// gossip, then gossips it onward. This is the primitive both the
    /// real mining loop (Phase 5) and multi-node tests use; it does not
    /// mine anything itself.
    SubmitMinedBlock { block: Block },

    /// Answers from this node's own local materialized ledger state only
    /// — no network round trip, since once synced this node's view of the
    /// chain *is* the answer, not something to ask a peer for on every
    /// lookup. Answered by
    /// `P2pEvent::UsernameOwnerResolved`/`UsernameOwnerNotFound`.
    QueryUsernameOwner { username: String },

    /// Asks `peer` for its current chain tip and, if it's heavier than
    /// this node's own, fetches and applies whatever blocks are missing.
    /// Answered by `P2pEvent::ChainSyncCompleted`/`ChainSyncFailed`. Dial
    /// first if not already connected.
    RequestChainSync { peer: PeerId },

    /// This node's own current ledger chain tip — for building a new
    /// claim's `anchor_block_hash`/`anchor_height` (see
    /// `spiritchat_ledger_core::Transaction::new_claim`), since a claim
    /// must anchor to a real, recent block. Answered synchronously (no
    /// network round trip) by `P2pEvent::ChainTipChanged`, the same event
    /// a real tip change fires — querying and changing produce the same
    /// shape of answer either way.
    QueryChainTip,

    /// Starts (or restarts, if already mining) this node's mining loop,
    /// attributing any block it successfully mines to `public_key`. Mining
    /// runs continuously — one attempt at a time, restarted with a fresh
    /// candidate whenever the tip changes (locally mined, gossiped, or
    /// synced) or a prior attempt finishes — until `StopMining`. The app
    /// layer is responsible for deciding *when* this should be active
    /// (e.g. only in the foreground while charging); this crate just does
    /// what it's told. Successful blocks surface as
    /// `P2pEvent::NewBlockMined`, same as any other new tip.
    StartMining { public_key: [u8; 32] },

    /// Stops the mining loop started by `StartMining`. A no-op if not
    /// currently mining.
    StopMining,

    /// What share of one core the nonce search is allowed to use, as a
    /// percentage from 1 to 100. Defaults to 100 — the behaviour before
    /// this existed — and applies to the next and all subsequent mining
    /// attempts.
    ///
    /// Mining is an unbroken `loop` with no yield in it, so at 100 it
    /// saturates a core for as long as it runs. That is fine on a machine
    /// bought for it and rude on one shared with something that matters —
    /// and it is usually shared, because the natural place to run a
    /// standing relay is a box that already does something else.
    ///
    /// **Giving up most of a core costs this network nothing.** Difficulty
    /// retargets toward a fixed block time (see `ledger-core`'s
    /// `TARGET_BLOCK_TIME_SECS`), so with few miners it settles at
    /// whatever rate the miners actually supply: a node mining at a
    /// quarter speed confirms claims just as promptly, against a
    /// proportionally lower difficulty. The share matters for the chain's
    /// resistance to a competing miner, not for whether claims confirm.
    ///
    /// Deliberately enforced in the search itself rather than left to the
    /// operator's init system: a cgroup quota only exists where someone
    /// knew to configure one, and the node should be a good neighbour by
    /// default on any host.
    SetMiningIntensity { percent: u8 },

    /// Turns this node's Loopix-style dummy traffic generation (drop cover
    /// and loop packets toward known mix relays, on `MIX_DUMMY_TRAFFIC_INTERVAL`)
    /// on or off. Defaults to off at spawn — unlike passive per-packet mix
    /// forwarding (always on for whoever routes traffic through this node;
    /// cheap, event-driven, needs no gate) and `AnnounceMixRelay` (a one-shot
    /// the app calls whenever it wants), sustained dummy traffic is an
    /// ongoing background cost the app layer should only opt into when it's
    /// judged worth paying — e.g. `MixRelayController` on iOS, mirroring
    /// `StartMining`/`StopMining`'s own foreground+charging gate.
    SetMixDummyTrafficActive { enabled: bool },

    /// Cleanly stops the event loop — after this, `next_event` returns
    /// `None` and the node can no longer be used; a new identity needs a
    /// new `P2pNode::spawn`, not a reused one. For an app-level "sign out":
    /// dropping every `P2pNode`/`FfiP2pNode` reference alone doesn't stop a
    /// node whose event loop is still being actively polled by something
    /// (e.g. a background task awaiting `next_event`) — that task holds its
    /// own reference alive for as long as it keeps looping. This command
    /// breaks that loop explicitly instead of relying on reference counting
    /// to happen to reach zero.
    Shutdown,
}
