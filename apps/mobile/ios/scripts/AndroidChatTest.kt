package expo.modules.spiritchatcryptocore

import java.io.File
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.*
import uniffi.spiritchat_crypto_core_ffi.*
import uniffi.spiritchat_crypto_core_ffi.FfiP2pEvent as Event

// Run on a JVM with the generated UniFFI bindings, JNA, org.json and the
// host cdylib. Each endpoint has a real libp2p node and its own ledger.
private class Device(val directory: File, val scope: CoroutineScope) {
  val identity = FfiIdentity.generate()
  val publicKey = identity.publicKeyBytes()
  val agreement = FfiAgreementKey.generate()
  val keys = FfiPrekeyStore.generate(identity, 20u)
  val node = FfiP2pNode.spawn(identity.secretBytes(), File(directory, "ledger.redb").absolutePath)
  val peer = node.localPeerId()
  var snapshot: ByteArray? = null
  var direct = true
  val received = CopyOnWriteArrayList<Payload>()
  val listeners = CopyOnWriteArrayList<String>()
  val events = CopyOnWriteArrayList<String>()
  @Volatile var engine = load()
  private fun load() = ChatEngine(node, identity, agreement, keys, snapshot,
    { snapshot = it }, { direct }, scope, directory, { received.add(it) })

  fun start() {
    engine.tick()
    scope.launch(Dispatchers.IO) {
      while (isActive) {
        val e = node.nextEvent() ?: break
        if (e is Event.ListeningOn && e.address.startsWith("/ip4/127.0.0.1/tcp/")) listeners.add(e.address)
        events.add(e.encode(identity, directory)["type"] as String)
        engine.handle(e)
      }
    }
  }

  fun restart() {
    engine.close()
    engine = load()
    engine.tick()
  }

  suspend fun waitFor(type: String, value: Any? = null): Payload = withTimeout(20000) {
    var found: Payload? = null
    while (found == null) {
      found = received.firstOrNull { it["type"] == type && (value == null || value in it.values) }
      if (found == null) delay(50)
    }
    found
  }
}

fun main() = runBlocking {
  val dir = kotlin.io.path.createTempDirectory("android-chat").toFile()
  val a = Device(File(dir, "a").apply { mkdirs() }, this)
  val b = Device(File(dir, "b").apply { mkdirs() }, this)
  try {
    a.start()
    b.start()
    check(runCatching { a.engine.send(b.peer, a.publicKey, "invalid".toByteArray()) }.isFailure)
    withTimeout(10000) { while (b.listeners.isEmpty()) delay(50) }
    a.node.dial(b.peer, b.listeners.toList())
    val id = a.engine.send(b.peer, b.publicKey, "Привет".toByteArray())
    check(b.waitFor("messageReceived", "Привет")["peerId"] == a.peer)
    check(a.waitFor("messageSent", id)["transport"] == "direct")
    // A charging phone can advertise itself as a relay. It must still
    // receive a reply without needing a third node or a reverse QR scan.
    b.engine.handle(Event.MixRelayDiscovered(a.peer))
    val reply = b.engine.send(a.peer, a.publicKey, "ответ".toByteArray())
    a.waitFor("messageReceived", "ответ")
    check(b.waitFor("messageSent", reply)["transport"] == "direct")
    println("OK one-way dial, authenticated first contact, Russian text, ACK and reply")
    a.engine.handle(Event.MixRelayDiscovered(b.peer))
    a.direct = false
    val queued = a.engine.send(b.peer, b.publicKey, "after restart".toByteArray())
    a.waitFor("messageFailed", queued)
    check(b.received.none { it["plaintext"] == "after restart" })
    a.restart()
    a.direct = true
    a.engine.handle(Event.PeerConnected(b.peer))
    b.waitFor("messageReceived", "after restart")
    a.waitFor("messageSent", queued)
    println("OK offline queue, restored ratchet and delivery permission")
    val bytes = ByteArray(170000) { it.toByte() }
    val sent = a.engine.media.send(bytes, "image/jpeg", "../media.jpg", null) {
      a.engine.send(b.peer, b.publicKey, it)
    }
    val archive = File(URI(sent["localPath"] as String))
    check(archive.parentFile == a.directory && archive.extension == "jpg")
    check(sent["totalSize"] == bytes.size && archive.readBytes().contentEquals(bytes))
    check(runCatching {
      a.engine.media.send(bytes, "video/mp4", null, 1200) { error("send failed") }
    }.isFailure)
    check(a.directory.listFiles()!!.none { it.extension == "mp4" })
    val result = b.waitFor("mediaReceived")
    check(File(URI(result["localPath"] as String)).readBytes().contentEquals(bytes))
    println("OK encrypted multichunk media")
    val group = a.engine.createGroup("Группа", listOf(b.peer))
    b.waitFor("groupInvited", group)
    a.waitFor("groupMemberAdded", group)
    a.engine.sendGroup(group, "проверка".toByteArray())
    b.waitFor("groupMessageReceived", "проверка")
    b.engine.sendGroup(group, "принято".toByteArray())
    a.waitFor("groupMessageReceived", "принято")
    val voice = b.engine.media.send(bytes, "audio/mp4", null, 1234) { b.engine.sendGroup(group, it) }
    val audio = a.waitFor("mediaReceived", group)
    for (item in listOf(voice, audio)) {
      val file = File(URI(item["localPath"] as String))
      check(file.extension == "m4a" && file.readBytes().contentEquals(bytes))
    }
    check(archive.readBytes().contentEquals(bytes))
    println("OK MLS invitation, bidirectional encrypted group messages and media on both devices")
    b.engine.setStance(a.peer, "blocked")
    val blocked = a.engine.send(b.peer, b.publicKey, "blocked".toByteArray())
    a.waitFor("messageSent", blocked)
    delay(250)
    check(b.received.none { it["plaintext"] == "blocked" })
    println("OK blocked peer filtered")
  } catch (e: Throwable) {
    listOf(a,b).forEach { println(it.events.takeLast(14).toString() + " " + it.received.map { it["type"] }) }
    throw e
  } finally {
    a.node.shutdown()
    b.node.shutdown()
    coroutineContext.cancelChildren()
    dir.deleteRecursively()
  }
}
