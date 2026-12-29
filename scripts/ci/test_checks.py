"""Offline checks for the actual workflow files and the selection policy."""
from contextlib import chdir
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
import unittest

import yaml

from changes import APP, BRIDGE, PEER_FILES, changed_paths, plan
from ffi_key import CRATES, fingerprint

WORK = 'codex/spirit-independent-network'
IOS = 'codex/spiritchat-ios-dev'
ANDROID = 'codex/spiritchat-android-dev'
SWIFT = APP + 'modules/spirit-ui/ios/HomeSettings.swift'
KOTLIN = APP + BRIDGE + 'android/src/main/java/expo/modules/spiritchatcryptocore/'
WORKFLOWS = {p.stem: yaml.load(p.read_text(), Loader=yaml.BaseLoader)
             for p in Path('.github/workflows').glob('*.yml')}


def matches(path, patterns):
    # Ordered positive/negative GitHub globs for the subset used by these triggers.
    result = False
    for pattern in patterns:
        expr = re.escape(pattern.lstrip('!')).replace(r'\*\*/', '(?:.*/)?')
        expr = expr.replace(r'\*\*', '.*').replace(r'\*', '[^/]*')
        if re.fullmatch(expr, path):
            result = not pattern.startswith('!')
    return result


def triggered(branch, *paths):
    jobs = set()
    for name, doc in WORKFLOWS.items():
        push = doc['on'].get('push')
        if not push or branch not in push.get('branches', []):
            continue
        if any(matches(path, push.get('paths', ['**'])) and
               not matches(path, push.get('paths-ignore', [])) for path in paths):
            jobs.add(name)
    return jobs


def selected(paths, title=''):
    return {key for key, enabled in plan(paths, title).items() if enabled}


class Checks(unittest.TestCase):
    def test_ef0a214_only_ios(self):
        paths = [SWIFT, 'tests/ios/HomeSmoke.swift', 'tests/ios/home.sh']
        self.assertEqual(triggered(WORK, *paths), {'mobile-checks', 'ios-home'})
        self.assertEqual(selected(paths), {'swift'})
        self.assertEqual(triggered(ANDROID, *paths), set())
        self.assertEqual(triggered(IOS, *paths), {'ios-unsigned-build'})

    def test_android_only(self):
        for path in (KOTLIN + 'VoiceNotes.kt', APP + 'components/GlassView.android.tsx',
                     APP + 'assets/adaptive-icon.png'):
            self.assertEqual(triggered(WORK, path), {'mobile-checks'})
            self.assertEqual(triggered(IOS, path), set())
            self.assertEqual(triggered(ANDROID, path), {'android-preview'})
        self.assertEqual(selected([KOTLIN + 'VoiceNotes.kt']), {'kotlin'})
        self.assertEqual(selected([KOTLIN + 'UpdateFeed.kt']), {'kotlin', 'feed'})

    def test_shared_and_mixed(self):
        for paths in [[APP + 'app/(tabs)/messages.tsx'], [APP + 'app.json'],
                      [APP + 'foo.android.ts', APP + 'foo.ios.ts']]:
            self.assertEqual(selected(paths), {'android_js', 'ios_js'})
            self.assertEqual(triggered(ANDROID, *paths), {'android-preview'})
            self.assertEqual(triggered(IOS, *paths), {'ios-unsigned-build'})
        self.assertEqual(selected([SWIFT, KOTLIN + 'SecretStore.kt']), {'swift', 'kotlin'})

    def test_node_separation(self):
        self.assertEqual(selected(['apps/spirit-node-android/src/MainActivity.kt']), {'node_android'})
        self.assertEqual(selected(['tests/android/node_update_fixture.py']), {'node_android'})
        self.assertEqual(selected(['packages/relay-node/src/main.rs']), {'desktop'})
        self.assertEqual(selected([APP + BRIDGE + 'android/src/main/java/org/spirit/lan/SpiritLan.kt']),
                         {'kotlin', 'node_android'})
        self.assertEqual(selected([APP + BRIDGE + 'ios/SpiritLan.swift']), {'swift', 'ios_core'})

    def test_ffi_and_interop(self):
        for crate in CRATES:
            path = 'packages/' + crate + '/src/lib.rs'
            self.assertTrue({'interop', 'ios_core', 'node_android'} <= selected([path]))
            self.assertEqual(triggered(ANDROID, path), {'android-preview'})
            self.assertEqual(triggered(IOS, path), {'ios-unsigned-build'})
        run = Path(APP + 'scripts/interop/run.sh').read_text()
        for file in PEER_FILES:
            self.assertIn(file.split('.')[0], run)
            path = (KOTLIN if file.endswith('.kt') else APP + BRIDGE + 'ios/') + file
            self.assertIn('interop', selected([path]))
        self.assertNotIn('desktop', selected(['packages/mls-core/src/lib.rs']))

    def test_only_one_build_before_publication(self):
        self.assertEqual(triggered(ANDROID, 'scripts/android-updates/channel.json'), {'android-publish'})
        self.assertEqual(selected([SWIFT], '[preview-ios]'), {'preview_ios'})
        self.assertEqual(selected([KOTLIN + 'ChatEngine.kt'], '[preview-android]'),
                         {'interop', 'preview_android'})
        self.assertEqual(selected(['tests/android/pair.py']), {'preview_android'})
        self.assertEqual(selected(['tests/ios/HomeSmoke.swift']), set())
        self.assertEqual(selected(['docs/help.md']), set())
        self.assertEqual(triggered(WORK, 'docs/help.md'), set())
        for branch in [ANDROID, IOS]:
            self.assertFalse(triggered(branch, '.github/workflows/android-preview.yml',
                                       'scripts/ci/changes.py', '.github/workflows/ios-unsigned-build.yml',
                                       'tests/android/pair.py', 'packages/p2p-core/tests/ledger_sync.rs',
                                       '.github/actions/ios-ffi/action.yml'))
        ios = WORKFLOWS['ios-unsigned-build']
        self.assertEqual(ios['permissions']['contents'], 'read')
        self.assertEqual(ios['jobs']['publish']['needs'], 'build')
        self.assertIn('refs/heads/' + IOS, ios['jobs']['publish']['if'])
        self.assertIn('actions/download-artifact@v4', str(ios['jobs']['publish']))
        self.assertNotIn('xcodebuild', str(ios['jobs']['publish']))
        self.assertNotIn('aarch64-apple-ios-sim', Path('.github/actions/ios-ffi/action.yml').read_text())

    def test_ios_manifest_and_reject_changed_bytes(self):
        steps = WORKFLOWS['ios-unsigned-build']['jobs']['publish']['steps']
        shell = next(s['run'] for s in steps if 'sha256sum --check' in s.get('run', ''))
        shell = shell.replace('${{ github.repository }}', 'B760m670/gamee').replace('${{ github.sha }}', 'abc')
        with TemporaryDirectory() as d, chdir(d):
            Path('dist').mkdir()
            ipa = Path('dist/App-unsigned.ipa')
            ipa.write_bytes(b'test artifact')
            env = dict(os.environ, CHECKSUM=hashlib.sha256(ipa.read_bytes()).hexdigest(),
                       GITHUB_RUN_NUMBER='112', IOS_DEPLOYMENT_TARGET='16.4')
            subprocess.run(['bash', '-c', shell], env=env, check=True, capture_output=True)
            manifest = Path('dist/source.json')
            app = json.loads(manifest.read_text())['apps'][0]
            for record in [app, app['versions'][0]]:
                self.assertEqual(record['version'], '1.0.0-dev.112')
                self.assertEqual(record['size'], ipa.stat().st_size)
                self.assertTrue(record['downloadURL'].endswith('/ios-dev/App-unsigned.ipa'))
            manifest.unlink()
            ipa.write_bytes(b'changed')
            self.assertNotEqual(subprocess.run(['bash', '-c', shell], env=env,
                                               capture_output=True).returncode, 0)
            self.assertFalse(manifest.exists())

    def test_git_changes_and_cache(self):
        def git(*args):
            return subprocess.check_output(['git', *args]).decode().strip()

        def add(path):
            file = Path(path)
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text('new')
            git('add', path)

        with TemporaryDirectory() as d, chdir(d):
            git('init', '-q')
            add('packages/crypto-core-ffi/Cargo.lock')
            add(SWIFT)
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
            baseline = {p: fingerprint(p) for p in ('ios', 'android')}
            old = git('rev-parse', 'HEAD')
            git('rm', '-q', SWIFT)
            add(KOTLIN + 'VoiceNotes.kt')
            git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'move')
            self.assertEqual(selected(changed_paths(old, 'HEAD')), {'swift', 'kotlin'})
            add('packages/ledger-core/tests/example.rs')
            add('packages/relay-node/src/main.rs')
            for platform, key in baseline.items():
                self.assertEqual(fingerprint(platform), key)
            add(APP + 'scripts/build-android-native.sh')
            self.assertEqual(fingerprint('ios'), baseline['ios'])
            self.assertNotEqual(fingerprint('android'), baseline['android'])
            for path in ['packages/p2p-core/operator-seeds.txt', 'packages/crypto-core-ffi/Cargo.lock',
                         *['packages/' + crate + '/src/lib.rs' for crate in CRATES]]:
                before = [fingerprint(p) for p in baseline]
                Path(path).parent.mkdir(parents=True, exist_ok=True)
                Path(path).write_text('changed')
                git('add', path)
                for i, platform in enumerate(baseline):
                    self.assertNotEqual(fingerprint(platform), before[i], path)


if __name__ == '__main__':
    unittest.main()
