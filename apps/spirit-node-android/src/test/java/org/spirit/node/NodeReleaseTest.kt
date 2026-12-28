package org.spirit.node

import java.net.URL
import org.junit.Assert.*
import org.junit.Test

class NodeReleaseTest {
    private val item = NodeRelease(4, "0.4-preview", 3,
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    private val json = """{"packageName":"$NODE_PACKAGE","release":{
        "versionCode":4,"versionName":"0.4-preview","size":3,
        "sha256":"${item.sha}","apkUrl":"${item.url}"}}"""
    private fun parse(text: String, current: Long = 3) = NodeRelease.read(text.byteInputStream(), current)

    @Test fun onlyNewer() {
        assertEquals(item, parse(json))
        assertNull(parse(json, 4))
        assertNull(parse(json, 5))
        assertNull(parse("""{"packageName":"$NODE_PACKAGE","release":null}"""))
    }

    @Test fun invalidMetadata() {
        for (invalid in listOf(
            json.replace(NODE_PACKAGE, "com.spiritchat.mobile.preview"),
            json.replace("0.4-preview", "<b>update</b>"),
            json.replace(":4,", ":4.1,"),
            json.replace(":3,", ":0,"),
            json.replace(":3,", ":268435457,"),
            json.replace(item.sha, "not-a-hash"),
            json.replace(item.url, "https://github.com/different.apk"),
            json.replace("SpiritNode-4.apk", "SpiritNode-3.apk"),
            " ".repeat(16384) + json, "{}", "<html>503</html>"
        )) assertThrows(Exception::class.java) { parse(invalid) }
    }

    @Test fun redirects() {
        assertTrue(allowedUpdateUrl(URL(MANIFEST)))
        assertTrue(allowedUpdateUrl(URL(item.url)))
        assertTrue(allowedUpdateUrl(URL("https://release-assets.githubusercontent.com/asset")))
        for (bad in listOf("http://github.com/x", "https://evil@github.com/x",
            "https://github.com:123/x", "https://github.com.example.com/x",
            "file:///test", "https://127.0.0.1/x")) assertFalse(allowedUpdateUrl(URL(bad)))
    }

    @Test fun digestAndSize() {
        fun verify(value: String) {
            item.verify(value.byteInputStream()) { _, _, progress -> assertTrue(progress in 0..100) }
        }
        verify("abc")
        for (bad in listOf("", "ab", "abd", "abcd")) assertThrows(Exception::class.java) { verify(bad) }
    }
}
