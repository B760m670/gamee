package org.spirit.node

import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import org.json.JSONObject

internal const val NODE_PACKAGE = "org.spirit.node.preview"
internal const val MANIFEST = "https://raw.githubusercontent.com/B760m670/gamee/refs/heads/codex/spirit-independent-network/scripts/spirit-node/update.json"
private const val RELEASES = "https://github.com/B760m670/gamee/releases/download/spirit-node-android"
private val HOSTS = setOf("raw.githubusercontent.com", "github.com",
    "release-assets.githubusercontent.com", "objects.githubusercontent.com")

internal data class NodeRelease(val code: Long, val name: String, val size: Long, val sha: String) {
    val url get() = "$RELEASES/SpiritNode-$code.apk"

    fun verify(input: InputStream, consume: (ByteArray, Int, Int) -> Unit) {
        val digest = MessageDigest.getInstance("SHA-256")
        var count = 0L
        val buf = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            count += n
            require(count <= size)
            digest.update(buf, 0, n)
            consume(buf, n, (100 * count / size).toInt())
        }
        require(count == size && digest.digest().joinToString("") { "%02x".format(it) } == sha)
    }

    companion object {
        fun read(input: InputStream, installed: Long): NodeRelease? {
            val buf = ByteArray(16 * 1024)
            var count = 0
            while (count < buf.size) {
                val n = input.read(buf, count, buf.size - count)
                if (n < 0) break
                count += n
            }
            require(count < buf.size)
            val json = JSONObject(String(buf, 0, count, Charsets.UTF_8))
            require(json.get("packageName") == NODE_PACKAGE)
            // An empty channel is legitimate before its first public release.
            if (json.get("release") == JSONObject.NULL) return null
            val item = json.getJSONObject("release")
            fun integer(key: String): Long = when (val value = item.get(key)) {
                is Int -> value.toLong()
                is Long -> value
                else -> error("Invalid numeric field")
            }
            val release = NodeRelease(integer("versionCode"), item.get("versionName") as String,
                integer("size"), item.get("sha256") as String)
            require(release.code in 1..2_100_000_000L && release.size in 1..256L*1024*1024)
            require(release.name.matches(Regex("[a-zA-Z0-9._+-]{1,48}")))
            require(release.sha.matches(Regex("[a-f0-9]{64}")))
            require(item.get("apkUrl") == release.url)
            return release.takeIf { it.code > installed }
        }
    }
}

internal fun allowedUpdateUrl(url: URL) = url.protocol == "https" && url.host in HOSTS &&
    url.port in listOf(-1, 443) && url.userInfo == null

internal fun <T> fetchUpdate(resource: String, consume: (InputStream) -> T): T {
    var url = URL(resource)
    repeat(5) {
        require(allowedUpdateUrl(url))
        val conn = url.openConnection() as HttpURLConnection
        try {
            conn.instanceFollowRedirects = false
            conn.connectTimeout = 10_000
            conn.readTimeout = 20_000
            conn.useCaches = false
            conn.setRequestProperty("Accept-Encoding", "identity")
            conn.setRequestProperty("Cache-Control", "no-cache")
            when (conn.responseCode) {
                200 -> return conn.inputStream.use(consume)
                301, 302, 303, 307, 308 -> url = URL(url, requireNotNull(conn.getHeaderField("Location")))
                else -> error("Update HTTP ${conn.responseCode}")
            }
        } finally {
            conn.disconnect()
        }
    }
    error("Too many redirects")
}
