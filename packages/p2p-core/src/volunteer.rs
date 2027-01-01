//! Relay v2 on an ordinary client, only after local consent. A connection's
//! protocols are negotiated once. Never deliver a late handler event from
//! an earlier generation to the current relay.
use libp2p::{
    core::{transport::PortUse, Endpoint},
    relay,
    swarm::{
        behaviour::toggle::Toggle, ConnectionDenied, ConnectionId, FromSwarm, NetworkBehaviour,
        THandler, THandlerInEvent, THandlerOutEvent, ToSwarm,
    },
    Multiaddr, PeerId,
};
use std::{
    collections::{HashSet, VecDeque},
    task::{Context, Poll},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Default)]
pub struct VolunteerStatus {
    pub requested: bool,
    pub enabled: bool,
    pub reservations: u32,
    pub circuits: u32,
    pub accepted: u32,
}

impl VolunteerStatus {
    pub(crate) fn observe(&mut self, event: &relay::Event) {
        if !self.enabled {
            return;
        }
        use relay::Event::*;
        match event {
            ReservationReqAccepted { renewed: false, .. } => self.reservations += 1,
            ReservationClosed { .. } | ReservationTimedOut { .. } => {
                self.reservations = self.reservations.saturating_sub(1)
            }
            CircuitReqAccepted { .. } => {
                self.circuits += 1;
                self.accepted = self.accepted.saturating_add(1);
            }
            CircuitClosed { .. } => self.circuits = self.circuits.saturating_sub(1),
            _ => {}
        }
    }
}

// Bound the aggregate number of requests even if the remote rotates Peer IDs.
// This limit covers one activation, not IP/TLS overhead or the rest of the app.
#[derive(Default)]
struct Hourly(VecDeque<Instant>);
impl relay::RateLimiter for Hourly {
    fn try_next(&mut self, _: PeerId, _: &Multiaddr, now: Instant) -> bool {
        while self
            .0
            .front()
            .is_some_and(|t| now.duration_since(*t) >= Duration::from_secs(3600))
        {
            self.0.pop_front();
        }
        if self.0.len() >= 120 {
            return false;
        }
        self.0.push_back(now);
        true
    }
}

fn mobile_config() -> relay::Config {
    let mut config = relay::Config {
        max_reservations: 8,
        max_reservations_per_peer: 1,
        reservation_duration: Duration::from_secs(600),
        max_circuits: 2,
        max_circuits_per_peer: 1,
        max_circuit_duration: Duration::from_secs(90),
        max_circuit_bytes: 128 * 1024,
        ..Default::default()
    };
    config
        .circuit_src_rate_limiters
        .push(Box::<Hourly>::default());
    config
        .reservation_rate_limiters
        .push(Box::<Hourly>::default());
    config
}

pub struct CircuitRelay {
    operator: bool,
    server: Toggle<relay::Behaviour>,
    direct: HashSet<ConnectionId>,
}

impl CircuitRelay {
    pub(crate) fn new(peer: PeerId, operator: bool) -> Self {
        let server = operator.then(|| {
            relay::Behaviour::new(
                peer,
                relay::Config {
                    max_circuits: 32,
                    max_circuits_per_peer: 4,
                    max_reservations: 96,
                    max_reservations_per_peer: 2,
                    ..Default::default()
                },
            )
        });
        Self {
            operator,
            server: server.into(),
            direct: Default::default(),
        }
    }

    pub(crate) fn operator(&self) -> bool {
        self.operator
    }
    pub(crate) fn enabled(&self) -> bool {
        self.server.is_enabled()
    }

    // Drop old reservations and queued HOP actions before renewing direct
    // connections. Existing relayed connections have no HOP handler.
    pub(crate) fn switch(&mut self, peer: PeerId, on: bool) -> Vec<ConnectionId> {
        if self.operator || on == self.enabled() {
            return Vec::new();
        }
        self.server = on
            .then(|| relay::Behaviour::new(peer, mobile_config()))
            .into();
        self.direct.drain().collect()
    }
}

impl NetworkBehaviour for CircuitRelay {
    type ConnectionHandler = THandler<Toggle<relay::Behaviour>>;
    type ToSwarm = relay::Event;

    fn handle_established_inbound_connection(
        &mut self,
        id: ConnectionId,
        peer: PeerId,
        local: &Multiaddr,
        remote: &Multiaddr,
    ) -> Result<THandler<Self>, ConnectionDenied> {
        self.server
            .handle_established_inbound_connection(id, peer, local, remote)
    }
    fn handle_established_outbound_connection(
        &mut self,
        id: ConnectionId,
        peer: PeerId,
        addr: &Multiaddr,
        role: Endpoint,
        port: PortUse,
    ) -> Result<THandler<Self>, ConnectionDenied> {
        self.server
            .handle_established_outbound_connection(id, peer, addr, role, port)
    }
    fn on_swarm_event(&mut self, event: FromSwarm) {
        match event {
            // We can reserve a slot ourselves. Never hand our upstream
            // circuit back to a client as a direct path to this relay.
            FromSwarm::ExternalAddrConfirmed(e)
                if e.addr.iter().any(|p| p == libp2p::multiaddr::Protocol::P2pCircuit) => return,
            FromSwarm::ConnectionEstablished(e) if !e.endpoint.is_relayed() => {
                self.direct.insert(e.connection_id);
            }
            FromSwarm::ConnectionClosed(e) if !self.direct.remove(&e.connection_id) => return,
            _ => {}
        }
        self.server.on_swarm_event(event);
    }
    fn on_connection_handler_event(
        &mut self,
        peer: PeerId,
        id: ConnectionId,
        event: THandlerOutEvent<Self>,
    ) {
        if self.direct.contains(&id) {
            self.server.on_connection_handler_event(peer, id, event);
        }
    }
    fn poll(
        &mut self,
        cx: &mut Context<'_>,
    ) -> Poll<ToSwarm<Self::ToSwarm, THandlerInEvent<Self>>> {
        self.server.poll(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use relay::RateLimiter;

    #[test]
    fn quota_is_shared_across_identities_and_expires() {
        let mut quota = Hourly::default();
        let now = Instant::now();
        let addr = Multiaddr::empty();
        for _ in 0..120 {
            assert!(quota.try_next(PeerId::random(), &addr, now));
        }
        assert!(!quota.try_next(PeerId::random(), &addr, now + Duration::from_secs(3599)));
        assert!(quota.try_next(PeerId::random(), &addr, now + Duration::from_secs(3600)));
    }
}
