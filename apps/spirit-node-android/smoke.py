"""Exercise the actual foreground service with an Android 15 emulator."""
from pathlib import Path
import re
import subprocess
import time
import xml.etree.ElementTree as ET

app = "org.spirit.node.preview"


def adb(*args):
    return subprocess.check_output(["adb", *args], text=True, timeout=50)


def screen(text, tap=False):
    for _ in range(12):
        adb("shell", "uiautomator", "dump", "/sdcard/screen.xml")
        ui = ET.fromstring(adb("exec-out", "cat", "/sdcard/screen.xml"))
        for item in ui.iter("node"):
            if item.get("text", "").lower() == text.lower() and item.get("enabled") == "true":
                if tap:
                    x, y, x2, y2 = map(int, re.findall(r"\d+", item.get("bounds")))
                    adb("shell", "input", "tap", str((x+x2)//2), str((y+y2)//2))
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
    adb(*launch)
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
