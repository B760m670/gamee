"""Fresh AVD only. Test a real Android replacement and the online update screen."""
import pathlib
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

ROOT = pathlib.Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'tests/android'))
from avd import dismiss_stalled_launcher

APP = 'com.spiritchat.mobile.preview'
DUMP = '/data/local/tmp/upgrade-check.xml'


def adb(*args):
    return subprocess.check_output(['adb', *map(str, args)], timeout=100)


def launch():
    adb('shell', 'input', 'keyevent', 'KEYCODE_WAKEUP')
    adb('shell', 'wm', 'dismiss-keyguard')
    adb('shell', 'am', 'start', '-W', '-n', APP + '/.MainActivity')


def click(node):
    x, y, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds')))
    adb('shell', 'input', 'tap', (x+x2)//2, (y+y2)//2)


def read(label, tap=False, before=False):
    for attempt in range(14):
        time.sleep(1)
        try:
            adb('shell', 'rm', '-f', DUMP)
            adb('shell', 'uiautomator', 'dump', DUMP)
            tree = ET.fromstring(adb('exec-out', 'cat', DUMP))
        except (ET.ParseError, subprocess.CalledProcessError):
            continue
        if dismiss_stalled_launcher(tree, adb):
            continue
        # A previous release with a built-in updater may prompt at launch.
        if before and 'Скачать обновление' in ET.tostring(tree, encoding='unicode'):
            close = next((node for node in tree.iter('node') if node.get('package') == APP
                          and 'Закрыть' in (node.get('text'), node.get('content-desc'))), None)
            if close is not None:
                click(close)
                print('Observed update offer on previous version', flush=True)
                continue
        for n in tree.iter('node'):
            if n.get('package') != APP:
                continue
            if any(label in n.get(k, '') for k in ('text', 'content-desc', 'hint')):
                if tap:
                    click(n)
                print('Observed', label, flush=True)
                return tree
        if label == 'Создать аккаунт' and attempt in (3, 8):
            launch()
        if label in ('Я записал', 'Продолжить', 'Обновления') and attempt > 0:
            adb('shell', 'input', 'swipe', 500, 1400, 500, 500, 400)
    raise RuntimeError('Missing expected control ' + label)


def fingerprint(before=False):
    read('Настройки', True, before=before)
    tree = read('Конфиденциальность', before=before)
    return re.search(r'\b\d{4} \d{4} \d{4}\b', ET.tostring(tree, encoding='unicode'))[0]


if adb('shell', 'getprop', 'ro.kernel.qemu').strip() != b'1' or adb('shell', 'pm', 'list', 'packages', APP).strip():
    raise RuntimeError('Only run on an empty emulator')
adb('shell', 'svc', 'power', 'stayon', 'true')
adb('shell', 'settings', 'put', 'system', 'screen_off_timeout', '600000')
adb('install', '--no-incremental', 'before.apk')
try:
    time.sleep(8)
    launch()
    read('Создать аккаунт', True, before=True)
    read('Я записал', True, before=True)
    read('Продолжить', True, before=True)
    read('Чаты', before=True)
    original = fingerprint(before=True)
    adb('install', '--no-incremental', '-r', 'after.apk')
    launch()
    read('Чаты')
    if fingerprint() != original:
        raise RuntimeError('Android replacement did not preserve the account')
    print('Same account after APK replacement', flush=True)
    read('Обновления', True)
    read('Версия на устройстве')
    read('Установлена последняя версия')
    read('Проверить ещё раз', True)
    read('Установлена последняя версия')
    print('OK public channel and explicit recheck')
finally:
    adb('shell', 'rm', '-f', DUMP)
    adb('uninstall', APP)
