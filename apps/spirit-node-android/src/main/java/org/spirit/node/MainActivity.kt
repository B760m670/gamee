package org.spirit.node

import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Bitmap
import com.google.zxing.BarcodeFormat
import com.google.zxing.qrcode.QRCodeWriter
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.widget.*
import kotlinx.coroutines.*

internal fun localOnly(addr: String) =
    addr.startsWith("/ip4/127.") || addr.startsWith("/ip6/::1/")

class MainActivity : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var updates: UpdatesPanel
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val prefs = getSharedPreferences("operator", MODE_PRIVATE)
        val pad = (20 * resources.displayMetrics.density).toInt()
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            isFocusableInTouchMode = true
            setPadding(pad, pad, pad, pad)
        }
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.rgb(15, 19, 26))
            addView(body)
            if (Build.VERSION.SDK_INT >= 35) setOnApplyWindowInsetsListener { v, insets ->
                val bars = insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.ime())
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                insets
            }
        }
        setContentView(scroll)
        fun <T : View> row(view: T): T {
            body.addView(view, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = pad/2 })
            return view
        }
        fun label(value: String, size: Float) = row(TextView(this).apply {
            text = value
            textSize = size
            setTextColor(if (size > 15) Color.WHITE else Color.rgb(188, 201, 218))
        })
        label("Spirit Node", 30f)
        label("Версия " + packageManager.getPackageInfo(packageName, 0).versionName, 14f)
        updates = UpdatesPanel(this, scope)
        row(updates.button)
        val status = label("Остановлен", 18f)
        label("Узел помогает находить участников, пересылает трафик, хранит зашифрованные сообщения и проверяет цепочку. Другие узлы видят ваш адрес. Учитывайте расход батареи и трафика.", 14f)
        label("Нажмите «Запустить узел». Устройства в одной сети смогут найти его автоматически. Для входящих соединений через интернет нужен доступный маршрут.", 14f)
        val advanced = row(Button(this).apply { text = "Настройки подключения" })
        val firstSetting = body.childCount
        label("Порт TCP и QUIC", 16f)
        val port = row(EditText(this).apply {
            inputType = android.text.InputType.TYPE_CLASS_NUMBER
            setText(prefs.getInt("port", 41417).toString())
        })
        label("Узлы входа", 16f)
        val seeds = row(EditText(this).apply {
            hint = "/ip4/…/tcp/…/p2p/…"
            setText(prefs.getString("seeds", ""))
            minLines = 2
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE or android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
            textSize = 14f
        })
        label("Необязательно. По одному адресу в строке для подключения к выбранным узлам.", 14f)
        val mdns = row(CheckBox(this).apply {
            text = "Обнаружение в локальной сети"
            isChecked = prefs.getBoolean("mdns", true)
        })
        val settings = (firstSetting until body.childCount).map { body.getChildAt(it) }
        settings.forEach { it.visibility = View.GONE }
        advanced.setOnClickListener {
            val show = settings.first().visibility != View.VISIBLE
            settings.forEach { it.visibility = if (show) View.VISIBLE else View.GONE }
            advanced.text = if (show) "Скрыть настройки" else "Настройки подключения"
        }
        val start = row(Button(this).apply {
            text = "Запустить узел"
            setOnClickListener {
                val n = port.text.toString().toIntOrNull()
                if (n == null || n !in 1024..65535) {
                    port.error = "Укажите порт от 1024 до 65535"
                    return@setOnClickListener
                }
                val lines = seeds.text.toString().lines().map { it.trim() }.filter { it.isNotEmpty() }
                if (lines.size > 32 || lines.any { it.length > 512 || !it.contains("/p2p/") }) {
                    seeds.error = "Укажите до 32 адресов с Peer ID"
                    return@setOnClickListener
                }
                if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != 0)
                    requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), 1)
                prefs.edit().putInt("port",n).putString("seeds",lines.joinToString("\n"))
                    .putBoolean("mdns",mdns.isChecked).apply()
                startForegroundService(Intent(this@MainActivity, NodeService::class.java))
            }
        })
        val stop = row(Button(this).apply {
            text = "Остановить узел"
            setOnClickListener { stopService(Intent(this@MainActivity, NodeService::class.java)) }
        })
        val share = row(Button(this).apply {
            text = "QR-код и адрес узла"
            visibility = View.GONE
            setOnClickListener {
                val addresses = NodeService.state.value.endpoints
                if (addresses.isEmpty()) return@setOnClickListener
                val labels = addresses.map {
                    val kind = if (localOnly(it)) "Только этот телефон" else "Сетевой адрес"
                    val transport = if ("/tcp/" in it) "TCP" else "QUIC"
                    "$kind · $transport\n" + it.substringBefore("/p2p/")
                }
                AlertDialog.Builder(this@MainActivity).setTitle("Выберите адрес")
                    .setItems(labels.toTypedArray()) { _, index -> showAddress(addresses[index]) }
                    .setNegativeButton("Отмена", null).show()
            }
        })
        val details = label("", 14f).apply { setTextIsSelectable(true) }
        scope.launch {
            NodeService.state.collect { current ->
                status.text = current.status
                details.text = current.details
                share.visibility = if (current.endpoints.isEmpty()) View.GONE else View.VISIBLE
                stop.isEnabled = current.running
                for (v in listOf(start, port, seeds, mdns)) v.isEnabled = !current.running
            }
        }
    }
    private fun showAddress(address: String) {
        val size = 512
        val matrix = QRCodeWriter().encode(address, BarcodeFormat.QR_CODE, size, size)
        val pixels = IntArray(size * size) { i ->
            if (matrix[i % size, i / size]) Color.BLACK else Color.WHITE
        }
        val bitmap = Bitmap.createBitmap(pixels, size, size, Bitmap.Config.ARGB_8888)
        val pad = (20 * resources.displayMetrics.density).toInt()
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
            addView(ImageView(this@MainActivity).apply {
                setImageBitmap(bitmap)
                contentDescription = "QR-код адреса Spirit Node"
                adjustViewBounds = true
                maxHeight = pad * 13
            }, LinearLayout.LayoutParams(-1, -2))
            addView(TextView(this@MainActivity).apply {
                text = if (localOnly(address)) "Подключение только с этого телефона."
                    else "Передавайте адрес доверенным людям. Для подключения из другой сети нужен доступный извне IP и порт."
            })
            addView(TextView(this@MainActivity).apply {
                setPadding(0, pad / 2, 0, 0)
                text = address
                setTextIsSelectable(true)
            })
        }
        AlertDialog.Builder(this).setTitle("Адрес Spirit Node")
            .setView(ScrollView(this).apply { addView(content) })
            .setPositiveButton("Скопировать") { _, _ ->
                getSystemService(ClipboardManager::class.java)
                    .setPrimaryClip(ClipData.newPlainText("Spirit Node", address))
                if (Build.VERSION.SDK_INT < 33) Toast.makeText(this, "Адрес скопирован", Toast.LENGTH_SHORT).show()
            }.setNegativeButton("Закрыть", null).show()
    }

    override fun onDestroy() {
        scope.cancel()
        updates.dismiss()
        super.onDestroy()
    }
}
