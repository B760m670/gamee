"""Hash the tracked inputs of the UniFFI crate, including its path dependencies."""
import hashlib
import subprocess
import sys

CRATES = ('crypto-core-ffi', 'crypto-core', 'ledger-core', 'mls-core', 'p2p-core')


def inputs(platform):
    yield 'scripts/ci/ffi_key.py'
    yield '.github/actions/' + platform + '-ffi'
    yield '.cargo'
    if platform == 'android':
        yield 'apps/mobile/ios/scripts/build-android-native.sh'
    for crate in CRATES:
        yield f'packages/{crate}'
        yield f':(exclude)packages/{crate}/tests/**'
        yield f':(exclude)packages/{crate}/benches/**'
        yield f':(exclude)packages/{crate}/examples/**'


def fingerprint(platform):
    # Use the index before any build steps generate untracked files.
    files = subprocess.check_output(['git', 'ls-files', '-s', '-z', '--', *inputs(platform)])
    if b'packages/crypto-core-ffi/Cargo.lock\0' not in files:
        raise RuntimeError('Run at the repository root with the locked FFI crate checked out')
    return hashlib.sha256(files).hexdigest()


if __name__ == '__main__':
    if sys.argv[1:] not in (['ios'], ['android']):
        raise SystemExit('Expected ios or android')
    print(fingerprint(sys.argv[1]))
