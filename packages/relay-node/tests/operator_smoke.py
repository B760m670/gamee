"""Start two operator processes, then restore the second without CLI pins."""
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager


@contextmanager
def node(path, *args):
    process = subprocess.Popen([sys.argv[1], "--data-dir", str(path), "--no-mdns", "--no-release-seeds", *args],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                               encoding="utf-8", errors="replace")
    output = queue.Queue()

    def read():
        for line in process.stdout:
            output.put(line)
        output.put(None)

    reader = threading.Thread(target=read, daemon=True)
    reader.start()

    def wait(pattern):
        end = time.monotonic() + 30
        while time.monotonic() < end:
            line = output.get(timeout=max(end - time.monotonic(), 0.1))
            if line is None:
                raise RuntimeError(f"node exited waiting for {pattern}")
            print(line.strip(), flush=True)
            result = re.search(pattern, line)
            if result:
                return result.group(1)
        raise TimeoutError(pattern)

    try:
        yield wait
    finally:
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            raise
        reader.join(timeout=2)
        if os.name != "nt":
            assert process.returncode == 0, process.returncode


listener = r"listening on (/ip4/127\.0\.0\.1/tcp/\d+/p2p/\w+)"
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    with node(root / "a", "--mine", "--mine-intensity", "1") as first:
        address = first(listener)
        for run in range(2):
            args = ["--bootstrap", address, "--save-bootstrap"] if run == 0 else []
            with node(root / "b", *args) as second:
                current = second(listener).split("/")[-1]
                if run == 0:
                    identity = current
                assert current == identity
                assert second(r"peer connected: (\w+)") == address.split("/")[-1]
                saved = root / "b" / "ledger.peers"
                for _ in range(100):
                    if saved.exists() and address in saved.read_text():
                        break
                    time.sleep(.1)
                assert address in saved.read_text()
                assert address in (root / "b" / "ledger.bootstrap").read_text()
print("Operator identity, saved seeds and verified endpoints persisted across restart.")
