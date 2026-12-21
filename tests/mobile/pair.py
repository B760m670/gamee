"""Fresh Pixel 6 emulator only. Two temporary profiles in a single APK.
Read the rendered QR locally. No screenshots, words or QR links leave the runner.
"""
import io
import pathlib
import re
import subprocess
import time
import xml.etree.ElementTree as ET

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
        system = [n for n in tree.iter('node') if n.get('package') == 'android']
        if system and text == 'Создать аккаунт':
            print('System prompt', [n.get('text','')[:64] for n in system if n.get('text')][:5], flush=True)
            wait = next((n for n in system if n.get('resource-id') == 'android:id/aerr_wait' or n.get('text') == 'Wait'), None)
            if wait is not None:
                tap(tuple(map(int, re.findall(r'\d+', wait.get('bounds')))))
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
    _, y1, x2, y2 = view(message)
    row = ET.fromstring(adb('exec-out', 'cat', XML))
    controls = []
    for n in row.iter('node'):
        if n.get('package') != APP or n.get('clickable') != 'true':
            continue
        b = tuple(map(int, re.findall(r'\d+', n.get('bounds'))))
        if b[0] >= x2 and b[1] <= (y1+y2)//2 <= b[3]:
            controls.append(b)
    print('Send controls', controls, flush=True)
    tap(controls[0] if controls else (980, y1, 1024, y2))
    time.sleep(3)
    view(message)
    tree = ET.fromstring(adb('exec-out', 'cat', XML))
    for n in tree.iter('node'):
        if n.get('package') == APP:
            info = ' '.join(n.get(k,'') for k in ('text','content-desc','hint'))
            if re.search('[а-яА-Я]|'+message, info):
                print('Test chat:', n.get('class'), re.sub(r'[0-9]', '#', info)[:160], flush=True)
    # Close keyboard if still visible, then close the thread.
    if b'mInputShown=true' in adb('shell', 'dumpsys', 'input_method'):
        key('BACK')
    key('BACK')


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
    send('ReplyFromFirst')
    fresh_launch()
    accounts()
    view('Без имени', True, index=1)
    view('ReplyFromFirst', True)
    view('HelloFromSecond')
    view('ReplyFromFirst')
    print('OK QR, new contact, first message, inbox request, reply and persistence', flush=True)
finally:
    adb('shell', 'rm', '-f', XML)
    print(adb('logcat', '-d', '-s', 'AndroidRuntime:E', 'ReactNativeJS:E', 'SpiritChat:W').decode(errors='replace')[:4000])
    adb('uninstall', APP)
