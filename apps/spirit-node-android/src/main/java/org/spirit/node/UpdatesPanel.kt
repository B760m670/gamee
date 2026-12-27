package org.spirit.node

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.provider.Settings
import android.view.View
import android.widget.*
import kotlinx.coroutines.*

internal class UpdatesPanel(private val activity: Activity, private val scope: CoroutineScope) {
    private val updater = NodeUpdater(activity.applicationContext)
    private val prefs = activity.getSharedPreferences("updates", Activity.MODE_PRIVATE)
    private val version = activity.packageManager.getPackageInfo(activity.packageName, 0).versionName
    private val pad = (16 * activity.resources.displayMetrics.density).toInt()
    private val status = TextView(activity).apply { textSize = 16f }
    private val check = Button(activity).apply {
        text = "Проверить обновления"
        setOnClickListener { checkNow() }
    }
    private val action = Button(activity)
    private val auto = CheckBox(activity).apply {
        text = "Проверять при запуске"
        isChecked = prefs.getBoolean("auto", true)
        setOnCheckedChangeListener { _, enabled -> prefs.edit().putBoolean("auto", enabled).apply() }
    }
    private val dialog = AlertDialog.Builder(activity)
        .setTitle("Обновления Spirit Node")
        .setView(ScrollView(activity).apply {
            addView(LinearLayout(activity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(pad, pad, pad, pad)
                addView(status)
                addView(action)
                addView(check)
                addView(auto)
                addView(TextView(activity).apply {
                    text = "Проверка обращается к GitHub. Загрузка только по вашему запросу. После установки запустите узел снова."
                })
            })
        })
        .setNegativeButton("Закрыть", null).create()

    val button = Button(activity).apply { setOnClickListener { dialog.show() } }
    private var available: NodeRelease? = null
    private var ready = false
    private var busy = false
    private var transfer: Job? = null
    private var note = "Текущая версия $version"

    init {
        render()
        if (auto.isChecked) checkNow()
    }

    private fun render() {
        val build = available
        button.text = if (build == null) "Обновления" else "Обновления · доступна ${build.name}"
        button.setTextColor(if (build == null) Color.WHITE else Color.rgb(122, 224, 172))
        status.text = note
        check.isEnabled = !busy
        action.visibility = if (build != null && (!busy || transfer != null)) View.VISIBLE else View.GONE
        action.text = when {
            transfer != null -> "Отменить загрузку"
            ready -> "Установить обновление"
            else -> "Скачать обновление"
        }
        action.setOnClickListener {
            when {
                transfer != null -> transfer?.cancel()
                build == null || busy -> Unit
                ready -> install(build)
                else -> download(build)
            }
        }
    }

    private fun checkNow() {
        if (busy) return
        busy = true
        note = "Проверяю обновления…"
        render()
        scope.launch {
            try {
                val build = updater.checkRelease()
                ready = ready && build != null && build == available
                available = build
                note = if (build == null) "Обновлений нет. Версия $version"
                    else "Доступна версия ${build.name} · ${(build.size + 999999) / 1000000} МБ"
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                note = "Не удалось проверить обновления. Проверьте доступ к GitHub и повторите попытку."
            } finally {
                busy = false
                render()
            }
        }
    }

    private fun download(build: NodeRelease) {
        busy = true
        note = "Загружаю обновление…"
        val job = scope.launch(start = CoroutineStart.LAZY) {
            try {
                val task = coroutineContext[Job]
                updater.download(build) { percent ->
                    scope.launch {
                        if (transfer == task) status.text = "Загрузка $percent %"
                    }
                }
                ready = true
                note = "Версия ${build.name} загружена. Подпись проверена."
            } catch (e: CancellationException) {
                note = "Загрузка отменена."
                throw e
            } catch (_: Exception) {
                note = "Не удалось загрузить или проверить APK. Установка не начата."
            } finally {
                busy = false
                transfer = null
                render()
            }
        }
        transfer = job
        render()
        job.start()
    }

    private fun install(build: NodeRelease) {
        if (!activity.packageManager.canRequestPackageInstalls()) {
            note = "Разрешите установку из Spirit Node в Android. Вернитесь и нажмите «Установить обновление» ещё раз."
            try {
                activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${activity.packageName}")))
            } catch (_: Exception) {
                note = "Разрешите Spirit Node установку приложений в настройках Android."
            }
            render()
            return
        }
        if (NodeService.state.value.running) {
            AlertDialog.Builder(activity).setTitle("Остановить узел перед обновлением?")
                .setMessage("Соединения прервутся. После установки запустите узел снова.")
                .setPositiveButton("Остановить и обновить") { _, _ -> openInstaller(build, true) }
                .setNegativeButton("Отмена", null).show()
        } else openInstaller(build, false)
    }

    private fun openInstaller(build: NodeRelease, stop: Boolean) {
        busy = true
        note = "Проверяю файл…"
        render()
        scope.launch {
            try {
                val intent = updater.installer(build)
                check(dialog.isShowing && dialog.window?.decorView?.hasWindowFocus() == true)
                if (stop) {
                    activity.stopService(Intent(activity, NodeService::class.java))
                    NodeService.awaitStopped()
                }
                check(dialog.isShowing && !NodeService.state.value.running)
                activity.startActivity(intent)
                note = "Подтвердите обновление в Android. После установки запустите узел снова."
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                ready = false
                note = "Не удалось открыть установщик. Проверьте APK повторно."
            } finally {
                busy = false
                render()
            }
        }
    }

    fun dismiss() = dialog.dismiss()
}
