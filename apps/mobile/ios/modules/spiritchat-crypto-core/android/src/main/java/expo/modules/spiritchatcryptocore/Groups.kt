package expo.modules.spiritchatcryptocore

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.security.SecureRandom
import org.json.JSONObject
import uniffi.spiritchat_crypto_core_ffi.*

/** MLS groups use the same 16-byte group IDs and ratchet-authenticated
 * control frames (5..8) as iOS. Only accept key packages we solicited. */
internal class Groups(
  private val identity: FfiIdentity,
  private val groups: JSONObject,
  private val control: (String, ByteArray) -> Unit,
  private val deliver: (String, String, ByteArray) -> Unit,
  private val emit: (Payload) -> Unit
) {
  private val me = p2pPeerIdFromPublicKey(identity.publicKeyBytes())
  private val pending = groups.section("joining")

  private fun group(id: String) = FfiMlsGroup.fromBytes(groups.getJSONObject(id).data("state"))
  private fun save(id: String, group: FfiMlsGroup) {
    groups.section(id).put("state", group.toBytes().b64())
  }

  private fun FfiMlsGroup.members() = roster().filter { it.isNotEmpty() }
    .map(::p2pPeerIdFromPublicKey).filter { it != me }

  fun create(name: String, peers: List<String>): String {
    val id = ByteArray(16).also { SecureRandom().nextBytes(it) }
    require(peers.isNotEmpty() && peers.size < 255 && me !in peers && name.toByteArray().size <= 255)
    val hex = id.hex()
    groups.section(hex).put("name", name)
    save(hex, FfiMlsGroup.create(id, identity.secretBytes()))
    peers.forEach { invite(hex, it) }
    return hex
  }

  fun invite(id: String, peer: String) {
    val record = groups.getJSONObject(id)
    val members = group(id).members()
    require(peer !in members && peer != me && members.size < 254)
    val frame = ByteArrayOutputStream()
    fun field(value: String) {
      val bytes = value.toByteArray()
      require(bytes.size <= 255)
      frame.write(bytes.size)
      frame.write(bytes)
    }
    frame.write(5)
    frame.write(id.unhex())
    field(record.getString("name"))
    val roster = members + peer + me
    frame.write(roster.size)
    roster.forEach(::field)
    record.section("invited").put(peer, true)
    control(peer, frame.toByteArray())
  }

  fun remove(id: String, peer: String) {
    val group = group(id)
    val index = group.roster().indexOfFirst { it.isNotEmpty() && p2pPeerIdFromPublicKey(it) == peer }
    require(index >= 0 && peer != me)
    val result = group.commit(emptyList(), listOf(index.toUInt()))
    save(id, group)
    group.members().forEach { control(it, byteArrayOf(8) + id.unhex() + result.commitBytes) }
    changed(id, peer, false)
  }

  private fun changed(id: String, peer: String, added: Boolean) =
    emit(event(if (added) "groupMemberAdded" else "groupMemberRemoved", "groupId" to id, "memberPeerId" to peer))

  fun onControl(peer: String, payload: ByteArray) {
    if (payload.size < 18) return
    val rawId = payload.copyOfRange(1, 17)
    val id = rawId.hex()
    val data = payload.copyOfRange(17, payload.size)
    when (payload[0].toInt()) {
      5 -> {
        if (groups.has(id) || pending.has(id)) return
        val input = DataInputStream(ByteArrayInputStream(data))
        fun field() = ByteArray(input.readUnsignedByte()).also { input.readFully(it) }.decodeToString()
        val name = field()
        val members = List(input.readUnsignedByte()) { field() }
        require(me in members && peer in members && input.available() == 0)
        val leaf = mlsGenerateLeafKey()
        pending.put(id, JSONObject().put("name", name).put("peer", peer).put("secret", leaf.secret.b64()))
        control(peer, byteArrayOf(6) + rawId + mlsKeyPackage(identity.secretBytes(), leaf.publicKey))
      }
      6 -> {
        val invited = groups.getJSONObject(id).section("invited")
        if (!invited.has(peer)) return
        val group = group(id)
        val output = group.commit(listOf(data), emptyList())
        val welcome = output.welcomes.single()
        require(p2pPeerIdFromPublicKey(welcome.memberIdentity) == peer)
        invited.remove(peer)
        save(id, group)
        control(peer, byteArrayOf(7) + rawId + welcome.welcomeBytes)
        group.members().filter { it != peer }.forEach {
          control(it, byteArrayOf(8) + rawId + output.commitBytes)
        }
        changed(id, peer, true)
      }
      7 -> {
        val join = pending.optJSONObject(id) ?: return
        if (groups.has(id) || peer != join.getString("peer")) return
        val group = FfiMlsGroup.join(data, identity.secretBytes(), join.data("secret"))
        require(group.groupId().contentEquals(rawId) && peer in group.members())
        val name = join.getString("name")
        save(id, group)
        groups.getJSONObject(id).put("name", name)
        pending.remove(id)
        emit(event("groupInvited", "groupId" to id, "name" to name, "members" to group.members()))
      }
      8 -> {
        val group = group(id)
        val before = group.members().toSet()
        require(peer in before)
        group.processCommit(data)
        save(id, group)
        val after = group.members().toSet()
        (after - before).forEach { changed(id, it, true) }
        (before - after).forEach { changed(id, it, false) }
      }
    }
  }

  fun message(id: String, text: ByteArray): Pair<List<String>, ByteArray> {
    val group = group(id)
    val peers = group.members()
    require(peers.isNotEmpty()) { "Дождитесь подключения участников" }
    val wire = byteArrayOf(2) + id.unhex() + group.encryptMessage(text)
    save(id, group)
    return peers to wire
  }

  fun receive(body: ByteArray) {
    if (body.size <= 16) return
    val id = body.copyOfRange(0, 16).hex()
    val group = group(id)
    val message = group.decryptMessage(body.copyOfRange(16, body.size))
    val sender = p2pPeerIdFromPublicKey(group.roster()[message.senderLeaf.toInt()])
    save(id, group)
    deliver(id, sender, message.plaintext)
  }
}
