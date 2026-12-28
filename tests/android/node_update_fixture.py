"""Build a test-only source copy with an embedded update. No live feed, keystore or network required."""
from pathlib import Path
import hashlib
import json
import re
import shutil

source = Path("apps/spirit-node-android")
dest = Path("fixture/apps/spirit-node-android")
shutil.copytree(source, dest, ignore=shutil.ignore_patterns(".gradle", ".kotlin", "build", "local.properties"))
bindings = Path("apps/mobile/ios/modules/spiritchat-crypto-core/android/generated")
link = Path("fixture") / bindings
link.parent.mkdir(parents=True, exist_ok=True)
link.symlink_to(bindings.resolve(), target_is_directory=True)

lan = bindings.parent / "src/main/java/org/spirit/lan"
shared = Path("fixture") / lan
shared.parent.mkdir(parents=True, exist_ok=True)
shared.symlink_to(lan.resolve(), target_is_directory=True)

gradle = dest / "build.gradle.kts"
text = gradle.read_text()
code = int(re.search(r"versionCode = (\d+)", text)[1])
name = re.search(r'versionName = "([^"]+)"', text)[1]
assert code >= 3
gradle.write_text(text.replace(f"versionCode = {code}", f"versionCode = {code - 1}")
                  .replace(f'versionName = "{name}"', 'versionName = "test-fixture"'))
assets = dest / "src/main/assets"
assets.mkdir(parents=True, exist_ok=True)
apk = Path("after.apk")
shutil.copyfile(apk, assets / "candidate.apk")
entry = dict(versionCode=code, versionName=name, size=apk.stat().st_size,
             sha256=hashlib.sha256(apk.read_bytes()).hexdigest(),
             apkUrl=f"https://github.com/B760m670/gamee/releases/download/spirit-node-android/SpiritNode-{code}.apk")
(assets / "update.json").write_text(json.dumps(dict(packageName="org.spirit.node.preview", release=entry)))
updater = dest / "src/main/java/org/spirit/node/NodeUpdater.kt"
marker = "internal class NodeUpdater(private val context: Context) {"
assert updater.read_text().count(marker) == 1
updater.write_text(updater.read_text().replace(marker, marker + '''
    private fun <T> fetchUpdate(resource: String, consume: (java.io.InputStream) -> T): T =
        context.assets.open(if (resource == MANIFEST) "update.json" else "candidate.apk").use(consume)
'''))
