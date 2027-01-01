"""Fresh AVD only. Test a real Android replacement and the online update screen."""
import pathlib
import secrets
import re
import struct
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
        if label in ('Я записал', 'Продолжить', 'Светлая тема', 'Сеть', 'Обновления', 'Имя пользователя', 'Добавить и открыть чат') and attempt > 0:
            adb('shell', 'input', 'swipe', 500, 1400, 500, 500, 400)
    raise RuntimeError('Missing expected control ' + label)


def fingerprint(before=False):
    read('Настройки', True, before=before)
    tree = read('Конфиденциальность', before=before)
    return re.search(r'\b\d{4} \d{4} \d{4}\b', ET.tostring(tree, encoding='unicode'))[0]


def appearance_switch(light):
    # Check the actual native switch and rendered pixels on this disposable
    # API 35 emulator. Never export the onboarding screen or account data.
    tree = read('Светлая тема')
    switches = [n for n in tree.iter('node') if n.get('package') == APP
                and n.get('checkable') == 'true' and 'Светлая тема' in n.get('content-desc', '')]
    if len(switches) != 1 or switches[0].get('checked') != str(light).lower():
        raise RuntimeError('Unexpected appearance switch state')
    frame = adb('exec-out', 'screencap')
    width, height, fmt = struct.unpack_from('<III', frame)
    size = width * height * 4
    if not size or fmt not in (1, 2) or len(frame) - size not in (12, 16):
        raise RuntimeError('Expected RGBA or RGBX screenshot')
    # The centre of Settings is dominated by the current surface colour.
    pixels = memoryview(frame)[-size:]
    sample = [pixels[(y * width + x) * 4 + 1]
              for y in range(height // 5, height * 4 // 5, 37)
              for x in range(width // 10, width * 9 // 10, 37)]
    median = sorted(sample)[len(sample) // 2]
    if (light and median < 190) or (not light and median > 75):
        raise RuntimeError(f'Wrong Settings background, median green {median}')
    print('Verified rendered Settings', 'light' if light else 'dark', median, flush=True)
    return switches[0]


def check_appearance(original):
    click(appearance_switch(False))
    appearance_switch(True)
    adb('shell', 'am', 'force-stop', APP)
    launch()
    read('Чаты')
    if fingerprint() != original:
        raise RuntimeError('Account changed after switching themes')
    click(appearance_switch(True))
    appearance_switch(False)
    print('Light mode survived a cold restart and switched back to dark', flush=True)


def network_switch(title, checked):
    tree = read(title)
    switches = [n for n in tree.iter('node') if n.get('package') == APP
                and n.get('checkable') == 'true' and title in n.get('content-desc', '')]
    if len(switches) != 1 or switches[0].get('checked') != str(checked).lower():
        raise RuntimeError('Unexpected state for ' + title)
    return switches[0]


def consent(label):
    # Android alert actions may be capitalized. Only select a button.
    for _ in range(10):
        time.sleep(1)
        try:
            adb('shell', 'uiautomator', 'dump', DUMP)
            tree = ET.fromstring(adb('exec-out', 'cat', DUMP))
        except (ET.ParseError, subprocess.CalledProcessError):
            continue
        for n in tree.iter('node'):
            if (n.get('package') == APP and n.get('class') == 'android.widget.Button'
                    and n.get('text', '').casefold() == label.casefold()):
                click(n)
                return
    raise RuntimeError('Missing consent action ' + label)


def check_link():
    # Disposable, unnamed identity only, before any photo or username.
    # No reverse lookup, QR, message or address from a real account.
    discovery = 'Обнаружение через интернет'
    read('Сеть', True)
    click(network_switch(discovery, False))
    consent('Без Spirit Link')
    click(network_switch('Spirit Link', False))
    consent('Включить')
    network_switch('Spirit Link', True)
    read('Чтобы вас нашли по имени', attempts=24)
    adb('shell', 'am', 'force-stop', APP)
    launch()
    read('Настройки', True)
    read('Сеть', True)
    network_switch('Spirit Link', True)
    read('Чтобы вас нашли по имени', attempts=24)
    click(network_switch(discovery, True))
    click(network_switch(discovery, False))
    consent('Без Spirit Link')
    network_switch('Spirit Link', False)
    click(network_switch(discovery, True))
    network_switch(discovery, False)
    print('OK Spirit Link opt-in, live HTTPS, restart and revocation', flush=True)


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
    read('Имя пользователя', True)
    read('username', True)
    name = 'avd' + secrets.token_hex(5)
    type_name(name)
    read('Похоже, имя свободно')
    read('Готово', True)
    read('Заявка сохранена')
    read('Закрыть', True)
    adb('shell', 'am', 'force-stop', APP)
    launch()
    read('Настройки', True)
    read('Имя пользователя', True)
    read('Заявка сохранена')
    print('Pending username survived closing the screen and restarting', flush=True)
    adb('shell', 'dumpsys', 'battery', 'set', 'ac', '1')
    adb('shell', 'dumpsys', 'battery', 'set', 'status', '2')
    read('Имя подтверждено на этом устройстве', attempts=50)
    read('Готово', True)
    read('@' + name)
    adb('shell', 'am', 'force-stop', APP)
    launch()
    read('имя или ссылка', True)
    type_name(name)
    read('@' + name + ' — это вы')
    print('OK local owner, persisted profile and exact username search', flush=True)


def choose_fixture():
    # API 35's system photo picker. A fresh emulator has only our one image.
    seen = set()
    for _ in range(12):
        time.sleep(1)
        try:
            adb('shell', 'rm', '-f', DUMP)
            adb('shell', 'uiautomator', 'dump', DUMP)
            tree = ET.fromstring(adb('exec-out', 'cat', DUMP))
        except (ET.ParseError, subprocess.CalledProcessError):
            continue
        if dismiss_stalled_launcher(tree, adb):
            continue
        for node in tree.iter('node'):
            package = node.get('package', '')
            rid = node.get('resource-id', '')
            seen.add(package + '/' + rid)
            if 'providers.media' not in package and 'photopicker' not in package:
                continue
            if (rid.endswith(('/icon_thumbnail', '/image_thumbnail')) or
                    re.search(r'(Photo|Image) (taken|from|on) ', node.get('content-desc', ''), re.I)):
                click(node)
                return
    raise RuntimeError('Missing image in system picker ' + str(sorted(seen)))


def check_photo():
    # Stay offline and use a disposable recipient so the fixture never leaves
    # the emulator. The sender must retain the photo even before delivery.
    if adb('shell', 'settings', 'get', 'global', 'airplane_mode_on').strip() != b'1':
        raise RuntimeError('Expected an offline emulator')
    fixture = '/sdcard/Pictures/spiritchat-fixture.png'
    folder = '/sdcard/Pictures/SpiritChat'
    adb('shell', 'mkdir', '-p', folder)
    adb('push', ROOT / 'apps/mobile/ios/assets/icon.png', fixture)
    adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file://' + fixture)
    adb('shell', 'am', 'force-stop', APP)
    launch()
    read('имя или ссылка', True)
    pub = subprocess.check_output(['node', '-e',
        "console.log(require('node:crypto').generateKeyPairSync('ed25519').publicKey.export({format:'jwk'}).x)"
    ], text=True).strip()
    time.sleep(1)
    adb('shell', 'input', 'text', 'spiritchat://contact/v1/' + pub)
    adb('shell', 'input', 'keyevent', 'BACK')
    read('Посмотреть контакт', True)
    read('Добавить и открыть чат', True)
    tree = read('Сообщение')
    editor = next(n for n in tree.iter('node') if n.get('class') == 'android.widget.EditText')
    # The + button is immediately to the left of the composer.
    left, top, _, bottom = map(int, re.findall(r'\d+', editor.get('bounds')))
    adb('shell', 'input', 'tap', left * 2 // 5, (top + bottom) // 2)
    choose_fixture()
    read('Открыть фото')
    time.sleep(2)
    adb('shell', 'rm', '-f', fixture)
    adb('shell', 'am', 'force-stop', APP)
    # The original image is gone and the React process was stopped.
    # Reopen the persisted message rather than relying on the picker state.
    adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file://' + fixture)
    launch()
    read('Фото', True)
    read('Открыть фото', True)
    read('В Файлы')
    if adb('shell', 'ls', folder).strip():
        raise RuntimeError('The gallery must stay empty until a user requests export')
    read('В галерею', True)
    read('Сохранено в галерею')
    name = adb('shell', 'ls', folder).decode().strip()
    if not re.fullmatch(r'SpiritChat-[0-9A-Fa-f-]+\.jpg', name):
        raise RuntimeError('Expected one saved photo')
    path = folder + '/' + name
    data = adb('exec-out', 'cat', path)
    if not data.startswith(b'\xff\xd8') or not data.endswith(b'\xff\xd9'):
        raise RuntimeError('Expected complete JPEG')
    print('OK photo survives restart and original removal and exports to gallery', len(data), flush=True)
    adb('shell', 'input', 'keyevent', 'BACK')
    read('Сообщение')
    adb('shell', 'rm', '-f', path)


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
    check_appearance(original)
    check_link()
    check_pending_claim()
    check_photo()
finally:
    adb('shell', 'rm', '-f', DUMP)
    adb('uninstall', APP)
    adb('shell', 'dumpsys', 'battery', 'reset')
    adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'disable')
