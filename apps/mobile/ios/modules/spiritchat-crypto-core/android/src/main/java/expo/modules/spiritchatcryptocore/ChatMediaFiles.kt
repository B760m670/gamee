package expo.modules.spiritchatcryptocore

import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import expo.modules.kotlin.Promise
import java.io.File
import java.util.UUID

/** Only user-selected exports leave app-private storage. */
internal class ChatMediaFiles(private val context: Context) {
  private val resolver get() = context.contentResolver
  private val request = 48316
  private var pending: Pair<File, Promise>? = null

  fun resolve(path: String, allowCache: Boolean = true): File? {
    val uri = Uri.parse(path)
    if (uri.scheme != "file") return null
    val file = File(uri.path ?: return null).canonicalFile
    if (!file.isFile || !file.canRead()) return null
    if (allowCache && file.path.startsWith(context.cacheDir.canonicalPath + "/")) return file
    if (file.parentFile?.parentFile != File(context.noBackupFilesDir, "nodes").canonicalFile) return null
    return file.takeIf { runCatching { UUID.fromString(it.nameWithoutExtension) }.isSuccess }
  }

  private fun copy(source: File, target: Uri) {
    source.inputStream().use { input ->
      checkNotNull(resolver.openOutputStream(target, "w")).use { out ->
        check(input.copyTo(out) == source.length())
      }
    }
  }

  // Scoped storage: publish only after the complete file has been written.
  private fun gallery(file: File, mime: String) {
    val video = mime.startsWith("video/")
    val collection = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
    val base = if (video) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_PICTURES
    val values = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, "SpiritChat-" + UUID.randomUUID() + "." + file.extension)
      put(MediaStore.MediaColumns.MIME_TYPE, mime)
      put(MediaStore.MediaColumns.RELATIVE_PATH, "$base/SpiritChat")
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val uri = checkNotNull(resolver.insert(collection, values))
    try {
      copy(file, uri)
      values.clear()
      values.put(MediaStore.MediaColumns.IS_PENDING, 0)
      check(resolver.update(uri, values, null, null) == 1)
    } catch (e: Exception) {
      runCatching { resolver.delete(uri, null, null) }
      throw e
    }
  }

  fun save(activity: Activity?, path: String, mime: String, toGallery: Boolean, promise: Promise) {
    val file = resolve(path)
    if (file == null) {
      promise.reject("E_MISSING", "Файл больше не доступен на устройстве.", null)
      return
    }
    if (toGallery && Build.VERSION.SDK_INT >= 29 && (mime.startsWith("image/") || mime.startsWith("video/"))) {
      try {
        gallery(file, mime)
        promise.resolve("gallery")
      } catch (e: Exception) {
        promise.reject("E_SAVE", "Не удалось сохранить в галерею. Выберите папку в «Файлах».", e)
      }
      return
    }
    if (activity == null) {
      promise.reject("E_SAVE", "Не удалось открыть «Файлы».", null)
      return
    }
    activity.runOnUiThread {
      if (pending != null) {
        promise.reject("E_BUSY", "Уже открыт выбор файла.", null)
        return@runOnUiThread
      }
      val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = mime.takeIf { it.matches(Regex("(image|audio|video)/[a-zA-Z0-9.+-]{1,48}")) } ?: "application/octet-stream"
        putExtra(Intent.EXTRA_TITLE, "SpiritChat-" + System.currentTimeMillis() + "." + file.extension)
      }
      pending = file to promise
      try {
        activity.startActivityForResult(intent, request)
      } catch (e: Exception) {
        pending = null
        promise.reject("E_SAVE", "Не удалось открыть «Файлы».", e)
      }
    }
  }

  fun result(code: Int, result: Int, uri: Uri?) {
    if (code != request) return
    val (file, promise) = pending ?: return
    pending = null
    if (result != Activity.RESULT_OK || uri == null) {
      promise.resolve("cancelled")
      return
    }
    Thread {
      try {
        copy(file, uri)
        promise.resolve("files")
      } catch (e: Exception) {
        promise.reject("E_SAVE", "Не удалось сохранить файл.", e)
      }
    }.start()
  }
}
