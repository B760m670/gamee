"""Exercise the actual foreground service with an Android 15 emulator."""
from pathlib import Path
import re
import sys
import subprocess
import time
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests/android"))
from avd import dismiss_stalled_launcher

app = "org.spirit.node.preview"


def adb(*args):
    return subprocess.check_output(["adb", *map(str, args)], text=True, timeout=50)


def screen(text, tap=False):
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
            if item.get("text", "").casefold() == text.casefold():
                x, y, x2, y2 = map(int, re.findall(r"\d+", item.get("bounds")))
                if x2 <= x or y2 <= y:
                    continue
                if tap:
                    adb("shell", "input", "tap", (x+x2)//2, (y+y2)//2)
                print("Observed", text, flush=True)
                return
        if tap:
            adb("shell", "input", "swipe", "500", "1200", "500", "550", "400")
        else:
            adb("shell", "input", "swipe", "500", "500", "500", "1300", "400")
        time.sleep(.5)
    raise AssertionError(text)


apk = next(Path(__file__).parent.glob("build/outputs/apk/debug/*.apk"))
print(adb("install", str(apk)))
adb("shell", "pm", "grant", app, "android.permission.POST_NOTIFICATIONS")
launch = ("shell", "am", "start", "-W", "-n", app + "/org.spirit.node.MainActivity")
try:
    adb("shell", "wm", "dismiss-keyguard")
    print(adb(*launch), flush=True)
    screen("Запустить узел", True)
    screen("Узел работает")
    adb("shell", "input", "keyevent", "HOME")
    time.sleep(4)
    dump = adb("shell", "dumpsys", "activity", "services", app)
    assert "isForeground=true" in dump, dump
    adb(*launch)
    screen("Остановить узел", True)
    screen("Остановлен")
    assert "isForeground=true" not in adb("shell", "dumpsys", "activity", "services", app)
except Exception:
    print(adb("shell", "logcat", "-d", "-t", "120", "AndroidRuntime:E", "*:S"))
    raise
