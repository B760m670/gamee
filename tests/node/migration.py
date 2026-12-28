"""Linux compatibility check. Pass the folder containing both release executables."""
from pathlib import Path
import queue
import stat
import subprocess
import sys
import tempfile
import threading

BIN = Path(sys.argv[1]).resolve()


def start(directory, binary, ready, *options):
    process = subprocess.Popen(
        [str(BIN / binary), "--data-dir", str(directory), "--no-mdns", *options],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    output = queue.Queue()

    def read():
        for line in process.stdout:
            output.put(line)
        output.put(None)

    reader = threading.Thread(target=read, daemon=True)
    reader.start()
    try:
        peer_id = None
        while True:
            line = output.get(timeout=20)
            if line is None:
                raise RuntimeError(f"{binary} exited before {ready}")
            if "peer id " in line:
                peer_id = line.strip().split("peer id ")[1]
            if ready in line:
                break
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise
        reader.join(timeout=1)
    assert peer_id and process.returncode == 0
    return peer_id


def expect_rejection(directory):
    result = subprocess.run(
        [str(BIN / "spirit-node"), "--data-dir", str(directory), "--no-mdns"],
        capture_output=True, timeout=10,
    )
    assert result.returncode != 0


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    old = start(root, "spiritchat-relay", "mined block", "--no-cover-traffic",
                "--mine", "--mine-intensity", "1")
    seed_file = root / "identity.seed"
    assert stat.S_IMODE(seed_file.stat().st_mode) == 0o600
    seed = seed_file.read_bytes()
    for name in ("ledger.redb", "mailbox.redb"):
        assert (root / name).stat().st_size > 0
    (root / "ledger.peers").write_text("broken row\n1111111111111 /invalid\n")
    new = start(root, "spirit-node", "listening on /ip4/127.0.0.1/tcp/")
    assert old == new and seed_file.read_bytes() == seed

    # Only damage throwaway fixtures, never a live operator directory.
    pins = root / "ledger.bootstrap"
    pins.write_text("not a seed")
    expect_rejection(root)
    assert pins.read_text() == "not a seed"
    pins.write_text("")
    seed_file.write_bytes(b"invalid")
    expect_rejection(root)
    assert seed_file.read_bytes() == b"invalid"
    print("Operator upgrade, file mode, cache recovery and refusal to replace invalid pins/key passed")
