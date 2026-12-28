//! Standing node provider key, scoped to our own Kademlia protocol.
//! The legacy key and command names are retained for wire/API compatibility.

use libp2p::kad::RecordKey;

/// The one well-known provider key every standing relay announces under
/// and every node discovers by — fixed, like `behaviour`'s own protocol
/// names, and versioned the same way so a future incompatible scheme can
/// coexist during a migration.
const PUBLIC_RELAY_PROVIDER_KEY: &[u8] = b"/spiritchat/public-relay/1";

pub fn provider_key() -> RecordKey {
    RecordKey::new(&PUBLIC_RELAY_PROVIDER_KEY)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_provider_key_is_stable() {
        // Announcers and discoverers only ever meet through this exact
        // key — a change to it is a network-wide compatibility break and
        // must never happen by accident.
        assert_eq!(provider_key().to_vec(), b"/spiritchat/public-relay/1".to_vec());
    }
}
