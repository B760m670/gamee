@file:Suppress("DEPRECATION")
package expo.modules.spiritchatcryptocore

import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlinx.coroutines.*

class UpdateProvider : FileProvider()

private fun PackageInfo.code() = if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()
private fun PackageInfo.signer() = requireNotNull(
  if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners else signatures
).single()

class SpiritUpdatesModule : Module() {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val context get() = checkNotNull(appContext.reactContext).applicationContext
  private val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES
  private fun installed() = context.packageManager.getPackageInfo(context.packageName, flags)
  private val directory get() = File(context.cacheDir, "spirit-updates")
  private fun file(build: PreviewBuild) = File(directory, "${build.code}.apk")
  @Volatile private var candidate: PreviewBuild? = null
  @Volatile private var percent = 0
  @Volatile private var downloading: Job? = null

  private fun checkPackage(build: PreviewBuild, apk: File) {
    val current = installed()
    val archive = requireNotNull(context.packageManager.getPackageArchiveInfo(apk.absolutePath, flags))
    require(current.packageName == PREVIEW_PACKAGE && archive.packageName == current.packageName)
    require(build.code > current.code() && archive.code() == build.code && archive.versionName == build.name)
    require(archive.signer() == current.signer())
  }

  private suspend fun download(build: PreviewBuild) {
    val job = currentCoroutineContext()
    val folder = directory
    folder.mkdirs()
    val target = file(build)
    folder.listFiles()?.filter { it != target }?.forEach { it.delete() }
    if (target.isFile && runCatching {
        target.inputStream().use { it2 -> build.verify(it2) { _, _, _ -> job.ensureActive() } }
        checkPackage(build, target)
      }.isSuccess) return
    target.delete()
    val temp = File.createTempFile("update-", ".apk", folder)
    try {
      temp.outputStream().buffered().use { out ->
        readRelease(build.apkUrl) { input ->
          build.verify(input) { bytes, n, total ->
            job.ensureActive()
            out.write(bytes, 0, n)
            percent = (total * 100 / build.size).toInt()
          }
        }
      }
      job.ensureActive()
      checkPackage(build, temp)
      check(temp.renameTo(target))
    } finally { temp.delete() }
  }

  override fun definition() = ModuleDefinition {
    Name("SpiritUpdates")
    OnDestroy { scope.cancel() }
    Function("version") { installed().versionName ?: "" }
    Function("progress") { percent }
    Function("cancel") { downloading?.cancel(); Unit }

    AsyncFunction("check") { promise: Promise ->
      scope.launch {
        try {
          val current = installed()
          require(current.packageName == PREVIEW_PACKAGE)
          val entry = readRelease("$FEED/update.json?t=${System.currentTimeMillis()}", ::readFeed)
          candidate = entry.takeIf { it.code > current.code() }
          if (candidate == null) {
            directory.listFiles()?.forEach { it.delete() }
            promise.resolve(null)
          } else {
            promise.resolve(mapOf("code" to entry.code.toDouble(), "name" to entry.name, "size" to entry.size.toDouble()))
          }
        } catch (e: Exception) {
          promise.reject("UPDATE_CHECK", "Не удалось проверить обновления", e)
        }
      }
    }
    AsyncFunction("download") { code: Int, promise: Promise ->
      if (downloading?.isCompleted == false) {
        promise.reject("UPDATE_BUSY", "Загрузка уже идёт", null)
      } else {
        percent = 0
        downloading = scope.launch {
          try {
            download(requireNotNull(candidate?.takeIf { it.code == code.toLong() }))
            ensureActive()
            promise.resolve(true)
          } catch (_: CancellationException) {
            promise.resolve(false)
          } catch (e: Exception) {
            promise.reject("UPDATE_DOWNLOAD", "Ошибка загрузки или проверки обновления", e)
          }
        }
      }
    }
    AsyncFunction("install") { code: Int, promise: Promise ->
      scope.launch {
        try {
          val build = requireNotNull(candidate?.takeIf { it.code == code.toLong() })
          val apk = file(build)
          apk.inputStream().use { input -> build.verify(input) { _, _, _ -> ensureActive() } }
          checkPackage(build, apk)
          withContext(Dispatchers.Main) {
            val activity = checkNotNull(appContext.currentActivity)
            if (Build.VERSION.SDK_INT >= 26 && !activity.packageManager.canRequestPackageInstalls()) {
              activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${activity.packageName}")))
              promise.resolve("permission")
            } else {
              val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.updates", apk)
              val action = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                clipData = ClipData.newRawUri("SpiritChat", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              }
              activity.startActivity(action)
              promise.resolve("installer")
            }
          }
        } catch (e: Exception) {
          promise.reject("UPDATE_INSTALL", "Не удалось открыть установщик", e)
        }
      }
    }
  }
}
