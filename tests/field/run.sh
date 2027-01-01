#!/usr/bin/env bash
# Use a disposable Linux VM with iproute2 and passwordless sudo. Only the
# network setup runs as root. Each instance uses its own fresh data directory.
set -euo pipefail
: "${CARGO_TARGET_DIR:?Set an absolute path to the cargo target directory}"
bin="$CARGO_TARGET_DIR/release"
mode=${1:-tcp}
if [[ $mode != volunteer ]]; then test -x "$bin/spirit-node"; fi
case "$mode" in
  tcp|volunteer) test -x "$bin/examples/field" ;;
  wss) test -x "$bin/field-wss" ;;
  *) exit 2 ;;
esac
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

tls=()
if [[ $mode == wss ]]; then
  # The changes affect the disposable network namespaces only. The CLI
  # runs as the invoking user and has no access to the host interfaces.
  sudo ip netns exec "$r" sysctl -qw net.ipv4.ip_unprivileged_port_start=443
  for ns in "$a" "$b"; do
    sudo ip netns exec "$ns" iptables -A OUTPUT -o uplink -p tcp --dport 443 -j ACCEPT
    sudo ip netns exec "$ns" iptables -A OUTPUT -o uplink -j DROP
  done
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 \
    -subj '/CN=Spirit Fixture' -addext 'subjectAltName=IP:10.72.1.1,IP:10.72.2.1' \
    -addext 'basicConstraints=critical,CA:FALSE' \
    -keyout "$work/key.pem" -out "$work/chain.pem"
  openssl x509 -in "$work/chain.pem" -outform DER -out "$work/test-root.der"
  tls=(--wss-bind 0.0.0.0:443 --wss-cert "$work/chain.pem" --wss-key "$work/key.pem")
fi

port=41417
if [[ $mode == volunteer ]]; then
  run_in_namespace "$r" "$bin/examples/field" volunteer >"$work/node.log" 2>&1 &
  operator=$!
  await_log "$work/node.log" '^CLIENT ' "$operator"
  read -r _ peer port < <(grep '^CLIENT ' "$work/node.log")
  [[ $port =~ ^[0-9]{1,5}$ ]]
else
  run_in_namespace "$r" "$bin/spirit-node" --no-mdns --no-release-seeds --port "$port" "${tls[@]}" --data-dir "$work/node" >"$work/node.log" 2>&1 &
  operator=$!
  await_log "$work/node.log" 'standing relay up' "$operator"
  peer=$(sed -n 's/.*standing relay up .*peer id //p' "$work/node.log")
fi
[[ $peer =~ ^12D3Koo[1-9A-HJ-NP-Za-km-z]{45}$ ]]
run_client() {
  local ns=$1 role=$2 ip=$3
  if [[ $mode == wss ]]; then
    run_in_namespace "$ns" env FIELD_ROLE="$role" FIELD_ENDPOINT="/ip4/$ip/tcp/443/wss/p2p/$peer" \
      FIELD_CA="$work/test-root.der" "$bin/field-wss" --nocapture --ignored --exact node::field::wss_client
  else
    run_in_namespace "$ns" "$bin/examples/field" "$role" "/ip4/$ip/tcp/$port/p2p/$peer"
  fi
}
run_client "$b" recipient 10.72.2.1 >"$work/recipient.log" 2>&1 &
recipient=$!
await_log "$work/recipient.log" '^READY$' "$recipient"
if [[ $mode == wss ]]; then
  # Simulate an unavailable uplink during the first search. Affect only the
  # disposable sender namespace. Its only permitted egress after recovery
  # remains TCP/443. Neither client receives the other client's address.
  block=(OUTPUT -o uplink -p tcp --dport 443 -j REJECT --reject-with tcp-reset)
  sudo ip netns exec "$a" iptables -I "${block[@]}"
  run_client "$a" sender 10.72.1.1 >"$work/sender.log" 2>&1 &
  sender=$!
  await_log "$work/sender.log" '^Search waiting$' "$sender"
  sleep 4
  if grep -Eq 'Sender verified username|Sender decrypted reply|^Search resolved' "$work/sender.log"; then
    echo "Unexpected discovery with no route" >&2
    exit 1
  fi
  sudo ip netns exec "$a" iptables -D "${block[@]}"
  wait "$sender"
  echo "Original search resumed after loss of uplink, only TCP 443 available"
else
  run_client "$a" sender 10.72.1.1 >"$work/sender.log" 2>&1
fi
wait "$recipient"
grep -q 'Sender verified username from ledger' "$work/sender.log"
grep -q 'Recipient authenticated and decrypted first message' "$work/recipient.log"
grep -q 'Sender decrypted reply' "$work/sender.log"
if [[ $mode == wss ]]; then
  if grep -q 'address announcement failed:' "$work/node.log"; then
    echo "Operator published before it had a DHT route" >&2
    exit 1
  fi
  for role in sender recipient; do
    grep -q 'Verified WSS/443' "$work/$role.log"
  done
fi
if [[ $mode == volunteer ]]; then
  grep -q '^Volunteer carried circuit' "$work/node.log"
fi
echo "Verified independent first contact with no direct route ($mode)"
