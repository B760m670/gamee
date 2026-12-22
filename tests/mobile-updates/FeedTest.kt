package expo.modules.spiritchatcryptocore

import java.io.File
import org.json.JSONObject

// Run on a JVM using org.json and the Android client's UpdateFeed.kt.
// Optional arguments point at a real release manifest and its signed APK.
fun main(args: Array<String>) {
  val sum = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  val manifest = JSONObject().put("packageName", PREVIEW_PACKAGE)
    .put("versionCode", 108008).put("versionName", "1.0.0-dev.108.8")
    .put("apkUrl", "$FEED/SpiritChat-108008.apk").put("sha256", sum).put("size", 3)
  val item = readFeed(manifest.toString().byteInputStream())
  item.verify("abc".byteInputStream()) { _, _, _ -> }
  for (input in listOf("ab", "abd", "abcd")) {
    check(runCatching { item.verify(input.byteInputStream()) { _, _, _ -> } }.isFailure)
  }
  for ((key, replacement) in mapOf("packageName" to "com.spiritchat",
        "apkUrl" to "https://example.org/other.apk", "versionCode" to 108009,
        "size" to -1, "versionName" to "", "sha256" to "invalid")) {
    val bad = JSONObject(manifest.toString()).put(key, replacement)
    check(runCatching { readFeed(bad.toString().byteInputStream()) }.isFailure) { key }
  }
  check(runCatching { readFeed(ByteArray(17000).inputStream()) }.isFailure)
  println("OK manifest, URL, package binding, truncated or oversized body and SHA-256")
  if (args.isNotEmpty()) {
    val actual = File(args[0]).inputStream().use(::readFeed)
    File(args[1]).inputStream().use { input -> actual.verify(input) { _, _, _ -> } }
    println("OK signed release " + actual.name)
  }
}
