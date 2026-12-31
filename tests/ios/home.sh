#!/usr/bin/env bash
set -euo pipefail
out="$PWD/ios-home-results"
work="$(mktemp -d)"
app="$work/HomeSmoke.app"
id="dev.spiritchat.tests.home"
mkdir -p "$app" "$out"
runtime=$(xcrun simctl list runtimes -j | python3 -c 'import json,sys
print(max((d for d in json.load(sys.stdin)["runtimes"] if ".iOS-" in d["identifier"] and d["isAvailable"]), key=lambda d: tuple(map(int,d["version"].split("."))))["identifier"])')
phone=$(xcrun simctl create SpiritHome com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro "$runtime")
trap 'xcrun simctl delete "$phone" || true' EXIT
xcrun simctl boot "$phone"
cd apps/mobile/ios/modules/spirit-ui/ios
xcrun --sdk iphonesimulator swiftc -swift-version 5 -parse-as-library -whole-module-optimization \
  -target "$(uname -m)-apple-ios16.4-simulator" -sdk "$(xcrun --sdk iphonesimulator --show-sdk-path)" \
  Home*.swift SpiritHome.swift Chat*.swift "$OLDPWD/tests/ios/"*Smoke.swift -o "$app/HomeSmoke"
cat > "$app/Info.plist" <<PLIST
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>HomeSmoke</string>
  <key>CFBundleIdentifier</key><string>$id</string>
  <key>CFBundleName</key><string>HomeSmoke</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>SpiritChannelVersion</key><string>preview</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSRequiresIPhoneOS</key><true/>
  <key>MinimumOSVersion</key><string>16.4</string>
  <key>UILaunchScreen</key><dict/>
  <key>UIDeviceFamily</key><array><integer>1</integer></array>
  <key>UIApplicationSceneManifest</key><dict>
    <key>UIApplicationSupportsMultipleScenes</key><false/>
    <key>UISceneConfigurations</key><dict/>
  </dict>
</dict></plist>
PLIST
codesign --force --sign - "$app"
xcrun simctl bootstatus "$phone" -b
xcrun simctl install "$phone" "$app"
data=$(xcrun simctl get_app_container "$phone" "$id" data)
# Forward the process console to files on the runner. --stdout/--stderr
# paths would be opened inside the iOS sandbox on newer runtimes.
xcrun simctl launch --console "$phone" "$id" > "$work/console" 2>&1 &
client=$!
for attempt in {1..210}; do
  if test -s "$data/Documents/result"; then
    grep -q PASS "$data/Documents/result"
    cp "$data"/Documents/*.png "$out/"
    echo 'Passed native inbox, search, contact, settings, conversation and routing checks'
    exit 0
  fi
  kill -0 "$client" 2>/dev/null || break
  sleep 1
done
tail -65 "$work/console" || true
ls -lah "$data/Documents/" || true
cat "$data/Documents/steps" || true
cp "$data"/Documents/*.png "$out/" 2>/dev/null || true
xcrun simctl io "$phone" screenshot "$out/failure.png" || true
find "$HOME/Library/Logs/DiagnosticReports" -name 'HomeSmoke*.ips' -exec head -c 3200 {} \; || true
exit 1
