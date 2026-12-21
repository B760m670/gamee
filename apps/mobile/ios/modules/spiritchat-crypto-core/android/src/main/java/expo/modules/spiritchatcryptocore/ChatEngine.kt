package expo.modules.spiritchatcryptocore

import java.io.File
import java.util.UUID
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import uniffi.spiritchat_crypto_core_ffi.*
import uniffi.spiritchat_crypto_core_ffi.FfiP2pEvent as Event

private val CARD = "spiritchat-contact-card-v1".toByteArray()
private val CONTROL = "spiritchat-group-control-v1".toByteArray()
private val EMPTY = byteArrayOf()

internal fun JSONObject.section(key: String) =
  optJSONObject(key) ?: JSONObject().also { put(key, it) }
internal fun JSONObject.data(key: String) = getString(key).bytes64()

/**
 * One instance per identity. Serialize UI calls, the event pump and mailbox
 * completions on the same lock. Keep the outbox and the ratchet that produced
 * each pending ciphertext in one encrypted snapshot, committed before sending.
 */
internal class ChatEngine(
  private val node: FfiP2pNodeInterface,
  private val identity: FfiIdentity,
  private val agreement: FfiAgreementKey,
  initialKeys: FfiPrekeyStore,
  initial: ByteArray?,
  private val save: (ByteArray) -> Unit,
  private val direct: () -> Boolean,
  private val scope: CoroutineScope,
  directory: File,
  private val emit: (Payload) -> Unit
) {
  private val state = initial?.let { JSONObject(it.decodeToString()) } ?: JSONObject()
  private val sessions = state.section("peers")
  private val queues = state.section("queues")
  private val consent = state.section("consent")
  private val keys = if (state.has("prekeys")) FfiPrekeyStore.fromBytes(state.data("prekeys")) else initialKeys
  private val groups = Groups(identity, state.section("groups"), ::control, ::emitGroup, emit)
  val media = MediaTransfer(node, directory, emit)
  private val connected = mutableSetOf<String>()
  private val relays = mutableSetOf<String>()
  private enum class Phase { DIAL, CARD, DIRECT, MIX }
  private val active = mutableMapOf<String, Phase>()
  private val retries = mutableMapOf<String, Int>()
  private val backoff = mutableMapOf<String, Job>()
  private var exhausted = true
  private var lastBatch = 0L
  private var closed = false

  @Synchronized fun close() {
    closed = true
    backoff.values.forEach { it.cancel() }
    backoff.clear()
  }

  private fun persist() {
    check(!closed)
    save(state.toString().toByteArray())
  }

  private fun refill() {
    val now = System.nanoTime()
    if (!exhausted || (lastBatch != 0L && now - lastBatch < 30_000_000_000L)) return
    val batch = keys.liveContactCards(identity, agreement)
    state.put("prekeys", keys.toBytes().b64())
    persist()
    node.setSingleUseBlobs(CARD, batch)
    lastBatch = now
    exhausted = false
  }

  @Synchronized fun tick() {
    if (closed) return
    refill()
    retry()
    for (peer in sessions.keys()) {
      if (!blocked(peer)) node.retrieveFromMailbox(material(peer))
    }
  }

  @Synchronized fun retry() {
    if (!closed) queues.keys().asSequence().toList().forEach { attempt(it) }
  }

  @Synchronized fun stance(peer: String): String = consent.optString(peer, "none")
  @Synchronized fun stances() = consent.keys().asSequence().sorted().map {
    mapOf("peerId" to it, "stance" to stance(it))
  }.toList()

  @Synchronized fun setStance(peer: String, value: String) {
    require(value in setOf("none", "blocked", "restricted"))
    if (value == "none") consent.remove(peer) else consent.put(peer, value)
    if (blocked(peer)) {
      queues.remove(peer)
      backoff.remove(peer)?.cancel()
      retries.remove(peer)
      media.cancel(peer)
    }
    persist()
  }

  private fun blocked(peer: String) = stance(peer) == "blocked"
  private fun material(peer: String) = p2pMailboxSharedMaterial(
    identity.publicKeyBytes(), sessions.getJSONObject(peer).data("key")
  )

  @Synchronized fun send(peer: String, key: ByteArray, plaintext: ByteArray): String {
    require(!blocked(peer) && p2pPeerIdFromPublicKey(key) == peer) { "Проверьте ключ и статус контакта" }
    val item = JSONObject().put("key", key.b64()).put("text", plaintext.b64())
    return enqueue(peer, item)
  }

  private fun enqueue(peer: String, item: JSONObject): String {
    val id = UUID.randomUUID().toString()
    val queue = queues.optJSONArray(peer) ?: JSONArray().also { queues.put(peer, it) }
    queue.put(item.put("id", id))
    persist()
    attempt(peer)
    return id
  }

  private fun front(peer: String) = queues.optJSONArray(peer)?.optJSONObject(0)

  private fun failed(peer: String, reason: String) {
    active.remove(peer)
    val item = front(peer) ?: return
    if (!item.has("internal")) emit(event("messageFailed", "peerId" to peer,
      "localId" to item.getString("id"), "reason" to reason))
  }

  // A local discovery dial can race a targeted invitation. Give an incoming
  // connection priority, then retry with the authenticated destination.
  private fun failedDial(peer: String, reason: String) {
    if (active.remove(peer) != Phase.DIAL) return
    val current = front(peer) ?: return
    val n = retries[peer] ?: 0
    if (n >= 2 || !direct()) {
      retries.remove(peer)
      failed(peer, reason)
      return
    }
    retries[peer] = n + 1
    backoff[peer] = scope.launch {
      delay(if (n == 0) 1200L else 3500L)
      synchronized(this@ChatEngine) {
        if (backoff[peer] === coroutineContext[Job]) {
          backoff.remove(peer)
          if (current === front(peer)) attempt(peer)
        }
      }
    }
  }

  private fun finish(peer: String, transport: String) {
    retries.remove(peer)
    active.remove(peer)
    val item = front(peer)
    if (item != null) {
      val queue = queues.getJSONArray(peer)
      queue.remove(0)
      if (queue.length() == 0) queues.remove(peer)
      persist()
      if (!item.has("internal")) emit(event("messageSent", "peerId" to peer,
        "localId" to item.getString("id"), "transport" to transport))
    }
    attempt(peer)
  }

  private fun saveSession(peer: String, key: ByteArray, ratchet: FfiRatchet) {
    sessions.put(peer, JSONObject().put("key", key.b64()).put("state", ratchet.toBytes().b64()))
  }

  private fun prepare(peer: String, item: JSONObject, card: FfiContactCard?) {
    if (item.has("wire")) return
    val session = sessions.optJSONObject(peer)
    val key = item.data("key")
    val ratchet: FfiRatchet
    val prefix: ByteArray
    if (session == null) {
      require(card != null && card.identityPublicKeyBytes().contentEquals(key))
      val handshake = x3dhInitiate(identity, agreement, card)
      ratchet = FfiRatchet.initInitiator(handshake.sharedSecret, card.signedPrekeyPublicBytes())
      val initial = handshake.initialMessage
      require(initial.size <= 65535)
      prefix = byteArrayOf(0, (initial.size shr 8).toByte(), initial.size.toByte()) + initial
      item.put("first", true)
    } else {
      require(key.contentEquals(session.data("key")))
      ratchet = FfiRatchet.fromBytes(session.data("state"))
      prefix = byteArrayOf(1)
    }
    val aad = if (item.optBoolean("control")) CONTROL else EMPTY
    val wire = prefix + ratchet.encrypt(item.data("text"), aad)
    item.put("wire", wire.b64()).remove("text")
    saveSession(peer, key, ratchet)
    persist()
  }

  private fun attempt(peer: String, card: FfiContactCard? = null) {
    if (closed || blocked(peer) || active.containsKey(peer) || peer in backoff) return
    val item = front(peer) ?: return
    val first = item.optBoolean("first") || !sessions.has(peer)
    // A correspondent announcing itself as the only relay cannot act as
    // an independent mailbox for its own replies. A first-hop receipt in
    // that case leaves the reply stranded. Use direct delivery only with
    // explicit permission. Otherwise keep it queued for a distinct relay.
    val mix = !first && relays.any { it != peer && it in connected }
    try {
      when {
        !mix && !direct() -> failed(peer, if (first)
          "Первый контакт ждёт разрешения прямой доставки и подключения собеседника"
          else "Нет доступного mix-маршрута")
        !mix && peer !in connected -> {
          active[peer] = Phase.DIAL
          node.dial(peer, emptyList())
        }
        first && !item.has("wire") && card == null -> {
          active[peer] = Phase.CARD
          node.fetchBlob(peer, CARD)
        }
        else -> {
          prepare(peer, item, card)
          val bytes = item.data("wire")
          if (!mix) {
            active[peer] = Phase.DIRECT
            node.sendEnvelope(peer, bytes)
          } else {
            val shared = material(peer)
            active[peer] = Phase.MIX
            scope.launch {
              val result = runCatching { node.depositToMailboxConfirmFirstHop(shared, bytes) }
              synchronized(this@ChatEngine) {
                if (!closed && active[peer] == Phase.MIX) {
                  if (result.isSuccess) finish(peer, "mix")
                  else failed(peer, "Ретранслятор не подтвердил приём")
                }
              }
            }
          }
        }
      }
    } catch (e: Exception) {
      failed(peer, e.message ?: "Не удалось отправить сообщение")
    }
  }

  @Synchronized fun handle(e: Event) {
    if (closed) return
    when (e) {
      is Event.PeerConnected -> {
        connected.add(e.peerId)
        backoff.remove(e.peerId)?.cancel()
        retries.remove(e.peerId)
        if (active[e.peerId] == Phase.DIAL) active.remove(e.peerId)
        if (e.peerId in relays) retry() else attempt(e.peerId)
      }
      is Event.PeerDisconnected -> connected.remove(e.peerId)
      is Event.MixRelayDiscovered -> if (relays.add(e.peerId)) retry()
      is Event.DialFailed -> e.peerId?.let { if (active[it] == Phase.DIAL) failedDial(it, e.reason) }
      is Event.SingleUseBlobsExhausted -> if (e.id.contentEquals(CARD)) {
        exhausted = true
        refill()
      }
      is Event.BlobFetched -> if (e.id.contentEquals(CARD)) {
        if (active[e.peerId] == Phase.CARD) {
          active.remove(e.peerId)
          val card = runCatching { FfiContactCard.parse(e.bytes) }.getOrNull()
          if (card == null) failed(e.peerId, "Некорректная карточка контакта")
          else attempt(e.peerId, card)
        }
      } else if (!blocked(e.peerId)) media.chunk(e.peerId, e.id, e.bytes)
      is Event.BlobFetchFailed -> if (e.id.contentEquals(CARD)) {
        if (active[e.peerId] == Phase.CARD) failed(e.peerId, e.reason)
      } else media.chunk(e.peerId, e.id, null)
      is Event.EnvelopeDeliveryFailed -> if (active[e.toPeerId] == Phase.DIRECT) failed(e.toPeerId, e.reason)
      is Event.EnvelopeDelivered -> if (active[e.toPeerId] == Phase.DIRECT) finish(e.toPeerId, "direct")
      is Event.EnvelopeReceived -> if (!blocked(e.fromPeerId)) receive(e.fromPeerId, e.bytes)
      is Event.MailboxEnvelopeRetrieved -> receive(null, e.envelope)
      else -> Unit
    }
  }

  private fun receive(from: String?, wire: ByteArray) {
    if (wire.size < 2) return
    val body = wire.copyOfRange(1, wire.size)
    when (wire[0].toInt()) {
      0 -> {
        if (body.size < 3) return
        val end = 2 + ((body[0].toInt() and 255) shl 8) + (body[1].toInt() and 255)
        if (end >= body.size) return
        val answer = x3dhRespond(agreement, keys, body.copyOfRange(2, end))
        state.put("prekeys", keys.toBytes().b64())
        persist()
        val key = answer.initiatorIdentityBytes
        val peer = p2pPeerIdFromPublicKey(key)
        if ((from != null && peer != from) || blocked(peer)) return
        val ratchet = FfiRatchet.initResponder(answer.sharedSecret, keys.signedPrekeySecretBytes())
        val plain = ratchet.decrypt(body.copyOfRange(end, body.size), EMPTY)
        saveSession(peer, key, ratchet)
        persist()
        deliver(peer, key, plain)
      }
      1 -> {
        val candidates = if (from != null) listOf(from) else sessions.keys().asSequence().toList()
        for (peer in candidates) {
          if (blocked(peer)) continue
          val session = sessions.optJSONObject(peer) ?: continue
          for (aad in listOf(EMPTY, CONTROL)) {
            val ratchet = FfiRatchet.fromBytes(session.data("state"))
            val plain = runCatching { ratchet.decrypt(body, aad) }.getOrNull() ?: continue
            val key = session.data("key")
            saveSession(peer, key, ratchet)
            persist()
            if (aad === CONTROL) {
              groups.onControl(peer, plain)
              persist()
            } else deliver(peer, key, plain)
            return
          }
        }
      }
      2 -> {
        groups.receive(body)
        persist()
      }
    }
  }

  private fun deliver(peer: String, key: ByteArray, data: ByteArray) {
    if (media.accept(peer, null, data)) return
    emit(event("messageReceived", "peerId" to peer, "peerFingerprint" to identityFingerprintOfPublicKey(key),
      "peerPublicKeyBase64" to key.b64(), "plaintext" to data.decodeToString(), "at" to System.currentTimeMillis() / 1000.0))
  }

  private fun emitGroup(group: String, peer: String, data: ByteArray) {
    if (blocked(peer) || media.accept(peer, group, data)) return
    emit(event("groupMessageReceived", "groupId" to group, "senderPeerId" to peer,
      "plaintext" to data.decodeToString(), "at" to System.currentTimeMillis() / 1000.0))
  }

  private fun control(peer: String, data: ByteArray) {
    check(!blocked(peer) && sessions.has(peer)) { "Сначала обменяйтесь личными сообщениями" }
    enqueue(peer, JSONObject().put("internal", true).put("control", true)
      .put("key", sessions.getJSONObject(peer).getString("key")).put("text", data.b64()))
  }

  @Synchronized fun createGroup(name: String, peers: List<String>): String {
    require(peers.all { !blocked(it) && sessions.has(it) }) { "Сначала обменяйтесь личными сообщениями" }
    return groups.create(name, peers.distinct()).also { persist() }
  }

  @Synchronized fun member(group: String, peer: String, add: Boolean) {
    if (add) groups.invite(group, peer) else groups.remove(group, peer)
    persist()
  }

  @Synchronized fun sendGroup(id: String, text: ByteArray): String {
    val (peers, wire) = groups.message(id, text)
    val localId = UUID.randomUUID().toString()
    for (peer in peers) {
      if (blocked(peer)) continue
      enqueue(peer, JSONObject().put("internal", true).put("wire", wire.b64()))
    }
    persist()
    return localId
  }
}
