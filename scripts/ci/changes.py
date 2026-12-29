"""Choose checks for the development branch. No release credentials or publishing here."""
import os
import subprocess

from ffi_key import CRATES

APP = 'apps/mobile/ios/'
BRIDGE = 'modules/spiritchat-crypto-core/'
CORE = ('crypto-core', 'ledger-core', 'p2p-core')
# Sources actually compiled by scripts/interop/run.sh on Linux.
PEER_FILES = {
    'ChatManager.swift', 'ChatStore.swift', 'ConsentStore.swift', 'GroupStore.swift',
    'Data+Hex.swift', 'DeliveryPolicy.swift', 'ChatEngine.kt', 'Groups.kt',
    'PeerEvents.kt', 'MediaTransfer.kt',
}
FLAGS = ('ios_js', 'android_js', 'js_tests', 'swift', 'kotlin', 'interop',
         'desktop', 'network', 'ios_core', 'node_android', 'preview_ios',
         'preview_android', 'feed', 'frames', 'rust_tests', 'config', 'crypto', 'mls', 'ffi', 'rust_ios')


def plan(paths, subject=''):
    jobs = set()
    for path in paths:
        if path.startswith(('.github/', 'scripts/ci/')):
            jobs.add('config')
        if path.startswith('packages/') and path.count('/') >= 2:
            _, crate, rel = path.split('/', 2)
            if rel.endswith('.md'):
                continue
            tests = rel.startswith(('tests/', 'examples/', 'benches/'))
            if crate in CORE:
                jobs.add('network')
            if crate in ('crypto-core', 'crypto-core-ffi', 'mls-core'):
                jobs.update(('rust_tests', {'crypto-core': 'crypto', 'crypto-core-ffi': 'ffi',
                                            'mls-core': 'mls'}[crate]))
            if crate == 'relay-node' or (crate in CORE and not tests):
                jobs.add('desktop')
            if crate in CRATES and not tests:
                jobs.update(('interop', 'ios_core', 'node_android', 'rust_ios'))
            continue
        if path.startswith(('apps/spirit-node-android/', 'apps/android/gradle/wrapper/')) or path in (
                'tests/android/node_update_fixture.py', 'apps/android/gradlew'):
            jobs.add('node_android')
        if path.startswith('tests/android/') and not path.endswith('/node_update_fixture.py'):
            jobs.add('preview_android')
        if path == 'tests/mobile-updates/FeedTest.kt':
            jobs.add('feed')
        if not path.startswith(APP):
            continue
        rel = path[len(APP):]
        name = rel.split('/')[-1]
        if rel.startswith('scripts/interop/') or name in ('AndroidNodeTest.kt', 'AndroidChatTest.kt'):
            jobs.add('interop')
        elif rel.startswith('scripts/') and (name.endswith('.test.mjs') or name == 'check-android.mjs'):
            jobs.add('js_tests')
        elif rel.startswith('modules/spirit-ui/') or '/ios/' in rel or name.endswith(('.swift', '.podspec', '.m', '.mm')):
            jobs.add('swift')
            if rel == BRIDGE + 'ios/SpiritLan.swift':
                jobs.add('ios_core')
        elif '/android/' in rel or name.endswith(('.kt', '.java', '.gradle', '.gradle.kts')) or name == 'build-android-native.sh':
            jobs.add('kotlin')
            if '/org/spirit/lan/' in rel or name == 'build-android-native.sh':
                jobs.add('node_android')
            if name == 'UpdateFeed.kt':
                jobs.add('feed')
        elif name == 'patch-expo-modules-jsi.mjs' or '.ios.' in name:
            jobs.add('ios_js')
        elif '.android.' in name or name == 'adaptive-icon.png':
            jobs.add('android_js')
        elif not name.endswith(('.md', '.example', '.sh')) and name not in ('.gitignore', '.eas-update-trigger'):
            jobs.update(('ios_js', 'android_js'))
        if rel.startswith(BRIDGE) and name in PEER_FILES:
            jobs.add('interop')

    # A separate preview is opt-in. Never promote its bundle ID or signing key.
    if '[compare-frames]' in subject:
        jobs.add('frames')
    if '[preview-ios]' in subject:
        jobs.add('preview_ios')
    if '[preview-android]' in subject:
        jobs.add('preview_android')
    if 'preview_android' in jobs:
        jobs.difference_update(('kotlin', 'android_js'))
    if 'preview_ios' in jobs:
        jobs.difference_update(('swift', 'ios_js'))
    return {flag: flag in jobs for flag in FLAGS}


def changed_paths(before, after):
    # Include both sides of renames and deletions once the push is received.
    if not before or before == '0' * 40 or subprocess.run(
            ['git', 'cat-file', '-e', before], stderr=subprocess.DEVNULL).returncode:
        before = subprocess.check_output(['git', 'hash-object', '-t', 'tree', '--stdin'],
                                         input=b'').decode().strip()
    data = subprocess.check_output(['git', 'diff', '--name-only', '--no-renames', '-z',
                                    before, after, '--'])
    return [os.fsdecode(name) for name in data.split(b'\0') if name]


if __name__ == '__main__':
    import json
    with open(os.environ['GITHUB_EVENT_PATH']) as f:
        event = json.load(f)
    paths = changed_paths(event['before'], event['after'])
    title = (event.get('head_commit') or {}).get('message', '').partition('\n')[0]
    result = plan(paths, title)
    with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
        print('jobs=' + json.dumps(result, separators=(',', ':')), file=output)
    print('Selected checks:', ', '.join(k for k, v in result.items() if v) or 'none')
