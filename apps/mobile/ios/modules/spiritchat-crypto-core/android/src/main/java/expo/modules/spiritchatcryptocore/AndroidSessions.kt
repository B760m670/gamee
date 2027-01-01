package expo.modules.spiritchatcryptocore

import android.content.Context
import android.net.wifi.WifiManager
import org.spirit.lan.SpiritLan
import android.os.BatteryManager
import android.util.Log
import java.io.File
import java.util.concurrent.CopyOnWriteArraySet
import kotlinx.coroutines.*
import uniffi.spiritchat_crypto_core_ffi.*
import uniffi.spiritchat_crypto_core_ffi.FfiP2pEvent as Event

/** One node and exactly one event reader for each locally registered identity. */
internal class AndroidSessions(
  private val context: Context,
  private val secrets: SecretStore,
  private val emit: (String, Payload) -> Unit
) {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val preferences = context.getSharedPreferences("com.spiritchat.cryptocore.delivery", Context.MODE_PRIVATE)
  private val battery = context.getSystemService(BatteryManager::class.java)
  private val multicast by lazy {
    context.applicationContext.getSystemService(WifiManager::class.java)
      ?.createMulticastLock("SpiritChat-mDNS")?.apply { setReferenceCounted(false) }
  }
  private val running = mutableMapOf<Int, Session>()
  private val lan = SpiritLan(context, ::nearby)

  @Synchronized private fun nearby(address: String) {
    if (foreground) running.values.forEach { runCatching { it.node.observeLanPeer(address) } }
  }

  private val errors = mutableMapOf<Int, String>()
  private var foreground = false
  private var lastConnect = 0L

  var direct: Boolean
    get() = preferences.getBoolean("allows-direct-delivery", false)
    @Synchronized set(value) {
      preferences.edit().putBoolean("allows-direct-delivery", value).apply()
      if (value) running.values.forEach { it.chat.retry() }
    }

  var mix: Boolean
    get() = preferences.getBoolean("mix-relay-participation", true)
    @Synchronized set(value) {
      preferences.edit().putBoolean("mix-relay-participation", value).apply()
      power()
    }

  private fun home(peer: String) = File(context.noBackupFilesDir, "nodes/$peer")

  inner class Session(val account: IdentitySession) {
    val identity = account.identity
    private val fingerprint = identity.fingerprint()
    val peer = p2pPeerIdFromPublicKey(identity.publicKeyBytes())
    private val origin = mapOf("selfFingerprint" to fingerprint, "slot" to account.slot)
    private val directory = home(peer).apply { mkdirs() }
    val blobs = File(directory, "blobs").apply { mkdirs() }
    val node = FfiP2pNode.spawn(identity.secretBytes(), File(directory, "ledger.redb").absolutePath)
    private val worker = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext[Job]))
    val addresses = CopyOnWriteArraySet<String>()
    private val chatKey = "chat-$peer"
    val chat: ChatEngine
    private var mining = false
    private var mixing = false
    var linkEnabled: Boolean
      get() = preferences.getBoolean("link.$peer", false)
      set(value) { preferences.edit().putBoolean("link.$peer", value).apply() }
    val internet get() = preferences.getBoolean("internet.$peer", false)

    init {
      try {
        chat = ChatEngine(node, identity, account.agreement, account.prekeys, secrets.load(chatKey),
          { secrets.save(chatKey, it) }, { direct }, worker, directory,
          { emit("onChatEvent", it + origin) })
        if (internet) node.configureInternet(true, null)
        chat.tick()
      } catch (e: Throwable) {
        worker.cancel()
        node.shutdown()
        throw e
      }
    }

    fun configure(enabled: Boolean, name: String) {
      node.configureInternet(enabled, name.ifBlank { null })
      if (!enabled) {
        linkEnabled = false
        node.setPublicDirectory("")
      }
      preferences.edit().putBoolean("internet.$peer", enabled).apply()
    }

    fun start() {
      worker.launch {
        try {
          while (isActive) {
            val e = node.nextEvent() ?: break
            if (!isActive) break
            if (e is Event.ListeningOn) addresses.add(e.address)
            if (e is Event.ListenAddressExpired) addresses.remove(e.address)
            // A malformed frame must not stop subsequent chats or ledger sync.
            runCatching { chat.handle(e) }.onFailure { report("incoming", it) }
            runCatching { emit("onP2pEvent", e.encode(identity, blobs) + origin) }
              .onFailure { report("bridge", it) }
          }
        } finally {
          synchronized(this@AndroidSessions) {
            if (running[account.slot] === this@Session) {
              running.remove(account.slot)
              errors[account.slot] = "Сетевой узел остановлен"
              stop()
            }
          }
        }
      }
      worker.launch {
        while (isActive) {
          delay(30_000)
          runCatching { chat.tick() }.onFailure { report("retry", it) }
        }
      }
    }

    fun power(charging: Boolean) {
      if (charging != mining) {
        if (charging) node.startMining(identity.publicKeyBytes()) else node.stopMining()
        mining = charging
      }
      val participate = charging && mix
      if (participate != mixing) {
        if (participate) node.announceMixRelay()
        node.setMixDummyTrafficActive(participate)
        mixing = participate
      }
    }

    fun stop() {
      worker.cancel()
      chat.close()
      runCatching { node.shutdown() }
    }
  }

  private fun report(action: String, e: Throwable) {
    Log.w("SpiritChat", "$action: ${e.javaClass.simpleName}")
  }

  @Synchronized private fun session(slot: Int): Session? {
    if (!scope.isActive) return null
    running[slot]?.let { return it }
    val account = IdentitySession.loadFor(slot) ?: return null
    return try {
      Session(account).also {
        running[slot] = it
        errors.remove(slot)
        lastConnect = 0
        it.start()
      }
    } catch (e: Throwable) {
      errors[slot] = e.message ?: e.javaClass.simpleName
      report("startup", e)
      null
    }
  }

  @Synchronized fun active() = session(IdentitySession.activeSlot)
  @Synchronized fun error() = errors[IdentitySession.activeSlot]

  @Synchronized fun remove(slot: Int) {
    require(slot in 0 until IdentitySession.MAX_SLOTS)
    val selected = IdentitySession.activeSlot == slot
    val peer = IdentitySession.loadFor(slot)?.identity?.publicKeyBytes()?.let(::p2pPeerIdFromPublicKey)
    running.remove(slot)?.stop()
    errors.remove(slot)
    if (peer != null) {
      secrets.delete("chat-$peer")
      preferences.edit().remove("internet.$peer").remove("link.$peer").apply()
      home(peer).deleteRecursively()
    }
    IdentitySession.removeSlot(slot)
    if (selected) IdentitySession.occupiedSlots().firstOrNull()?.let { IdentitySession.switchTo(it) }
    power()
  }

  @Synchronized fun switch(slot: Int) {
    require(slot in IdentitySession.occupiedSlots())
    IdentitySession.switchTo(slot)
    power()
  }

  @Synchronized fun begin(words: String): String {
    val account = IdentitySession.begin(FfiRecoveryPhrase.fromWords(words))
    power()
    return account.identity.fingerprint()
  }

  @Synchronized fun foreground(value: Boolean) {
    foreground = value
    power()
  }

  private fun power() {
    lan.update(if (foreground) running.values.mapNotNull { session ->
      SpiritLan.port(session.addresses)?.let { session.peer to it }
    }.toMap() else emptyMap())
    val charging = foreground && battery?.isCharging == true
    val selected = if (charging) IdentitySession.activeSlot else -1
    running.forEach { (slot, session) -> session.power(slot == selected) }
    runCatching {
      multicast?.let {
        val needed = foreground && running.isNotEmpty()
        if (needed && !it.isHeld) it.acquire()
        if (!needed && it.isHeld) it.release()
      }
    }
  }

  private fun maintain() = synchronized(this) {
    if (!scope.isActive) return@synchronized
    IdentitySession.occupiedSlots().forEach { session(it) }
    power()
    val now = System.nanoTime()
    if (running.size > 1 && (lastConnect == 0L || now - lastConnect >= 15_000_000_000L)) {
      for (target in running.values) {
        // Some Android kernels disallow wildcard listeners. In that case
        // Rust binds the device's routed interface and exposes no loopback.
        val tcp = target.addresses.filter { "/tcp/" in it && "/p2p/" !in it }
        val local = tcp.filter { it.startsWith("/ip4/127.0.0.1/") }.ifEmpty { tcp }
        if (local.isEmpty()) continue
        for (dialer in running.values) if (dialer !== target) {
          runCatching { dialer.node.dial(target.peer, local) }
        }
      }
      lastConnect = now
    }
  }

  fun start() {
    scope.launch {
      while (isActive) {
        runCatching { maintain() }.onFailure { report("maintenance", it) }
        delay(2000)
      }
    }
  }

  @Synchronized fun close() {
    scope.cancel()
    running.values.toList().forEach { it.stop() }
    running.clear()
    foreground = false
    power()
  }
}
