//! Mirrors `spiritchat_p2p_core::P2pEvent` for the FFI boundary. PeerIds
//! and Multiaddrs cross as their string forms (`PeerId`/`Multiaddr` both
//! have stable, parseable `Display` impls) rather than exposing libp2p's
//! own types to Kotlin/Swift — consistent with how the rest of this crate
//! stays byte/string-oriented at the boundary instead of leaking the
//! underlying Rust crates' types.

use spiritchat_p2p_core::P2pEvent;

#[derive(uniffi::Enum)]
pub enum FfiP2pEvent {
    ListeningOn { address: String },
    ListenAddressExpired { address: String },
    PeerDiscoveredLocally { peer_id: String },
    PeerConnected { peer_id: String },
    PeerIdentified { peer_id: String, supports_chain_sync: bool },
    PeerDisconnected { peer_id: String },
    DialFailed { peer_id: Option<String>, reason: String },
    RelayReservationFailed { reason: String },
    InternetSearch { username: String, stage: String },
    EnvelopeReceived { from_peer_id: String, bytes: Vec<u8> },
    EnvelopeDelivered { to_peer_id: String },
    EnvelopeDeliveryFailed { to_peer_id: String, reason: String },
    PeerAddressesResolved { peer_id: String, addresses: Vec<String> },
    PeerAddressResolutionFailed { peer_id: String },
    AddressesAnnounced,
    AddressAnnouncementFailed { reason: String },
    SingleUseBlobsExhausted { id: Vec<u8> },
    BlobFetched { peer_id: String, id: Vec<u8>, bytes: Vec<u8> },
    BlobFetchFailed { peer_id: String, id: Vec<u8>, reason: String },
    ContactCardAnnounced,
    ContactCardAnnouncementFailed { reason: String },
    ContactCardResolved { owner_identity_public_key: Vec<u8>, card: Vec<u8> },
    ContactCardResolutionFailed { owner_identity_public_key: Vec<u8> },
    AvatarPointerAnnounced,
    AvatarPointerAnnouncementFailed { reason: String },
    AvatarPointerResolved { peer_id: String, avatar_content_id: Vec<u8> },
    AvatarPointerResolutionFailed { peer_id: String },
    RecoveryBackupAnnounced,
    RecoveryBackupAnnouncementFailed { reason: String },
    RecoveryBackupResolved { owner_identity_public_key: Vec<u8>, backup: Vec<u8> },
    RecoveryBackupResolutionFailed { owner_identity_public_key: Vec<u8> },
    UsernameResolved { username: String, claim: Vec<u8> },
    UsernameResolutionFailed { username: String },
    UsernameAnnounced { username: String },
    UsernameAnnouncementFailed { username: String, reason: String },
    ChainTipChanged { height: u64, hash: String },
    LedgerSubmissionRejected { reason: String },
    /// Acknowledges only local validation, not ownership or propagation.
    UsernameClaimResult { username: String, queued: bool },
    UsernameOwnerResolved { username: String, owner_public_key: Vec<u8>, claimed_at_height: u64 },
    UsernameOwnerNotFound { username: String },
    ChainSyncCompleted { peer_id: String, height: u64 },
    ChainSyncFailed { peer_id: String, reason: String },
    NewBlockMined { height: u64 },
    MixPacketArrived { payload: Vec<u8> },
    MixForwardFailed { reason: String },
    MixRelayDiscovered { peer_id: String },
    PublicRelayAnnounced,
    PublicRelayAnnouncementFailed { reason: String },
    PublicRelayDiscovered { peer_id: String },
    MailboxDepositStored,
    MailboxEnvelopeRetrieved { envelope: Vec<u8> },
}

impl From<P2pEvent> for FfiP2pEvent {
    fn from(event: P2pEvent) -> Self {
        match event {
            P2pEvent::ListeningOn(address) => Self::ListeningOn { address: address.to_string() },
            P2pEvent::ListenAddressExpired(address) => Self::ListenAddressExpired { address: address.to_string() },
            P2pEvent::PeerDiscoveredLocally(peer) => {
                Self::PeerDiscoveredLocally { peer_id: peer.to_string() }
            }
            P2pEvent::PeerConnected(peer) => Self::PeerConnected { peer_id: peer.to_string() },
            P2pEvent::PeerIdentified { peer, supports_chain_sync } => Self::PeerIdentified { peer_id: peer.to_string(), supports_chain_sync },
            P2pEvent::PeerDisconnected(peer) => Self::PeerDisconnected { peer_id: peer.to_string() },
            P2pEvent::DialFailed { peer, reason } => {
                Self::DialFailed { peer_id: peer.map(|p| p.to_string()), reason }
            }
            P2pEvent::RelayReservationFailed { reason } => Self::RelayReservationFailed { reason },
            P2pEvent::InternetSearch { username, stage } => Self::InternetSearch { username, stage },
            P2pEvent::EnvelopeReceived { from, bytes } => {
                Self::EnvelopeReceived { from_peer_id: from.to_string(), bytes }
            }
            P2pEvent::EnvelopeDelivered { to } => Self::EnvelopeDelivered { to_peer_id: to.to_string() },
            P2pEvent::EnvelopeDeliveryFailed { to, reason } => {
                Self::EnvelopeDeliveryFailed { to_peer_id: to.to_string(), reason }
            }
            P2pEvent::PeerAddressesResolved { peer, addresses } => Self::PeerAddressesResolved {
                peer_id: peer.to_string(),
                addresses: addresses.iter().map(ToString::to_string).collect(),
            },
            P2pEvent::PeerAddressResolutionFailed { peer } => {
                Self::PeerAddressResolutionFailed { peer_id: peer.to_string() }
            }
            P2pEvent::AddressesAnnounced => Self::AddressesAnnounced,
            P2pEvent::AddressAnnouncementFailed { reason } => Self::AddressAnnouncementFailed { reason },
            P2pEvent::SingleUseBlobsExhausted { id } => Self::SingleUseBlobsExhausted { id },
            P2pEvent::BlobFetched { peer, id, bytes } => {
                Self::BlobFetched { peer_id: peer.to_string(), id, bytes }
            }
            P2pEvent::BlobFetchFailed { peer, id, reason } => {
                Self::BlobFetchFailed { peer_id: peer.to_string(), id, reason }
            }
            P2pEvent::ContactCardAnnounced => Self::ContactCardAnnounced,
            P2pEvent::ContactCardAnnouncementFailed { reason } => Self::ContactCardAnnouncementFailed { reason },
            P2pEvent::ContactCardResolved { owner_identity_public_key, card } => {
                Self::ContactCardResolved { owner_identity_public_key, card }
            }
            P2pEvent::ContactCardResolutionFailed { owner_identity_public_key } => {
                Self::ContactCardResolutionFailed { owner_identity_public_key }
            }
            P2pEvent::AvatarPointerAnnounced => Self::AvatarPointerAnnounced,
            P2pEvent::AvatarPointerAnnouncementFailed { reason } => {
                Self::AvatarPointerAnnouncementFailed { reason }
            }
            P2pEvent::AvatarPointerResolved { owner, avatar_content_id } => {
                Self::AvatarPointerResolved { peer_id: owner.to_string(), avatar_content_id }
            }
            P2pEvent::RecoveryBackupAnnounced => Self::RecoveryBackupAnnounced,
            P2pEvent::RecoveryBackupAnnouncementFailed { reason } => {
                Self::RecoveryBackupAnnouncementFailed { reason }
            }
            P2pEvent::RecoveryBackupResolved { owner_identity_public_key, backup } => {
                Self::RecoveryBackupResolved { owner_identity_public_key, backup }
            }
            P2pEvent::RecoveryBackupResolutionFailed { owner_identity_public_key } => {
                Self::RecoveryBackupResolutionFailed { owner_identity_public_key }
            }
            P2pEvent::AvatarPointerResolutionFailed { owner } => {
                Self::AvatarPointerResolutionFailed { peer_id: owner.to_string() }
            }
            P2pEvent::UsernameResolved { username, claim } => {
                Self::UsernameResolved { username, claim }
            }
            P2pEvent::UsernameResolutionFailed { username } => {
                Self::UsernameResolutionFailed { username }
            }
            P2pEvent::UsernameAnnounced { username } => Self::UsernameAnnounced { username },
            P2pEvent::UsernameAnnouncementFailed { username, reason } => {
                Self::UsernameAnnouncementFailed { username, reason }
            }
            P2pEvent::ChainTipChanged { height, hash } => Self::ChainTipChanged { height, hash },
            P2pEvent::UsernameClaimResult { username, queued } => Self::UsernameClaimResult { username, queued },
            P2pEvent::LedgerSubmissionRejected { reason } => Self::LedgerSubmissionRejected { reason },
            P2pEvent::UsernameOwnerResolved { username, owner_public_key, claimed_at_height } => {
                Self::UsernameOwnerResolved { username, owner_public_key, claimed_at_height }
            }
            P2pEvent::UsernameOwnerNotFound { username } => Self::UsernameOwnerNotFound { username },
            P2pEvent::ChainSyncCompleted { peer, height } => Self::ChainSyncCompleted { peer_id: peer.to_string(), height },
            P2pEvent::ChainSyncFailed { peer, reason } => {
                Self::ChainSyncFailed { peer_id: peer.to_string(), reason }
            }
            P2pEvent::NewBlockMined { height } => Self::NewBlockMined { height },
            P2pEvent::MixPacketArrived { payload } => Self::MixPacketArrived { payload },
            P2pEvent::MixForwardFailed { reason } => Self::MixForwardFailed { reason },
            P2pEvent::MixRelayDiscovered { peer } => Self::MixRelayDiscovered { peer_id: peer.to_string() },
            P2pEvent::PublicRelayAnnounced => Self::PublicRelayAnnounced,
            P2pEvent::PublicRelayAnnouncementFailed { reason } => Self::PublicRelayAnnouncementFailed { reason },
            P2pEvent::PublicRelayDiscovered { peer } => Self::PublicRelayDiscovered { peer_id: peer.to_string() },
            P2pEvent::MailboxDepositStored => Self::MailboxDepositStored,
            P2pEvent::MailboxEnvelopeRetrieved { envelope } => Self::MailboxEnvelopeRetrieved { envelope },
        }
    }
}
