"""Exercise the actual foreground service with an Android 15 emulator."""
from pathlib import Path
import re
import sys
import subprocess
import io
import zxingcpp
from PIL import Image
import time
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests/android"))
from avd import dismiss_stalled_launcher

app = "org.spirit.node.preview"


def adb(*args):
    return subprocess.check_output(["adb", *map(str, args)], text=True, timeout=50)


def screen(text, tap=False, pattern=None):
    path = "/data/local/tmp/spirit-node-ui.xml"
    for attempt in range(18):
        try:
            adb("shell", "rm", "-f", path)
            adb("shell", "uiautomator", "dump", path)
            ui = ET.fromstring(adb("exec-out", "cat", path))
        except (ET.ParseError, subprocess.CalledProcessError):
            continue
        if dismiss_stalled_launcher(ui, adb):
            continue
        packages = {item.get("package") for item in ui.iter("node")}
        if attempt in (2, 8, 16):
            print("Waiting for", text, "on", packages, flush=True)
            if app not in packages and text == "Запустить узел":
                print(adb(*launch), flush=True)
        for item in ui.iter("node"):
            if item.get("package") != app or item.get("enabled") != "true":
                continue
            value = item.get("text", "")
            if pattern and (match := re.search(pattern, value)):
                if tap:
                    x, y, x2, y2 = map(int, re.findall(r"\d+", item.get("bounds")))
                    adb("shell", "input", "tap", (x+x2)//2, (y+y2)//2)
                return match.group()
            if value.casefold() == text.casefold():
                x, y, x2, y2 = map(int, re.findall(r"\d+", item.get("bounds")))
                if x2 <= x or y2 <= y:
                    continue
                if tap:
                    adb("shell", "input", "tap", (x+x2)//2, (y+y2)//2)
                print("Observed", text, flush=True)
                return
        if bool(tap or pattern) != (attempt in range(6, 12)):
            adb("shell", "input", "swipe", "500", "1200", "500", "550", "400")
        else:
            adb("shell", "input", "swipe", "500", "500", "500", "1300", "400")
        time.sleep(.5)
    raise AssertionError(text)


if adb("shell", "getprop", "ro.kernel.qemu").strip() != "1" or adb("shell", "pm", "list", "packages", app).strip():
    raise RuntimeError("Run only on a fresh emulator")

root = Path(__file__).resolve().parents[2]
launch = ("shell", "am", "start", "-W", "-n", app + "/org.spirit.node.MainActivity")
peer = r"12D3Koo[1-9A-HJ-NP-Za-km-z]{45}"


def start():
    adb("shell", "wm", "dismiss-keyguard")
    print(adb(*launch), flush=True)
    screen("Запустить узел", True)
    screen("Узел работает")
    return screen("identity", pattern=peer)


def update_through_installer():
    # The fixture contains our signed CI build and a local manifest. The
    # installed target is the unmodified release signed with the same CI key.
    print(adb("install", "-r", root / "fixture.apk"))
    adb("shell", "appops", "set", app, "REQUEST_INSTALL_PACKAGES", "allow")
    print(adb(*launch), flush=True)
    screen("offer", True, r"(?i)Обновления · доступна")
    screen("Проверить обновления", True)
    screen("Скачать обновление", True)
    screen("Установить обновление", True)
    for _ in range(18):
        path = "/data/local/tmp/spirit-install.xml"
        try:
            adb("shell", "uiautomator", "dump", path)
            ui = ET.fromstring(adb("exec-out", "cat", path))
        except (ET.ParseError, subprocess.CalledProcessError):
            continue
        if dismiss_stalled_launcher(ui, adb):
            continue
        for item in ui.iter("node"):
            if item.get("package") not in {"com.android.packageinstaller", "com.google.android.packageinstaller",
                                          "com.android.permissioncontroller", "com.google.android.permissioncontroller"}:
                continue
            if item.get("enabled") == "true" and item.get("text", "").casefold() in {"update", "обновить"}:
                x, y, x2, y2 = map(int, re.findall(r"\d+", item.get("bounds")))
                adb("shell", "input", "tap", (x+x2)//2, (y+y2)//2)
                for _ in range(35):
                    if "versionName=test-fixture" not in adb("shell", "dumpsys", "package", app):
                        print("Android installer accepted in-app update", flush=True)
                        return
                    time.sleep(1)
                raise AssertionError("Package replacement timed out")
        time.sleep(.5)
    print([(n.get("package"), n.get("text", "")[:90]) for n in ui.iter("node") if n.get("text")])
    raise AssertionError("No Android update prompt")


try:
    print(adb("install", root / "before.apk"))
    adb("shell", "pm", "grant", app, "android.permission.POST_NOTIFICATIONS")
    identity = start()
    screen("Остановить узел", True)
    screen("Остановлен")
    update_through_installer()
    assert start() == identity, "Peer ID changed after in-place upgrade"
    print("Peer ID preserved after update", flush=True)
    screen("QR-код и адрес узла", True)
    screen("address", True, r"/ip[46]/")
    screen("Скопировать")
    png = subprocess.check_output(["adb", "exec-out", "screencap", "-p"])
    result = zxingcpp.read_barcode(Image.open(io.BytesIO(png)))
    assert result and result.text.startswith("/ip") and result.text.endswith("/p2p/" + identity)
    print("Verified operator QR code", flush=True)
    screen("Скопировать", True)
    adb("shell", "input", "keyevent", "HOME")
    time.sleep(4)
    dump = adb("shell", "dumpsys", "activity", "services", app)
    assert "isForeground=true" in dump, dump
    adb(*launch)
    screen("Остановить узел", True)
    screen("Остановлен")
    assert "isForeground=true" not in adb("shell", "dumpsys", "activity", "services", app)
    screen("release menu", True, r"(?i)Обновления")
    screen("Проверять при запуске", True)
    screen("Закрыть", True)
    adb("shell", "am", "force-stop", app)
    adb(*launch)
    screen("Обновления", True)
    screen("manual mode", pattern=r"Текущая версия")
    screen("Проверить обновления", True)
    screen("manual result", pattern=r"(Обновлений нет|Не удалось проверить|Доступна версия)")
except Exception:
    print(adb("shell", "logcat", "-d", "-t", "120", "AndroidRuntime:E", "*:S"))
    raise
