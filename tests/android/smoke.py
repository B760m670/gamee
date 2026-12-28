"""Ephemeral emulator only. Never print the UI hierarchy or recovery words."""
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

from avd import dismiss_stalled_launcher

APP = 'com.spiritchat.mobile.preview'
ROOT = pathlib.Path(__file__).resolve().parents[2] / 'apps/mobile/ios'
PROBE = 'com.spiritchat.test.network'


def adb(*args):
    return subprocess.check_output(['adb', *map(str, args)], timeout=100)


def launch():
    adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
    adb('shell', 'wm', 'dismiss-keyguard')
    result = adb('shell', 'am', 'start', '-W', '-n', APP + '/.MainActivity')
    if b'Status: ok' not in result:
        raise RuntimeError('MainActivity did not start')


def find(label, tap=False, scroll=False):
    for attempt in range(16):
        time.sleep(1)
        try:
            adb('shell', 'rm', '-f', '/data/local/tmp/spirit.xml')
            adb('shell', 'uiautomator', 'dump', '/data/local/tmp/spirit.xml')
            tree = ET.fromstring(adb('exec-out', 'cat', '/data/local/tmp/spirit.xml'))
        except (ET.ParseError, subprocess.CalledProcessError):
            continue
        if dismiss_stalled_launcher(tree, adb):
            continue
        if attempt in (3, 10):
            packages = {n.get('package') for n in tree.iter('node')}
            print('UI packages', packages)
            if APP not in packages and label == 'Создать аккаунт':
                launch()
        for item in tree.iter('node'):
            attrs = item.attrib
            if any(label in attrs.get(k, '') and 'не запущен' not in attrs.get(k, '')
                   for k in ('text', 'content-desc', 'hint')):
                x, y, x2, y2 = map(int, re.findall(r'\d+', attrs['bounds']))
                if x2 <= x or y2 <= y:
                    continue
                if tap:
                    adb('shell', 'input', 'tap', (x+x2)//2, (y+y2)//2)
                print('Observed', label, flush=True)
                return tree
        if scroll and attempt >= 1:
            adb('shell', 'input', 'swipe', 500, 1400, 500, 350, 350)
    raise RuntimeError('Missing control: ' + label)


def network():
    find('Настройки', tap=True)
    find('Аккаунты', scroll=True)
    find('Конфиденциальность', scroll=True)
    (ROOT / 'android-settings.png').write_bytes(adb('exec-out', 'screencap', '-p'))
    find('Обновления', tap=True, scroll=True)
    find('Версия на устройстве')
    find('Автопроверка')
    find('Закрыть', tap=True)
    find('Сеть', tap=True, scroll=True)
    overview = find('Диагностика', scroll=True)
    visible = ET.tostring(overview, encoding='unicode')
    if any(label in visible for label in ('Peer ID', 'Высота цепочки', 'Слушает (', 'Ретрансляция через этот телефон')):
        raise RuntimeError('Network details unexpectedly visible before opening the section')
    (ROOT / 'android-network.png').write_bytes(adb('exec-out', 'screencap', '-p'))
    print('Network overview hides diagnostics and relay controls by default', flush=True)
    find('Помощь сети', tap=True, scroll=True)
    find('Ретрансляция через этот телефон', scroll=True)
    find('Диагностика', tap=True, scroll=True)
    time.sleep(1)
    seen = set()
    for _ in range(7):
        snapshot = adb('shell', 'am', 'instrument', '-w', PROBE + '/.NetworkProbe').decode()
        for field in ('discovery', 'running'):
            if field + '=yes' in snapshot and field not in seen:
                print('Observed', field, flush=True)
                seen.add(field)
        if 'volunteer=on' in snapshot:
            raise RuntimeError('New account enabled relay without consent')
        if 'volunteer=off' in snapshot and 'volunteer' not in seen:
            print('Observed opt-in relay switch, off by default', flush=True)
            seen.add('volunteer')
        peer = re.search(r'peer=(12D3Koo[1-9A-HJ-NP-Za-km-z]{45})', snapshot)
        if peer and len(seen) == 3:
            count = re.search(r'ids=(\d+)', snapshot)
            print('Observed the local Peer ID among', count[1] if count else '?', 'visible IDs', flush=True)
            return peer[1]
        if 'INSTRUMENTATION_CODE: -1' not in snapshot:
            raise RuntimeError('Test instrumentation did not run')
        adb('shell', 'input', 'swipe', 500, 1400, 500, 650, 400)
        time.sleep(1)
    raise RuntimeError('Could not confirm discovery, disabled volunteer switch, running node and Peer ID')


if adb('shell', 'getprop', 'ro.kernel.qemu').strip() != b'1' or adb('shell', 'pm', 'list', 'packages', APP).strip():
    raise RuntimeError('Only run on an empty test emulator')
adb('shell', 'svc', 'power', 'stayon', 'true')
adb('shell', 'settings', 'put', 'system', 'screen_off_timeout', '600000')
adb('install', '--no-incremental', ROOT / 'SpiritChat.apk')
subprocess.run(['bash', pathlib.Path(__file__).with_name('install-probe.sh')], check=True)
try:
    adb('logcat', '-c')
    launch()
    find('Создать аккаунт', tap=True)
    find('Я записал', tap=True, scroll=True)
    find('Продолжить', tap=True, scroll=True)
    find('Чаты')
    find('Мой QR-код и сканер')
    (ROOT / 'android-chats.png').write_bytes(adb('exec-out', 'screencap', '-p'))
    find('Мой QR-код и сканер', tap=True)
    find('Этот код добавляет контакт')
    find('Сканировать')
    find('Закрыть', tap=True)
    peer = network()
    adb('shell', 'am', 'force-stop', APP)
    launch()
    find('Чаты')
    if network() != peer:
        raise RuntimeError('Account changed after restart')
    print('Same Peer ID after process restart')
finally:
    adb('shell', 'rm', '-f', '/data/local/tmp/spirit.xml')
    logs = adb('logcat', '-d', '-s', 'AndroidRuntime:E', 'ReactNativeJS:E', 'SpiritChat:W').decode(errors='replace')
    print(logs[:20000])
    adb('uninstall', APP)
    adb('uninstall', PROBE)
