package expo.modules.spiritchatcryptocore

import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import uniffi.spiritchat_crypto_core_ffi.*

fun main() = runBlocking {
  val swiftStarts = System.getenv("FIRST") == "swift"
  val (encoded, address) = File("../swift.invite").readText().split(" ")
  val key = encoded.contactKey()
  val peer = p2pPeerIdFromPublicKey(key)
  val id = FfiIdentity.generate()
  val node = FfiP2pNode.spawn(id.secretBytes(), File("android.redb").absolutePath)
  val events = Channel<Payload>(Channel.UNLIMITED)
  val chat = ChatEngine(node, id, FfiAgreementKey.generate(), FfiPrekeyStore.generate(id, 20u),
    null, {File("android.state").writeBytes(it)}, {true}, this, File("."), {events.trySend(it)})
  chat.tick()
  val reader = launch(Dispatchers.IO) {
    while (isActive) {
      val e = node.nextEvent() ?: break
      if (swiftStarts && e is FfiP2pEvent.ListeningOn && e.address.startsWith("/ip4/127.0.0.1/tcp/")) {
        File("../tmpkey").writeText(id.publicKeyBytes().b64() + " " + e.address)
        check(File("../tmpkey").renameTo(File("../android.invite")))
      }
      chat.handle(e)
    }
  }
  suspend fun expect(type:String, text:String? = null) {
    withTimeout(30000) {
      while (true) {
        val event = events.receive()
        println("Kotlin " + event["type"] + " " + (event["plaintext"] ?: ""))
        check(event["type"] != "messageFailed")
        if (event["type"] != type) continue
        if (text != null) check(event["plaintext"] == text)
        break
      }
    }
  }
  try {
    if (swiftStarts) expect("messageReceived", "Первое от Swift")
    else node.dial(peer, listOf(address))
    for (msg in listOf("Привет!","Второе сообщение ✨")) {
      chat.send(peer,key,msg.toByteArray())
      expect("messageReceived","Swift:"+msg)
    }
    chat.send(peer,key,chat.media.frame(ByteArray(170000){it.toByte()},"image/jpeg","test.jpg",null))
    withTimeout(30000) { while (!File("../media.ok").exists()) delay(100) }
    val g = chat.createGroup("Группа",listOf(peer))
    expect("groupMemberAdded")
    chat.sendGroup(g,"И ещё раз".toByteArray())
    expect("groupMessageReceived","Swift:И ещё раз")
    println("Swift <=> Kotlin OK")
  } finally {
    node.shutdown()
    reader.cancel()
    chat.close()
  }
}
