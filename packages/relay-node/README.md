# spiritchat-relay

For the new cross-platform `spirit-node` CLI and standalone Android
app, use the [operator guide](../../docs/spirit-node.md). Both names use
the same Rust node and file formats. The instructions here describe the
legacy executable. It enables mining and mix cover traffic by default.
Spirit Node requires explicit opt-in for each.

The node routes private Kademlia queries, reserves circuits, forwards
opaque Sphinx packets and stores encrypted mailbox deposits. Operators
can observe endpoints, Peer IDs and timing. A small network offers little
protection from traffic analysis. Availability depends on reachable peers.

## Build and run

Build this branch locally. Older binaries from the relay channel may
still join a different DHT.

```bash
cd packages/relay-node
cargo build --release
./target/release/spiritchat-relay --port 4001 --data-dir /var/lib/spiritchat-relay
```

- `--port` — fixed TCP+QUIC listen port. Set one and open it in your
  firewall (both TCP and UDP) so fresh installs can dial in directly.
- `--data-dir` — holds the identity seed (the relay's stable identity —
  back it up if you care about keeping the same PeerId) plus the ledger
  and mailbox caches. Defaults to `./spiritchat-relay-data`.
- `--no-cover-traffic` — disables Loopix cover/loop traffic (on by
  default; costs on the order of hundreds of KB/hour).
- `--no-mine` — stops this relay mining the `@username` ledger (on by
  default; see [Mining](#mining)).
- `--bootstrap <multiaddr>` adds a seed. Repeat to use independent operators.
  Use the full Peer ID, e.g. `/ip4/10.0.0.5/tcp/4001/p2p/PEER`.
  `--save-bootstrap` replaces saved seeds with the current CLI list.
- `--no-mdns` disables LAN discovery.

Without reachable saved addresses, manually configured seeds, an incoming
connection or LAN discovery, the relay starts isolated. Once connected to
a compatible peer, it advertises in the scoped DHT.

## Mining

On by default. The relay grinds SHA-256 on **one core**, continuously,
looking for blocks that extend the `@username` ledger. Expect that core to
stay busy; the node deliberately never mines on more than one, so a relay
sharing a machine with other work stays a good neighbour.

This matters more than it might look. A `@username` claim is not registered
when a phone submits it — it is registered when it lands in a *mined block*.
Phones used to do that mining themselves, which is a poor use of a battery
and is not something the App Store allows, so the app's App Store build does
no mining at all and relies on relays for it.

The practical consequence: **if no relay anywhere is mining, no new username
can be registered.** Everything else keeps working — messages, groups,
media, mailboxes and mix routing never touch the ledger — but claims sit in
the mempool unconfirmed until some relay picks them up.

Use `--no-mine` if you are running a relay purely to help with message
delivery and would rather not spend the CPU. Running several relays where
only some mine is perfectly fine.

Blocks this relay finds are attributed to the public half of its identity
key (derived from the seed in `--data-dir`; the seed itself never leaves the
machine). There is no reward attached — the ledger has no currency, only
names — so attribution is just provenance.

## Run as a systemd service

```ini
[Unit]
Description=SpiritChat standing relay
After=network-online.target

[Service]
ExecStart=/usr/local/bin/spiritchat-relay --port 4001 --data-dir /var/lib/spiritchat-relay
Restart=on-failure
StateDirectory=spiritchat-relay

# Keep the relay strictly subordinate to whatever else the machine is
# for. Mining saturates a core by design, so on a box that is also doing
# real work these are not optional:
Nice=19               # mining yields the moment anything else wants the CPU
CPUWeight=20          # and loses the tie when it doesn't (normal is 100)
MemoryMax=512M        # a hard ceiling, so a leak or a bad estimate kills
MemorySwapMax=0       # the relay rather than the machine's real workload

[Install]
WantedBy=multi-user.target
```

## What it costs

Measured on an idle node (one core, release build), so treat these as a
**floor**: a relay with a populated DHT routing table, a gossipsub mesh
and real connections will sit above them.

| | idle | mining |
|---|---|---|
| Resident memory | 17 MB | 20 MB |
| CPU | ~0% | ~96% of one core |
| Threads | 7 | 7 |

Memory is small enough not to be the deciding factor on any realistic
host; **CPU is**. Mining is a continuously saturated core, so on a
single-core machine running anything else, use `--no-mine` — `Nice=19`
cannot conjure a second core.

Disk is roughly 1.6 KB per block, so the chain grows on the order of
100-200 MB/year at the 5-minute target block time, plus the mailbox's own
50 MB budget. On a fresh network expect a burst of blocks at first: the
difficulty starts trivially low and ratchets up over successive retargets
until it reaches that target.

## What it stores

- `identity.seed` — 32 bytes, `0600`. The relay's identity; delete it and
  the relay comes back as a brand new peer.
- `ledger.redb` — the public `@username` chain, same as every node.
- `mailbox.redb` — other people's encrypted, tag-addressed deposits
  (50 MB budget by default, 14-day retention, oldest evicted first).

- `ledger.bootstrap` and `ledger.peers` store manual seeds and verified outbound endpoints separately. Keep these files private.
