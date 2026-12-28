//! Native WSS on an operator's own IP. TLS authenticates the endpoint,
//! then the standard Noise handshake authenticates the expected PeerId.
use crate::{Multiaddr, P2pError, Result};
use libp2p::{
    core::transport::{DialOpts, ListenerId, TransportError, TransportEvent},
    multiaddr::Protocol,
    websocket::tls,
    Transport,
};
use rustls_pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
use std::{
    net::SocketAddr,
    pin::Pin,
    task::{Context, Poll},
};

/// Optional extra listener. Clients always use the bundled WebPKI roots.
/// Use a certificate with an IP subject alternative name for the advertised IP.
pub struct WssListener {
    pub(crate) bind: Multiaddr,
    pub(crate) tls: tls::Config,
}

impl WssListener {
    pub fn from_pem(bind: SocketAddr, chain: &[u8], key: &[u8]) -> Result<Self> {
        let invalid = || P2pError::Setup("invalid WSS certificate chain or private key".into());
        let certs = CertificateDer::pem_slice_iter(chain)
            .map(|der| {
                der.map(|c| tls::Certificate::new(c.to_vec()))
                    .map_err(|_| invalid())
            })
            .collect::<Result<Vec<_>>>()?;
        let key = PrivateKeyDer::from_pem_slice(key).map_err(|_| invalid())?;
        // libp2p's infallible constructor expects structurally valid DER.
        PrivateKeyDer::try_from(key.secret_der()).map_err(|_| invalid())?;
        let tls = tls::Config::new(tls::PrivateKey::new(key.secret_der().to_vec()), certs)
            .map_err(|_| invalid())?;
        Ok(Self {
            bind: Multiaddr::from(bind.ip())
                .with(Protocol::Tcp(bind.port()))
                .with(Protocol::Wss("/".into())),
            tls,
        })
    }
}

// libp2p-websocket accepts plaintext WS and arbitrary URL paths by default.
// Restrict even addresses learned from untrusted Kademlia or Identify traffic.
pub(crate) struct SecureOnly<T>(pub T);

fn secure(addr: &Multiaddr) -> bool {
    let mut parts = addr.iter();
    matches!(parts.next(), Some(Protocol::Ip4(_) | Protocol::Ip6(_)))
        && matches!(parts.next(), Some(Protocol::Tcp(_)))
        && matches!(parts.next(), Some(Protocol::Wss(p)) if p == "/")
        && matches!(parts.next(), None | Some(Protocol::P2p(_)))
        && parts.next().is_none()
}

impl<T: Transport + Unpin> Transport for SecureOnly<T> {
    type Output = T::Output;
    type Error = T::Error;
    type ListenerUpgrade = T::ListenerUpgrade;
    type Dial = T::Dial;

    fn listen_on(
        &mut self,
        id: ListenerId,
        addr: Multiaddr,
    ) -> std::result::Result<(), TransportError<Self::Error>> {
        if !secure(&addr) {
            return Err(TransportError::MultiaddrNotSupported(addr));
        }
        self.0.listen_on(id, addr)
    }

    fn remove_listener(&mut self, id: ListenerId) -> bool {
        self.0.remove_listener(id)
    }

    fn dial(
        &mut self,
        addr: Multiaddr,
        opts: DialOpts,
    ) -> std::result::Result<Self::Dial, TransportError<Self::Error>> {
        if !secure(&addr) {
            return Err(TransportError::MultiaddrNotSupported(addr));
        }
        self.0.dial(addr, opts)
    }

    fn poll(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<TransportEvent<Self::ListenerUpgrade, Self::Error>> {
        Pin::new(&mut self.get_mut().0).poll(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_root_wss_path_is_accepted() {
        let tcp = "/ip4/127.0.0.1/tcp/443";
        assert!(secure(&format!("{tcp}/wss").parse().unwrap()));
        assert!(!secure(&format!("{tcp}/ws").parse().unwrap()));
        assert!(!secure(&format!("{tcp}/wss/ws").parse().unwrap()));
        assert!(!secure(&format!("{tcp}/wss/p2p-circuit").parse().unwrap()));
        let custom = tcp
            .parse::<Multiaddr>()
            .unwrap()
            .with(Protocol::Wss("/other".into()));
        assert!(!secure(&custom));
        let malformed = b"-----BEGIN PRIVATE KEY-----\nAQID\n-----END PRIVATE KEY-----\n";
        assert!(WssListener::from_pem("127.0.0.1:443".parse().unwrap(), b"", malformed).is_err());
    }
}
