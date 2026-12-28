@file:Suppress("DEPRECATION")
package org.spirit.node

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class NodeUpdateProvider : FileProvider()

private fun PackageInfo.code() = if (Build.VERSION.SDK_INT >= 28) longVersionCode else versionCode.toLong()
private fun PackageInfo.signer() = requireNotNull(
    if (Build.VERSION.SDK_INT >= 28) signingInfo?.apkContentsSigners else signatures
).single()

internal class NodeUpdater(private val context: Context) {
    private val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
        else PackageManager.GET_SIGNATURES
    private fun installed() = context.packageManager.getPackageInfo(context.packageName, flags)
    private val directory get() = File(context.cacheDir, "node-updates")
    private fun target(build: NodeRelease) = File(directory, "${build.code}.apk")

    // Serialize cache access even when Android recreates the activity during a transfer.
    private companion object { val cacheLock = Mutex() }

    suspend fun checkRelease(): NodeRelease? = withContext(Dispatchers.IO) {
        val current = installed()
        require(current.packageName == NODE_PACKAGE)
        val entry = fetchUpdate(MANIFEST) { NodeRelease.read(it, current.code()) }
        cacheLock.withLock {
            directory.listFiles()?.filter { entry == null || it != target(entry) }?.forEach { it.delete() }
        }
        entry
    }

    private fun checkPackage(build: NodeRelease, file: File) {
        val current = installed()
        val archive = requireNotNull(context.packageManager.getPackageArchiveInfo(file.absolutePath, flags))
        require(current.packageName == NODE_PACKAGE && archive.packageName == NODE_PACKAGE)
        require(build.code > current.code() && archive.code() == build.code && archive.versionName == build.name)
        require(archive.signer() == current.signer())
    }

    private suspend fun recheck(build: NodeRelease, file: File) {
        val job = currentCoroutineContext()
        file.inputStream().use { input -> build.verify(input) { _, _, _ -> job.ensureActive() } }
        checkPackage(build, file)
    }

    suspend fun download(build: NodeRelease, progress: (Int) -> Unit) = withContext(Dispatchers.IO) {
        cacheLock.withLock {
            val file = target(build)
            if (file.isFile) {
                try {
                    recheck(build, file)
                    return@withLock
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    check(file.delete())
                }
            }
            val job = currentCoroutineContext()
            check(directory.isDirectory || directory.mkdirs())
            val temporary = File.createTempFile("update-", ".apk", directory)
            try {
                var last = -1
                temporary.outputStream().buffered().use { out ->
                    fetchUpdate(build.url) { input ->
                        build.verify(input) { bytes, n, percent ->
                            job.ensureActive()
                            out.write(bytes, 0, n)
                            if (percent != last) {
                                last = percent
                                progress(percent)
                            }
                        }
                    }
                }
                job.ensureActive()
                checkPackage(build, temporary)
                check(temporary.renameTo(file))
            } finally { temporary.delete() }
        }
    }

    suspend fun installer(build: NodeRelease): Intent = withContext(Dispatchers.IO) {
        cacheLock.withLock {
            val file = target(build)
            recheck(build, file)
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
            Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                clipData = ClipData.newRawUri("Spirit Node", uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
        }
    }
}
