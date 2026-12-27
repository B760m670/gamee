#!/usr/bin/env bash
# Linux, swiftc 6, kotlinc 2.2+, JDK 17+. Set TEST_CP to a colon-separated
# classpath containing JNA, kotlinx-coroutines-core-jvm and org.json.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
app=$(cd "$here/../.." && pwd)
module="$app/modules/spiritchat-crypto-core"
crate="$app/../../../packages/crypto-core-ffi"
target="${CARGO_TARGET_DIR:-$crate/target}/release"
: "${TEST_CP:?Provide the test dependencies}"
work=$(mktemp -d)
peer=''
cleanup() {
  if [[ -n "$peer" ]]; then kill "$peer" 2>/dev/null || true; fi
  rm -rf "$work"
}
trap cleanup EXIT
if [[ "${SKIP_RUST_BUILD:-0}" != 1 ]]; then
  (cd "$crate"; cargo build --locked --release --lib --bin uniffi-bindgen)
fi
lib="$target/libspiritchat_crypto_core_ffi.so"
(cd "$crate"; "$target/uniffi-bindgen" generate --library "$lib" --language swift --language kotlin --no-format --out-dir "$work")
cd "$work"
sed '/use "Darwin"/d' spiritchat_crypto_core_ffiFFI.modulemap >module.modulemap
swiftc -swift-version 5 -I . -L "$target" -lspiritchat_crypto_core_ffi \
  spiritchat_crypto_core_ffi.swift "$module"/ios/{ChatManager,ChatStore,ConsentStore,GroupStore,DeliveryPolicy,Data+Hex}.swift \
  "$here/main.swift" -o swiftpeer
kotlinc -cp "$TEST_CP" uniffi/*/*.kt \
  "$module"/android/src/main/java/expo/modules/spiritchatcryptocore/{ChatEngine,Groups,PeerEvents,MediaTransfer}.kt \
  "$here/AndroidPeer.kt" "$here/../AndroidChatTest.kt" "$here/../AndroidNodeTest.kt" -include-runtime -d android.jar
export LD_LIBRARY_PATH="$target:${LD_LIBRARY_PATH:-}"
export HOME="$work" XDG_CONFIG_HOME="$work" XDG_DATA_HOME="$work"
run_test() {
  java -Djna.library.path="$target" -cp "$work/android.jar:$TEST_CP" "expo.modules.spiritchatcryptocore.$1"
}
java -Djna.library.path="$target" -cp "$work/android.jar:$TEST_CP" AndroidNodeTestKt
run_test AndroidChatTestKt
for first in kotlin swift; do
  mkdir -p "$work/$first/android"
  cd "$work/$first"
  export FIRST="$first" HOME="$PWD" XDG_CONFIG_HOME="$PWD" XDG_DATA_HOME="$PWD"
  "$work/swiftpeer" &
  peer=$!
  for _ in {1..100}; do if [[ -f swift.invite ]]; then break; fi; sleep .1; done
  test -f swift.invite
  cd android
  run_test AndroidPeerKt
  kill "$peer"
  wait "$peer" || true
  peer=''
done
