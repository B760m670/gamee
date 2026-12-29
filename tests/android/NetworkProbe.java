package com.spiritchat.test.network;

import android.app.Instrumentation;
import android.app.UiAutomation;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// The live network counters keep producing accessibility events. Unlike
// 'uiautomator dump', getRootInActiveWindow does not wait for UI quiescence.
// Inspect only the running test app. Never return the screen hierarchy.
public class NetworkProbe extends Instrumentation {
    private static final Pattern ID = Pattern.compile("12D3Koo[1-9A-HJ-NP-Za-km-z]{45}");

    private boolean localField;
    private int visibleIds;

    @Override public void onCreate(Bundle args) { start(); }

    private void read(AccessibilityNodeInfo node, Bundle out) {
        if (node == null) return;
        String text = node.getText() + " " + node.getContentDescription();
        if (text.contains("Обнаружение через интернет")) out.putString("discovery", "yes");
        if (text.contains("Ретрансляция через этот телефон") && node.isCheckable()) {
            out.putString("volunteer", node.isChecked() ? "on" : "off");
        }
        if (text.contains("запущен") && !text.contains("не запущен")) out.putString("running", "yes");
        // "Соединения" below the local identity can contain dozens of
        // remote Peer IDs, and the set of connections changes on relaunch.
        if (text.contains("Peer ID")) localField = true;
        if (text.contains("Высота цепочки")) localField = false;
        Matcher match = ID.matcher(text);
        if (match.find()) {
            visibleIds++;
            if (localField && !out.containsKey("peer")) out.putString("peer", match.group());
            localField = false;
        }
        for (int i = 0; i < node.getChildCount(); ++i) read(node.getChild(i), out);
    }

    @Override public void onStart() {
        UiAutomation automation = getUiAutomation();
        Bundle out = new Bundle();
        for (int i = 0; i < 10; ++i) {
            SystemClock.sleep(300);
            AccessibilityNodeInfo root = automation.getRootInActiveWindow();
            if (root == null || !"com.spiritchat.mobile.preview".contentEquals(root.getPackageName())) continue;
            out.clear();
            visibleIds = 0;
            localField = false;
            read(root, out);
            out.putInt("ids", visibleIds);
            if (out.containsKey("running") && out.containsKey("peer")) break;
        }
        finish(-1, out);
    }
}
