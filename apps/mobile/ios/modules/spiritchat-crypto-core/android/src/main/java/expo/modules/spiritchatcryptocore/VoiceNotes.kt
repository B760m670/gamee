package expo.modules.spiritchatcryptocore

import android.content.Context
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import java.io.File

internal class VoiceNotes(private val context: Context) {
  private var current: MediaRecorder? = null
  private lateinit var file: File
  private var since = 0L

  @Suppress("DEPRECATION")
  @Synchronized fun start(): String {
    check(current == null)
    file = File.createTempFile("voice-", ".m4a", context.cacheDir)
    val recorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
    try {
      recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
      recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
      recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
      recorder.setAudioSamplingRate(44100)
      recorder.setAudioChannels(1)
      recorder.setAudioEncodingBitRate(96000)
      recorder.setOutputFile(file.absolutePath)
      recorder.prepare()
      recorder.start()
      since = SystemClock.elapsedRealtime()
      current = recorder
      return file.localUri()
    } catch (e: Exception) {
      recorder.release()
      file.delete()
      throw e
    }
  }

  @Synchronized fun stop(cancel: Boolean = false): Payload? {
    val recorder = current ?: return null
    current = null
    val ok = try { runCatching { recorder.stop() }.isSuccess } finally { recorder.release() }
    if (cancel || !ok) {
      file.delete()
      return null
    }
    return mapOf("fileUri" to file.localUri(), "durationMs" to (SystemClock.elapsedRealtime() - since).toInt())
  }
}
