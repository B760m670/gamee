package expo.modules.spiritchatcryptocore

import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import org.json.JSONObject

internal const val FEED = "https://github.com/B760m670/gamee/releases/download/android-preview"
internal const val PREVIEW_PACKAGE = "com.spiritchat.mobile.preview"

internal data class PreviewBuild(val code: Long, val name: String, val size: Long, val sha: String) {
  val apkUrl get() = "$FEED/SpiritChat-$code.apk"

  companion object {
    fun parse(text: String): PreviewBuild {
      val json = JSONObject(text)
      require(json.getString("packageName") == PREVIEW_PACKAGE)
      val item = PreviewBuild(json.getLong("versionCode"), json.getString("versionName"),
        json.getLong("size"), json.getString("sha256"))
      require(item.code in 1L..2_100_000_000L && item.size in 1L..536870912L)
      require(item.sha.matches(Regex("[a-f0-9]{64}")))
      require(item.name.matches(Regex("[a-zA-Z0-9.+_-]{1,60}")))
      require(json.getString("apkUrl") == item.apkUrl)
      return item
    }
  }
}

internal fun <T> readRelease(url: String, consume: (InputStream) -> T): T {
  var next = URL(url)
  repeat(5) {
    require(next.protocol == "https" && next.port in listOf(-1, 443) && next.userInfo == null)
    require(next.host in setOf("github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"))
    val conn = next.openConnection() as HttpURLConnection
    try {
      conn.instanceFollowRedirects = false
      conn.connectTimeout = 12_000
      conn.readTimeout = 30_000
      conn.useCaches = false
      conn.setRequestProperty("Accept-Encoding", "identity")
      conn.setRequestProperty("Cache-Control", "no-cache")
      when (conn.responseCode) {
        200 -> return conn.inputStream.use(consume)
        301, 302, 303, 307, 308 -> next = URL(next, requireNotNull(conn.getHeaderField("Location")))
        else -> error("Update HTTP ${conn.responseCode}")
      }
    } finally { conn.disconnect() }
  }
  error("Too many redirects")
}

internal fun readFeed(stream: InputStream): PreviewBuild {
  val buf = ByteArray(16384)
  var pos = 0
  while (pos < buf.size) {
    val n = stream.read(buf, pos, buf.size - pos)
    if (n < 0) return PreviewBuild.parse(String(buf, 0, pos, Charsets.UTF_8))
    pos += n
  }
  error("Oversized update manifest")
}

internal fun PreviewBuild.verify(stream: InputStream, write: (ByteArray, Int, Long) -> Unit) {
  val digest = MessageDigest.getInstance("SHA-256")
  val buf = ByteArray(65536)
  var count = 0L
  while (true) {
    val n = stream.read(buf)
    if (n < 0) break
    count += n
    require(count <= size)
    digest.update(buf, 0, n)
    write(buf, n, count)
  }
  require(count == size && digest.digest().joinToString("") { "%02x".format(it) } == sha)
}
