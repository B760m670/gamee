package expo.modules.spiritchatcryptocore

import java.io.File
import java.io.RandomAccessFile
import java.util.UUID
import uniffi.spiritchat_crypto_core_ffi.*

private val MAGIC = byteArrayOf(0) + "SCMEDIA1".toByteArray()

/** Chunk-by-chunk transfer. Never use a sender's filename as a path. */
internal class MediaTransfer(
  private val node: FfiP2pNodeInterface,
  private val directory: File,
  private val emit: (Payload) -> Unit
) {
  private val size = mediaChunkSize().toInt()
  private data class Download(
    val peer: String, val group: String?, val manifest: FfiMediaManifest, val file: File,
    val pending: MutableMap<String, Int>
  )
  private val downloads = mutableListOf<Download>()

  private fun extension(mime: String) = when (mime) {
    "image/jpeg" -> "jpg"
    "image/png" -> "png"
    "image/gif" -> "gif"
    "audio/aac", "audio/mp4", "audio/m4a" -> "m4a"
    "audio/opus", "audio/ogg" -> "opus"
    "video/mp4" -> "mp4"
    "video/quicktime" -> "mov"
    "video/webm" -> "webm"
    "video/x-m4v" -> "m4v"
    "image/webp" -> "webp"
    "image/heic" -> "heic"
    "audio/mpeg" -> "mp3"
    else -> "bin"
  }

  fun send(bytes: ByteArray, mime: String, name: String?, ms: Int?, enqueue: (ByteArray) -> String): Payload {
    val file = File(directory, UUID.randomUUID().toString() + "." + extension(mime))
    try {
      file.writeBytes(bytes)
      val id = enqueue(frame(bytes, mime, name, ms))
      return mapOf("localId" to id, "localPath" to file.localUri(), "totalSize" to bytes.size)
    } catch (e: Exception) {
      file.delete()
      throw e
    }
  }

  fun frame(bytes: ByteArray, mime: String, filename: String?, ms: Int?): ByteArray {
    val key = mediaGenerateKey()
    val count = maxOf(1, (bytes.size + size - 1) / size)
    val ids = List(count) { i ->
      val chunk = bytes.copyOfRange(i * size, minOf(bytes.size, (i + 1) * size))
      val encrypted = mediaEncryptChunk(key, i.toUInt(), i == count - 1, chunk)
      blobContentId(encrypted).also { node.setLocalBlob(it, encrypted) }
    }
    return MAGIC + mediaManifestEncode(FfiMediaManifest(
      key, mime, bytes.size.toULong(), ids, filename, ms?.coerceAtLeast(0)?.toUInt(), null
    ))
  }

  fun accept(peer: String, group: String?, bytes: ByteArray): Boolean {
    if (bytes.size < MAGIC.size || !MAGIC.indices.all { bytes[it] == MAGIC[it] }) return false
    val manifest = mediaManifestDecode(bytes.copyOfRange(MAGIC.size, bytes.size))
    val ids = manifest.chunkIds
    require(manifest.totalSize <= 128uL * 1024u * 1024u && downloads.size < 16)
    require(ids.size == maxOf(1, (manifest.totalSize.toInt() + size - 1) / size))
    val pending = mutableMapOf<String, Int>()
    ids.forEachIndexed { index, id ->
      require(id.size == 32 && pending.put(id.hex(), index) == null)
    }
    val file = File(directory, UUID.randomUUID().toString() + ".part")
    val download = Download(peer, group, manifest, file, pending)
    downloads.add(download)
    try {
      ids.forEach { node.fetchBlob(peer, it) }
    } catch (e: Exception) {
      downloads.remove(download)
      throw e
    }
    return true
  }

  fun cancel(peer: String) {
    downloads.filter { it.peer == peer }.forEach { it.file.delete() }
    downloads.removeAll { it.peer == peer }
  }

  fun chunk(peer: String, id: ByteArray, bytes: ByteArray?) {
    for (download in downloads.toList()) {
      if (download.peer != peer) continue
      val index = download.pending.remove(id.hex()) ?: continue
      val m = download.manifest
      try {
        require(bytes != null && id.contentEquals(blobContentId(bytes)))
        val last = index == m.chunkIds.lastIndex
        val plain = mediaDecryptChunk(m.key, index.toUInt(), last, bytes)
        require(plain.size == if (last) m.totalSize.toInt() - index * size else size)
        RandomAccessFile(download.file, "rw").use {
          it.seek(index.toLong() * size)
          it.write(plain)
        }
        if (download.pending.isNotEmpty()) continue
        downloads.remove(download)
        val extension = extension(m.mime)
        val file = File(directory, download.file.nameWithoutExtension + "." + extension)
        check(download.file.renameTo(file))
        emit(event("mediaReceived", "peerId" to peer, "groupId" to download.group,
          "localPath" to file.localUri(), "mime" to m.mime, "filename" to m.filename,
          "durationMs" to m.durationMs?.toInt(), "totalSize" to m.totalSize.toDouble(),
          "at" to System.currentTimeMillis().toDouble()))
      } catch (e: Exception) {
        downloads.remove(download)
        download.file.delete()
      }
    }
  }
}
