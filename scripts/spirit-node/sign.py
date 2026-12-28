"""Sign a verified Spirit Node release locally, without exposing the signing key to CI."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

CERT = "1db8f86db20ec08942f63beee21864cb72bd0697c8956060b66de33c55a1c94f"
PACKAGE = "org.spirit.node.preview"
SIGNER = ["java", "-jar", os.environ["APKSIGNER_JAR"]] if "APKSIGNER_JAR" in os.environ else ["apksigner"]


def command(*args):
    return subprocess.check_output(args, text=True)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(stream):
    digest = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def check_apk(apk, code, name):
    info = command(os.environ.get("AAPT2", "aapt2"), "dump", "badging", apk)
    require(f"package: name='{PACKAGE}' versionCode='{code}' versionName='{name}'" in info,
            "Unexpected package or version")
    require("application-debuggable" not in info and "application-testOnly" not in info,
            "Debug or test build")
    with zipfile.ZipFile(apk) as z:
        files = z.namelist()
        require(len(files) == len(set(files)), "Duplicate APK entries")
        for abi in ("arm64-v8a", "x86_64"):
            require(f"lib/{abi}/libspiritchat_crypto_core_ffi.so" in files, f"Missing native core for {abi}")


def verify_signed(signed, code, name):
    report = command(*SIGNER, "verify", "--verbose", "--print-certs", signed)
    require(re.findall(r"certificate SHA-256 digest: ([a-f0-9]{64})", report) == [CERT],
            "Unexpected signing certificate")
    require(re.search(r"Verified using v2 scheme .*: true", report), "Missing Android 8 signature")
    check_apk(signed, code, name)


def prepare(source, digest, code, name, output):
    keys = Path(os.environ["SPIRIT_NODE_SIGNING_DIR"])
    checksum = output.with_suffix(".apk.sha256")
    require(code >= 2 and output.suffix == ".apk" and not output.exists() and not checksum.exists(),
            "Choose a fresh .apk destination and a valid version code")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        unsigned = Path(temp) / "unsigned.apk"
        signed = Path(temp) / "signed.apk"
        with source.open("rb") as stream:
            require(sha256(stream) == digest.removeprefix("sha256:"), "Wrong GitHub artifact digest")
            stream.seek(0)
            with zipfile.ZipFile(stream) as z:
                entries = z.infolist()
                require(len(entries) == 1 and entries[0].filename.endswith("-unsigned.apk")
                        and entries[0].file_size <= 256 * 1024**2, "Expected one unsigned release APK")
                with z.open(entries[0]) as src, unsigned.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
        check_apk(unsigned, code, name)
        command(*SIGNER, "sign", "--ks", keys / "operator.p12", "--ks-key-alias", "operator",
                "--ks-pass", "file:" + str(keys / "password"), "--v4-signing-enabled", "false",
                "--out", signed, unsigned)
        verify_signed(signed, code, name)
        with signed.open("rb") as stream:
            line = f"{sha256(stream)}  {output.name}\n"
        os.link(signed, output)
        with checksum.open("x", encoding="utf8") as dst:
            dst.write(line)
        print(line, end="")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("digest", help="SHA-256 published by GitHub Actions for the unsigned artifact ZIP")
    parser.add_argument("code", type=int)
    parser.add_argument("name")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    prepare(args.archive, args.digest, args.code, args.name, args.output)
