"""Fresh AVD only. Test a real Android replacement and the online update screen."""
import pathlib
import secrets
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


def read(label, tap=False, before=False, attempts=14):
    for attempt in range(attempts):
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
        if label in ('Я записал', 'Продолжить', 'Обновления', 'Имя пользователя') and attempt > 0:
            adb('shell', 'input', 'swipe', 500, 1400, 500, 500, 400)
    raise RuntimeError('Missing expected control ' + label)


def fingerprint(before=False):
    read('Настройки', True, before=before)
    tree = read('Конфиденциальность', before=before)
    return re.search(r'\b\d{4} \d{4} \d{4}\b', ET.tostring(tree, encoding='unicode'))[0]


def type_name(name):
    # Allow React Native to render keyboard and validation changes while typing.
    time.sleep(1)
    for char in name:
        adb('shell', 'input', 'text', char)
        time.sleep(0.13)
    tree = read(name)
    if not any(n.get('class') == 'android.widget.EditText' and n.get('text') == name
               for n in tree.iter('node')):
        raise RuntimeError('Unexpected username input')


def check_pending_claim():
    # Keep the temporary name off the public network. The only miner
    # available to this fresh account is the emulator itself.
    adb('shell', 'am', 'force-stop', APP)
    adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable')
    adb('shell', 'svc', 'wifi', 'disable')
    if adb('shell', 'settings', 'get', 'global', 'airplane_mode_on').strip() != b'1':
        raise RuntimeError('Expected an offline emulator')
    adb('shell', 'dumpsys', 'battery', 'unplug')
    adb('shell', 'dumpsys', 'battery', 'set', 'status', '3')
    launch()
    read('Настройки', True)
    read('Изм.', True)
    read('Имя пользователя', True)
    read('username', True)
    name = 'avd' + secrets.token_hex(5)
    type_name(name)
    read('Имя свободно в локальном реестре')
    read('Готово', True)
    read('Узел принял заявку')
    read('Закрыть', True)
    adb('shell', 'am', 'force-stop', APP)
    launch()
    read('Настройки', True)
    read('Изм.', True)
    read('Имя пользователя', True)
    read('Узел принял заявку')
    print('Pending username survived closing the screen and restarting', flush=True)
    adb('shell', 'dumpsys', 'battery', 'set', 'ac', '1')
    adb('shell', 'dumpsys', 'battery', 'set', 'status', '2')
    read('Имя подтверждено в текущей цепочке', attempts=50)
    read('Готово', True)
    read('@' + name)
    adb('shell', 'am', 'force-stop', APP)
    launch()
    read('имя или ссылка', True)
    type_name(name)
    read('принадлежит вашему активному аккаунту')
    print('OK local owner, persisted profile and exact username search', flush=True)


if adb('shell', 'getprop', 'ro.kernel.qemu').strip() != b'1' or adb('shell', 'pm', 'list', 'packages', APP).strip():
    raise RuntimeError('Only run on an empty emulator')
adb('shell', 'svc', 'power', 'stayon', 'true')
adb('shell', 'settings', 'put', 'system', 'screen_off_timeout', '600000')
adb('install', '--no-incremental', 'before.apk')
try:
    # Keep the new ledger at genesis until we explicitly allow mining.
    adb('shell', 'dumpsys', 'battery', 'unplug')
    adb('shell', 'dumpsys', 'battery', 'set', 'status', '3')
    time.sleep(8)
    launch()
    read('Создать аккаунт', True, before=True)
    read('Я записал', True, before=True)
    read('Продолжить', True, before=True)
    read('Чаты', before=True)
    original = fingerprint(before=True)
    # 108.8 and newer can fetch the full signed update within SpiritChat.
    # Leave the OS package replacement to adb so the test stays unattended.
    code = int(re.search(rb'versionCode=(\d+)', adb('shell', 'dumpsys', 'package', APP))[1])
    if code >= 108008:
        read('Обновления', True)
        read('Скачать обновление', True)
        read('Файл проверен', attempts=75)
        read('Установить')
        print('Previous app downloaded and verified the signed replacement', flush=True)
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
    print('OK public channel and explicit recheck', flush=True)
    read('Закрыть', True)
    check_pending_claim()
finally:
    adb('shell', 'rm', '-f', DUMP)
    adb('uninstall', APP)
    adb('shell', 'dumpsys', 'battery', 'reset')
    adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'disable')
