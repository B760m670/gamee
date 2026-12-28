"""Verify a signed APK, then optionally upload it and prepare a reviewed feed change."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

from sign import PACKAGE, command, require, sha256, verify_signed

REPO = "B760m670/gamee"
TAG = "spirit-node-android"
CHANNEL = Path(__file__).with_name("update.json")


def describe(apk):
    info = command(os.environ.get("AAPT2", "aapt2"), "dump", "badging", apk)
    match = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", info)
    require(match and match[1] == PACKAGE, "Wrong package")
    code, name = int(match[2]), match[3]
    require(3 <= code <= 2_100_000_000 and re.fullmatch(r"[a-zA-Z0-9._+-]{1,48}", name),
            "Unsupported version")
    require("android.permission.REQUEST_INSTALL_PACKAGES" in info, "Updater permission missing")
    verify_signed(apk, code, name)
    size = apk.stat().st_size
    require(0 < size <= 256 * 1024**2, "Unsupported size")
    with apk.open("rb") as stream:
        digest = sha256(stream)
    return dict(versionCode=code, versionName=name, size=size, sha256=digest,
                apkUrl=f"https://github.com/{REPO}/releases/download/{TAG}/SpiritNode-{code}.apk")


def advance(previous, candidate):
    require(previous["packageName"] == PACKAGE, "Wrong channel")
    current = previous["release"]
    require(current is None or current["versionCode"] < candidate["versionCode"] or current == candidate,
            "Refusing rollback or replacement of a published build")
    return {"packageName": PACKAGE, "release": candidate}


def check_asset(entry, candidate):
    require(entry["browser_download_url"] == candidate["apkUrl"]
            and entry["state"] == "uploaded"
            and entry["size"] == candidate["size"]
            and entry["digest"] == "sha256:" + candidate["sha256"],
            "Public asset doesn't match signed build")


def release_assets():
    url = f"repos/{REPO}/releases/tags/{TAG}"
    release = json.loads(command("gh", "api", url))
    require(release["tag_name"] == TAG and release["prerelease"] and not release["draft"],
            "Wrong release channel")
    # Older gh clients support --paginate but not --slurp. Emit one object per line.
    rows = command("gh", "api", "--paginate", "--jq", ".[] | @json",
                   f"repos/{REPO}/releases/{release['id']}/assets?per_page=100")
    return {entry["name"]: entry for entry in map(json.loads, rows.splitlines())}


def publish(apk, candidate):
    name = candidate["apkUrl"].rsplit("/", 1)[1]
    # The channel must be created explicitly. Never overwrite an existing file.
    assets = release_assets()
    if name not in assets:
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder) / name
            shutil.copyfile(apk, target)
            require(describe(target) == candidate, "Build changed during staging")
            command("gh", "release", "upload", TAG, str(target), "-R", REPO)
        assets = release_assets()
    check_asset(assets[name], candidate)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("--publish", action="store_true", help="Upload public APK and update local feed file")
    args = parser.parse_args()
    item = describe(args.apk)
    old = CHANNEL.read_text(encoding="utf-8")
    new = json.dumps(advance(json.loads(old), item), indent=2) + "\n"
    if args.publish:
        publish(args.apk, item)
        require(CHANNEL.read_text(encoding="utf-8") == old, "Feed changed concurrently")
        CHANNEL.write_text(new, encoding="utf-8")
    print(new, end="")
