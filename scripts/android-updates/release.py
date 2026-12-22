"""Sign one verified CI build locally. Publish only after its checks pass."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

REPO = 'B760m670/gamee'
TAG = 'android-preview'
BRANCH = 'codex/spiritchat-android-dev'
PACKAGE = 'com.spiritchat.mobile.preview'
CERT = '614044a1aa4b15ed3ebc4791fcae4fd94576887f50145663ba88a84ad1de4879'
BASE = f'https://github.com/{REPO}/releases/download/{TAG}'
SIGNER = ['java', '-jar', os.environ['APKSIGNER_JAR']] if 'APKSIGNER_JAR' in os.environ else ['apksigner']


def command(*args):
    return subprocess.check_output(args, text=True).strip()


def api(path, *args):
    return json.loads(command('gh', 'api', f'repos/{REPO}/{path}', *args))


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def digest(path):
    sha = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            sha.update(chunk)
    return sha.hexdigest()


def manifest(apk):
    certs = command(*SIGNER, 'verify', '--print-certs', apk)
    signers = re.findall(r'certificate SHA-256 digest: ([a-f0-9]{64})', certs)
    require(signers == [CERT], 'Wrong preview signing certificate')
    info = command('aapt2', 'dump', 'badging', apk)
    match = re.search(r"package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'", info)
    require(match and match[1] == PACKAGE, 'Wrong application ID')
    code = int(match[2])
    require(code >= 108008 and match[3] == '1.0.0-dev.108.' + str(code - 108000), 'Unexpected Android version')
    require('android.permission.REQUEST_INSTALL_PACKAGES' in info, 'Missing updater permission')
    return dict(packageName=PACKAGE, versionCode=code, versionName=match[3], size=apk.stat().st_size,
                sha256=digest(apk), apkUrl=f'{BASE}/SpiritChat-{code}.apk')


def prepare(source, expected, keys, output):
    require(digest(source) == expected, 'Original CI APK checksum mismatch')
    command(*SIGNER, 'verify', source)
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output) as temp:
        signed = Path(temp) / 'signed.apk'
        command(*SIGNER, 'sign', '--ks', keys / 'android.p12', '--ks-key-alias', 'spiritchat',
                '--ks-pass', 'file:' + str(keys / 'password'), '--v4-signing-enabled', 'false',
                '--out', signed, source)
        data = manifest(signed)
        target = output / data['apkUrl'].rsplit('/', 1)[1]
        require(not target.exists() or digest(target) == data['sha256'], 'Refusing to overwrite an existing build')
        signed.replace(target)
        (output / 'update.json').write_text(json.dumps(data, indent=2) + '\n')
        print(target, data['sha256'])


def verify_run(run_id, code):
    run = api('actions/runs/' + str(run_id))
    require(run['head_branch'] == BRANCH and run['path'] == '.github/workflows/android-preview.yml'
            and run['conclusion'] == 'success' and run['run_number'] + 108000 == code, 'Unexpected or untested run')


def stage(source, apk, run_id):
    """Send only the public APK delta to GitHub for the publication workflow."""
    data = manifest(apk)
    verify_run(run_id, data['versionCode'])
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        for subdir, file in [('a', source), ('b', apk)]:
            (root / subdir).mkdir()
            shutil.copyfile(file, root / subdir / 'SpiritChat.apk')
        result = subprocess.run(['git', 'diff', '--no-index', '--binary', 'a/SpiritChat.apk', 'b/SpiritChat.apk'],
                                cwd=root, stdout=subprocess.PIPE)
        require(result.returncode == 1 and b'GIT binary patch' in result.stdout, 'Cannot prepare APK transfer')
        patch = result.stdout
        subprocess.run(['git', 'apply', '-p2', '--binary', '--include=SpiritChat.apk', '-'],
                       input=patch, cwd=root / 'a', check=True)
        require(digest(root / 'a' / 'SpiritChat.apk') == data['sha256'], 'APK transfer mismatch')
        blob = subprocess.check_output(['git', 'hash-object', '--stdin'], input=patch).decode().strip()
        payload = json.dumps(dict(content=patch.decode('ascii'), encoding='utf-8')).encode()
        response = subprocess.check_output(['gh', 'api', f'repos/{REPO}/git/blobs', '-X', 'POST', '--input', '-'],
                                           input=payload)
        require(json.loads(response)['sha'] == blob, 'Uploaded blob mismatch')
    spec = dict(run=run_id, original=digest(source), signed=data['sha256'], blob=blob)
    channel = Path(__file__).with_name('channel.json')
    channel.write_text(json.dumps(spec, indent=2) + '\n')
    print('Review and commit', channel)


def publish(apk, run_id, release_id):
    data = manifest(apk)
    code = data['versionCode']
    verify_run(run_id, code)
    path = 'releases/' + str(release_id)
    release = api(path)
    require(release['tag_name'] == TAG and release['prerelease'], 'Wrong release channel')

    def assets():
        entries = {}
        page = 1
        while True:
            items = api(path + f'/assets?per_page=100&page={page}')
            entries.update({x['name']: x for x in items})
            if len(items) < 100:
                return entries
            page += 1

    old = assets().get('update.json')
    if old:
        current = json.loads(command('gh', 'api', f"repos/{REPO}/releases/assets/{old['id']}",
                                     '-H', 'Accept: application/octet-stream'))
        require(current['packageName'] == PACKAGE and current['versionCode'] < code, 'Refusing a rollback')

    def upload(file):
        entry = assets().get(file.name)
        if not entry:
            command('gh', 'release', 'upload', TAG, str(file), '-R', REPO)
            entry = assets().get(file.name)
        require(entry and entry['digest'] == 'sha256:' + digest(file) and entry['size'] == file.stat().st_size,
                'Uploaded asset failed verification')
        return entry

    def rename(entry, name):
        return api('releases/assets/' + str(entry['id']), '-X', 'PATCH', '-f', 'name=' + name)

    with tempfile.TemporaryDirectory() as folder:
        folder = Path(folder)
        asset = folder / f'SpiritChat-{code}.apk'
        shutil.copyfile(apk, asset)
        upload(asset)
        tmp = folder / f'update-{code}.json'
        tmp.write_text(json.dumps(data, indent=2) + '\n')
        staged = upload(tmp)
        if old:
            rename(old, f"update-{current['versionCode']}.json")
        try:
            rename(staged, 'update.json')
        except Exception:
            if old and 'update.json' not in assets():
                rename(old, 'update.json')
            raise
    if release['draft']:
        api(path, '-X', 'PATCH', '-F', 'draft=false', '-F', 'prerelease=true', '-f', 'make_latest=false')
    print(BASE + '/update.json')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest='mode', required=True)
    build = modes.add_parser('prepare')
    build.add_argument('source', type=Path)
    build.add_argument('expected', help='SHA-256 recorded by the trusted preview job')
    build.add_argument('keys', type=Path)
    build.add_argument('output', type=Path)
    draft = modes.add_parser('stage')
    draft.add_argument('source', type=Path)
    draft.add_argument('apk', type=Path)
    draft.add_argument('run_id', type=int)
    send = modes.add_parser('publish')
    send.add_argument('apk', type=Path)
    send.add_argument('run_id', type=int)
    send.add_argument('release_id', type=int)
    args = vars(parser.parse_args())
    fn = {'prepare': prepare, 'stage': stage, 'publish': publish}[args.pop('mode')]
    fn(**args)
