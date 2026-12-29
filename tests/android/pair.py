"""Fresh Pixel 6 emulator only. Two temporary profiles in a single APK.
Read the rendered QR locally. No screenshots, words or QR links leave the runner.
"""
import io
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

from avd import dismiss_stalled_launcher

import zxingcpp
from PIL import Image

APP = 'com.spiritchat.mobile.preview'
ROOT = pathlib.Path(__file__).resolve().parents[2] / 'apps/mobile/ios'
XML = '/data/local/tmp/spiritchat-test.xml'


def adb(*args):
    return subprocess.check_output(['adb', *map(str, args)], timeout=90)


def key(value):
    adb('shell', 'input', 'keyevent', value)
    time.sleep(0.8)


def tap(bounds):
    x, y, x2, y2 = bounds
    adb('shell', 'input', 'tap', (x+x2)//2, (y+y2)//2)


def view(text, click=False, scroll=False, index=0):
    for attempt in range(10):
        time.sleep(0.8)
        try:
            adb('shell', 'rm', '-f', XML)
            adb('shell', 'uiautomator', 'dump', XML)
            tree = ET.fromstring(adb('exec-out', 'cat', XML))
        except (ET.ParseError, subprocess.CalledProcessError):
            continue
        if dismiss_stalled_launcher(tree, adb):
            continue
        if attempt in (2, 6):
            packages = {n.get('package') for n in tree.iter('node')}
            print('UI packages', packages, flush=True)
            if APP not in packages and text == 'Создать аккаунт':
                key('KEYCODE_WAKEUP')
                adb('shell', 'wm', 'dismiss-keyguard')
                fresh_launch()
        options = []
        for n in tree.iter('node'):
            if n.get('package') != APP:
                continue
            if not any(text in n.get(k, '') for k in ('text', 'content-desc', 'hint')):
                continue
            bounds = tuple(map(int, re.findall(r'\d+', n.get('bounds'))))
            if len(bounds) == 4 and bounds[0] < bounds[2] and bounds[1] < bounds[3]:
                options.append(bounds)
        if text == 'Без имени' and options:
            # Android may expose both the row's description and its child text.
            # Select by the two rows' vertical positions, ignoring duplicates.
            print('Account row bounds', options, flush=True)
            options.sort(key=lambda rect: rect[1] + rect[3])
            if options[-1][1] > options[0][3]:
                options = [options[0], options[-1]]
            else:
                options = []
        if text == 'ReplyFromFirst' and attempt == 2:
            for n in tree.iter('node'):
                if n.get('package') == APP:
                    text_on_screen = n.get('text','') + ' ' + n.get('content-desc','')
                    if re.search('[а-яА-Я]|HelloFromSecond|ReplyFromFirst', text_on_screen):
                        print('Test inbox', re.sub(r'[0-9]', '#', text_on_screen)[:100], flush=True)
        if len(options) > index:
            if click:
                tap(options[index])
            print('Observed', text, flush=True)
            return options[index]
        if scroll:
            adb('shell', 'input', 'swipe', 500, 1400, 500, 700, 400)
    raise RuntimeError('Missing control: ' + text)


def create():
    view('Создать аккаунт', True)
    view('Я записал', True, scroll=True)
    view('Продолжить', True, scroll=True)
    view('Мой QR-код и сканер')


def accounts():
    view('Настройки', True)
    view('Изм.', True)
    view('Аккаунты', True, scroll=True)
    view('Добавить аккаунт')


def send(message):
    view('Сообщение', True)
    time.sleep(1)
    adb('shell', 'input', 'text', message)
    button = view('Отправить сообщение')
    print('Send button bounds', button, flush=True)
    tap(button)
    view(message)
    time.sleep(2)
    view(message)
    tree = ET.fromstring(adb('exec-out', 'cat', XML))
    for n in tree.iter('node'):
        if n.get('package') == APP and n.get('class') == 'android.widget.EditText':
            assert message not in n.get('text',''), 'The message is still in the input'
    if 'Принято нодой собеседника' in ET.tostring(tree, encoding='unicode'):
        raise RuntimeError('Verbose transport status still visible inside the message')
    for status in ('Получено устройством', 'Принято ретранслятором', 'В очереди', 'Отправляется'):
        if status in ET.tostring(tree, encoding='unicode'):
            print('Observed', status, flush=True)


def fresh_launch():
    adb('shell', 'am', 'force-stop', APP)
    print(adb('shell', 'am', 'start', '-W', '-n', APP + '/.MainActivity').decode(), flush=True)


if adb('shell', 'getprop', 'ro.kernel.qemu').strip() != b'1' or adb('shell', 'pm', 'list', 'packages', APP).strip():
    raise RuntimeError('Expected empty test device')
adb('shell', 'svc', 'power', 'stayon', 'true')
adb('shell', 'settings', 'put', 'system', 'screen_off_timeout', '600000')
adb('install', '--no-incremental', ROOT / 'SpiritChat.apk')
try:
    adb('logcat', '-c')
    # Wait for the first boot of System UI and the launcher to settle.
    time.sleep(10)
    key('KEYCODE_WAKEUP')
    adb('shell', 'wm', 'dismiss-keyguard')
    fresh_launch()
    create()
    view('Мой QR-код и сканер', True)
    view('Сканировать')
    image = Image.open(io.BytesIO(adb('exec-out', 'screencap', '-p')))
    contact = zxingcpp.read_barcode(image).text
    assert re.fullmatch(r'spiritchat://contact/v1/[a-zA-Z0-9_-]{43}', contact)
    print('Decoded SpiritChat QR', flush=True)
    view('Закрыть', True)
    view('Настройки', True)
    view('Конфиденциальность', True)
    view('Разрешить прямую доставку', True, scroll=True)
    key('BACK')
    view('Изм.', True)
    view('Аккаунты', True, scroll=True)
    view('Добавить аккаунт', True)
    create()
    view('имя или ссылка', True)
    time.sleep(1)
    adb('shell', 'input', 'text', contact)
    key('BACK')
    view('Посмотреть контакт', True)
    view('Добавить и открыть чат', True, scroll=True)
    send('HelloFromSecond')
    fresh_launch()
    accounts()
    view('Без имени', True)
    view('Запросы на переписку', True)
    view('HelloFromSecond', True)
    view('HelloFromSecond')
    view('Принять запрос', True)
    view('Сообщение')
    fresh_launch()
    view('HelloFromSecond', True)
    send('ReplyFromFirst')
    fresh_launch()
    accounts()
    view('Без имени', True, index=1)
    view('ReplyFromFirst', True)
    view('HelloFromSecond')
    view('ReplyFromFirst')
    # Collect aggregate frame stats only. The CI emulator uses software rendering,
    # so these are diagnostic samples, not hardware performance thresholds.
    adb('shell', 'dumpsys', 'gfxinfo', APP, 'reset')
    send('AfterAcceptance')
    for line in adb('shell', 'dumpsys', 'gfxinfo', APP).decode().splitlines():
        if re.fullmatch(r'(Total frames rendered|Janky frames|\d+th percentile): [0-9 .()%ms]+', line.strip()):
            print('Compose and send |', line.strip(), flush=True)
    # This emulator contains only two disposable test accounts and test messages.
    (ROOT / 'android-dialog.png').write_bytes(adb('exec-out', 'screencap', '-p'))
    view('AfterAcceptance', True)
    # Android may capitalize the native dialog button.
    time.sleep(1)
    adb('shell', 'uiautomator', 'dump', XML)
    alert = ET.fromstring(adb('exec-out', 'cat', XML))
    if not any(n.get('text', '').lower() == 'закрыть' for n in alert.iter('node')):
        raise RuntimeError('Tapping a sent text did not show its delivery details')
    print('Observed on-demand delivery details', flush=True)
    fresh_launch()
    accounts()
    view('Без имени', True)
    view('AfterAcceptance', True)
    view('Сообщение')
    print('OK QR, new contact, first message, inbox request, reply and persistence', flush=True)
finally:
    adb('shell', 'rm', '-f', XML)
    print(adb('logcat', '-d', '-s', 'AndroidRuntime:E', 'ReactNativeJS:E', 'SpiritChat:W').decode(errors='replace')[:4000])
    adb('uninstall', APP)
