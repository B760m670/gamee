package org.spirit.node

import android.app.*
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
import org.spirit.lan.SpiritLan
import android.util.AtomicFile
import java.io.File
import java.security.SecureRandom
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import uniffi.spiritchat_crypto_core_ffi.FfiP2pNode
import uniffi.spiritchat_crypto_core_ffi.FfiP2pEvent as Event

class NodeService : Service() {
    data class Snapshot(val status: String, val details: String = "", val running: Boolean = false,
                        val endpoints: List<String> = emptyList())
    companion object {
        val state = MutableStateFlow(Snapshot("Остановлен"))
        private val exclusive = Mutex()
        suspend fun awaitStopped() {
            withTimeout(12_000) {
                while (state.value.running) delay(50)
                exclusive.withLock { /* wait for redb and the previous swarm to close */ }
            }
        }
        private const val CHANNEL = "operator"
        private const val STOP = "org.spirit.node.STOP"
    }
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var worker: Job? = null
    override fun onBind(intent: Intent?) = null

    private fun notification(): Notification {
        val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), flags)
        val stop = PendingIntent.getService(this, 1, Intent(this, NodeService::class.java).setAction(STOP), flags)
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Работа узла", NotificationManager.IMPORTANCE_LOW))
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("Spirit Node")
            .setContentText("Сетевой узел запущен. Нажмите для просмотра соединений.")
            .setContentIntent(open).setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Остановить", stop).build())
            .build()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(1, notification())
        if (worker?.isActive != true) {
            state.value = Snapshot("Запуск…", running = true)
            worker = scope.launch {
                try {
                    exclusive.withLock { watchNetwork() }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (e: Exception) {
                    withContext(Dispatchers.Main) {
                        state.value = Snapshot("Ошибка запуска или работы узла", e.message.orEmpty().take(400))
                        stopSelf()
                    }
                }
            }
        }
        return START_STICKY
    }

    private fun loadIdentity(): ByteArray {
        val file = AtomicFile(File(noBackupFilesDir, "identity.seed"))
        if (file.baseFile.exists() || File(noBackupFilesDir, "identity.seed.bak").exists()) {
            return file.readFully().also { check(it.size == 32) { "Повреждён ключ узла" } }
        }
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val output = file.startWrite()
        try {
            output.write(bytes)
            file.finishWrite(output)
        } catch (e: Exception) {
            file.failWrite(output)
            throw e
        }
        check(file.readFully().contentEquals(bytes)) { "Не удалось сохранить ключ" }
        return bytes
    }

    // Android can deny wildcard listeners. On a Wi-Fi / cellular switch
    // concrete bindings must follow the interface, including after Doze.
    private suspend fun watchNetwork() {
        val manager = getSystemService(ConnectivityManager::class.java)
        val link = MutableStateFlow(manager.activeNetwork)
        val changes = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { link.value = network }
            override fun onLost(network: Network) { link.compareAndSet(network, null) }
        }
        manager.registerDefaultNetworkCallback(changes)
        try {
            link.collectLatest { network ->
                if (network == null) {
                    state.value = Snapshot("Ожидание сети", running = true)
                } else {
                    state.value = Snapshot("Запуск…", running = true)
                    operate()
                }
            }
        } finally {
            manager.unregisterNetworkCallback(changes)
        }
    }

    private suspend fun operate() = coroutineScope {
        val prefs = getSharedPreferences("operator", MODE_PRIVATE)
        val pins = prefs.getString("seeds", "").orEmpty().lines().filter(String::isNotBlank)
        val discover = prefs.getBoolean("mdns", true)
        val seed = loadIdentity()
        val node = try {
            FfiP2pNode.spawnOperator(seed, File(noBackupFilesDir, "ledger.redb").absolutePath,
                prefs.getInt("port", 41417).toUShort(), pins, discover)
        } finally {
            seed.fill(0)
        }
        val multicast = if (!discover) null else runCatching {
            applicationContext.getSystemService(WifiManager::class.java)
                ?.createMulticastLock("SpiritNode-mDNS")?.apply { setReferenceCounted(false); acquire() }
        }.getOrNull()
        var lan: SpiritLan? = null
        try {
            if (discover) lan = SpiritLan(this@NodeService) { runCatching { node.observeLanPeer(it) } }
            val id = node.localPeerId()
            val peers = mutableSetOf<String>()
            val addresses = linkedSetOf<String>()
            var height = "—"
            val announce = launch {
                while (isActive) {
                    node.queryChainTip()
                    node.announceMixRelay()
                    delay(30_000)
                }
            }
            try {
                while (isActive) {
                    when (val event = node.nextEvent() ?: error("Узел завершил работу")) {
                        is Event.ListeningOn -> addresses.add(event.address)
                        is Event.ListenAddressExpired -> addresses.remove(event.address)
                        is Event.PeerConnected -> peers.add(event.peerId)
                        is Event.PeerDisconnected -> peers.remove(event.peerId)
                        is Event.ChainTipChanged -> height = event.height.toString()
                        else -> continue
                    }
                    ensureActive()
                    if (discover) {
                        lan?.update(SpiritLan.port(addresses)?.let { mapOf(id to it) } ?: emptyMap())
                    }
                    val list = addresses.filter { it.startsWith("/ip4/") || it.startsWith("/ip6/") }
                        .filterNot { it.startsWith("/ip6/fe80:") || it.startsWith("/ip4/169.254.") }
                        .map { "$it/p2p/$id" }
                        .sortedBy { (if (localOnly(it)) 2 else 0) + (if ("/tcp/" in it) 0 else 1) }
                    state.value = Snapshot(if (addresses.isEmpty()) "Ожидание сети" else "Узел работает",
                        "Соединений  ${peers.size}     Высота цепочки  $height\n" +
                        (if (peers.isEmpty()) "Пока нет подключений." else "Есть соединения с другими устройствами или приложениями.") +
                        "\nВход из другой сети не проверен.\n\nPeer ID\n$id", true, list)
                }
            } finally {
                announce.cancel()
                withContext(NonCancellable) { announce.join() }
            }
        } finally {
            lan?.update(emptyMap())
            runCatching { multicast?.release() }
            // Do not reopen redb for the new link until the previous
            // swarm has drained its events and released its file handles.
            withContext(NonCancellable) {
                try {
                    if (runCatching { node.shutdown() }.isSuccess) {
                        withTimeoutOrNull(5_000) {
                            while (node.nextEvent() != null) { /* drain */ }
                        }
                    }
                } finally {
                    node.close()
                }
            }
        }
    }

    override fun onDestroy() {
        scope.cancel()
        if (state.value.running) state.value = Snapshot("Остановлен")
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}
