#!/usr/bin/env bash
# Test-only instrumentation. It is never packaged in the client.
set -euo pipefail
test "$(adb shell getprop ro.kernel.qemu | tr -d '\r')" = 1
dir="$(cd "$(dirname "$0")" && pwd)"
tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)
lib="$ANDROID_HOME/platforms/android-35/android.jar"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
javac --release 11 -classpath "$lib" -d . "$dir/NetworkProbe.java"
"$tools/d8" --min-api 28 --lib "$lib" com/spiritchat/test/network/NetworkProbe.class
"$tools/aapt2" link -I "$lib" --manifest "$dir/AndroidManifest.xml" -o probe.apk
zip -q probe.apk classes.dex
keytool -genkeypair -keystore test.p12 -storepass android -alias test -keyalg RSA -keysize 2048 -dname "CN=Local Emulator Test"
"$tools/apksigner" sign --ks test.p12 --ks-pass pass:android probe.apk
adb install --no-incremental probe.apk
