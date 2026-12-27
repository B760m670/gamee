package org.spirit.node

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.widget.*
import kotlinx.coroutines.*

class MainActivity : Activity() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val prefs = getSharedPreferences("operator", MODE_PRIVATE)
        val pad = (20 * resources.displayMetrics.density).toInt()
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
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
        val status = label("Остановлен", 18f)
        label("Узел помогает находить участников, пересылает трафик, хранит зашифрованные сообщения и проверяет цепочку. Другие узлы видят ваш адрес. Учитывайте расход батареи и трафика.", 14f)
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
        label("По одному адресу в строке. Можно начать без адресов и передать свой адрес другим участникам.", 14f)
        val mdns = row(CheckBox(this).apply {
            text = "Обнаружение в локальной сети"
            isChecked = prefs.getBoolean("mdns", true)
        })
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
        val details = label("", 14f).apply { setTextIsSelectable(true) }
        scope.launch {
            NodeService.state.collect { current ->
                status.text = current.status
                details.text = current.details
                stop.isEnabled = current.running
                for (v in listOf(start, port, seeds, mdns)) v.isEnabled = !current.running
            }
        }
    }
    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }
}
