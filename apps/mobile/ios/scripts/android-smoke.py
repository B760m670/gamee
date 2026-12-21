"""Ephemeral emulator only. Never print the UI hierarchy or recovery words."""
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

APP = 'com.spiritchat.mobile.preview'
ROOT = pathlib.Path(__file__).resolve().parents[1]


def adb(*args):
    return subprocess.check_output(['adb', *map(str, args)], timeout=100)


def launch():
    adb('shell', 'am', 'start', '-W', '-n', APP + '/.MainActivity')


def find(label, tap=False, scroll=False):
    for attempt in range(16):
        time.sleep(1)
        try:
            adb('shell', 'uiautomator', 'dump', '/data/local/tmp/spirit.xml')
            tree = ET.fromstring(adb('exec-out', 'cat', '/data/local/tmp/spirit.xml'))
        except (ET.ParseError, subprocess.CalledProcessError):
            continue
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
    find('Сеть', tap=True, scroll=True)
    find('Обнаружение через интернет')
    find('запущен', scroll=True)
    tree = find('12D3Koo', scroll=True)
    return re.search(r'12D3Koo[1-9A-HJ-NP-Za-km-z]{45}', ET.tostring(tree, encoding='unicode'))[0]


if adb('shell', 'getprop', 'ro.kernel.qemu').strip() != b'1':
    raise RuntimeError('Only run on an empty test emulator')
adb('install', ROOT / 'SpiritChat.apk')
try:
    adb('logcat', '-c')
    launch()
    find('Создать аккаунт', tap=True)
    find('Я записал', tap=True, scroll=True)
    find('Продолжить', tap=True, scroll=True)
    find('Чаты')
    find('Мой QR-код и сканер')
    (ROOT / 'android-chats.png').write_bytes(adb('exec-out', 'screencap', '-p'))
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
    print(logs[-4500:])
    adb('uninstall', APP)
