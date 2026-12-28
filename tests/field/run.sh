#!/usr/bin/env bash
# Use a disposable Linux VM with iproute2 and passwordless sudo. Only the
# network setup runs as root. Each instance uses its own fresh data directory.
set -euo pipefail
: "${CARGO_TARGET_DIR:?Set an absolute path to the cargo target directory}"
bin="$CARGO_TARGET_DIR/release"
test -x "$bin/spirit-node" && test -x "$bin/examples/field"
work=$(mktemp -d)
user=$(id -un)
test "$user" != root
created=()
cleanup_field_test() {
  set +e
  for ns in "${created[@]}"; do
    sudo ip netns pids "$ns" | xargs -r sudo kill -TERM
  done
  sleep 1
  for ns in "${created[@]}"; do
    sudo ip netns del "$ns"
  done
  for logfile in "$work"/*.log; do
    if test -f "$logfile"; then echo "--- $(basename "$logfile")"; tail -80 "$logfile"; fi
  done
  rm -rf -- "$work"
}
trap cleanup_field_test EXIT
r=spirit-r-$$
a=spirit-a-$$
b=spirit-b-$$
for ns in "$r" "$a" "$b"; do
  sudo ip netns add "$ns"
  created+=("$ns")
  sudo ip -n "$ns" link set lo up
  sudo ip netns exec "$ns" sysctl -qw net.ipv4.ip_forward=0
  sudo ip netns exec "$ns" sysctl -qw net.ipv6.conf.default.disable_ipv6=1
done
attach_client() {
  local ns=$1 net=$2 other=$3
  sudo ip -n "$r" link add "lan$net" type veth peer name uplink netns "$ns"
  sudo ip -n "$r" addr add "10.72.$net.1/24" dev "lan$net"
  sudo ip -n "$r" link set "lan$net" up
  sudo ip -n "$ns" addr add "10.72.$net.2/24" dev uplink
  sudo ip -n "$ns" link set uplink up
  # Both relay interfaces are reachable. No gateway to the other client.
  sudo ip -n "$ns" route add "10.72.$other.1/32" via "10.72.$net.1"
  sudo ip -n "$ns" route get "10.72.$net.1"
  if sudo ip -n "$ns" route get "10.72.$other.2"; then
    echo "Unexpected direct client route" >&2
    exit 1
  fi
}
attach_client "$a" 1 2
attach_client "$b" 2 1
for ns in "$r" "$a" "$b"; do
  sudo ip -n "$ns" route
  test -z "$(sudo ip -n "$ns" route show default)"
  test -z "$(sudo ip -n "$ns" -6 route show default)"
done

run_in_namespace() {
  local ns=$1
  shift
  sudo ip netns exec "$ns" runuser -u "$user" -- timeout -k 3 170 "$@"
}
await_log() {
  for _ in {1..55}; do
    if grep -q "$2" "$1"; then return; fi
    kill -0 "$3"
    sleep 1
  done
  echo "Timeout waiting for $2" >&2
  exit 1
}

run_in_namespace "$r" "$bin/spirit-node" --no-mdns --no-release-seeds --port 41417 --data-dir "$work/node" >"$work/node.log" 2>&1 &
operator=$!
await_log "$work/node.log" 'standing relay up' "$operator"
peer=$(sed -n 's/.*standing relay up .*peer id //p' "$work/node.log")
[[ $peer =~ ^12D3Koo[1-9A-HJ-NP-Za-km-z]{45}$ ]]
run_in_namespace "$b" "$bin/examples/field" recipient "/ip4/10.72.2.1/tcp/41417/p2p/$peer" >"$work/recipient.log" 2>&1 &
recipient=$!
await_log "$work/recipient.log" '^READY$' "$recipient"
run_in_namespace "$a" "$bin/examples/field" sender "/ip4/10.72.1.1/tcp/41417/p2p/$peer" >"$work/sender.log" 2>&1
wait "$recipient"
grep -q 'Sender verified username from ledger' "$work/sender.log"
grep -q 'Recipient authenticated and decrypted first message' "$work/recipient.log"
grep -q 'Sender decrypted reply' "$work/sender.log"
echo "Verified independent first contact with no direct route"
