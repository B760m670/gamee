package expo.modules.spiritchatcryptocore

import android.Manifest.permission.RECORD_AUDIO
import android.content.pm.PackageManager
import android.net.Uri
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import uniffi.spiritchat_crypto_core_ffi.*

class SpiritchatCryptoCoreModule : Module() {
  private val context get() = appContext.reactContext ?: throw Exceptions.AppContextLost()
  private val secrets by lazy { SecretStore(context) }
  private val sessions by lazy { AndroidSessions(context, secrets) { name, data -> sendEvent(name, data) } }
  private val mediaFiles by lazy { ChatMediaFiles(context) }
  private val voice by lazy { VoiceNotes(context) }
  private val active get() = checkNotNull(sessions.active()) { sessions.error() ?: "Узел не запущен" }
  private val node get() = active.node
  private val chat get() = active.chat

  private fun hasMic() = context.checkSelfPermission(RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

  private fun readFile(value: String): ByteArray {
    val uri = Uri.parse(value)
    require(uri.scheme == "file" || uri.scheme == "content")
    val stream = requireNotNull(context.contentResolver.openInputStream(uri))
    return stream.use { it.readBytes() }
  }

  private fun blob(id: String): File {
    require(id.unhex().size == 32)
    return File(active.blobs, id.lowercase())
  }

  override fun definition() = ModuleDefinition {
    Name("SpiritchatCryptoCore")
    Events("onP2pEvent", "onChatEvent")
    OnCreate {
      IdentitySession.attach(secrets)
      sessions.start()
      sessions.foreground(appContext.currentActivity?.hasWindowFocus() == true)
    }
    OnActivityEntersForeground { sessions.foreground(true) }
    OnActivityEntersBackground {
      voice.stop(true)
      sessions.foreground(false)
    }
    OnDestroy {
      voice.stop(true)
      sessions.close()
    }

    Function("hasIdentity") { IdentitySession.hasStoredIdentity() }
    Function("generateRecoveryPhrase") { FfiRecoveryPhrase.generate().words() }
    Function("setIdentityFromWords") { words: String -> sessions.begin(words) }
    Function("recoveryPhraseWords") { IdentitySession.storedRecoveryPhraseWords() }
    Function("fingerprint") { IdentitySession.require().identity.fingerprint() }
    Function("publicKeyBase64") { IdentitySession.require().identity.publicKeyBytes().b64() }
    Function("contactIdentity") { key: String -> contactIdentity(key.contactKey()) }
    Function("accountSlots") {
      IdentitySession.occupiedSlots().mapNotNull { slot ->
        IdentitySession.peekFingerprint(slot)?.let { mapOf("slot" to slot, "fingerprint" to it) }
      }
    }
    Function("activeAccountSlot") { IdentitySession.activeSlot }
    Function("switchAccount") { slot: Int -> sessions.switch(slot) }
    Function("signOut") { sessions.remove(IdentitySession.activeSlot) }
    Function("removeAccount") { slot: Int -> sessions.remove(slot) }

    Function("p2pLocalPeerId") { active.peer }
    Function("p2pIsReady") { sessions.active() != null }
    Function("p2pLastStartupErrorDescription") { sessions.error() }
    Function("p2pListenAddresses") { active.addresses.toList() }
    Function("p2pVolunteerStatus") { peer: String ->
      val session = active
      require(session.peer == peer)
      val status = session.node.volunteerStatus()
      mapOf<String, Any>("requested" to status.requested, "enabled" to status.enabled,
        "reservations" to status.reservations.toInt(), "circuits" to status.circuits.toInt(),
        "accepted" to status.accepted.toInt())
    }
    Function("p2pSetVolunteerRelay") { peer: String, enabled: Boolean ->
      val session = active
      require(session.peer == peer)
      session.node.setVolunteerRelay(enabled)
    }
    Function("p2pBootstrapPeers") { peer: String ->
      val session = active
      require(session.peer == peer)
      session.node.bootstrapPeers()
    }
    Function("p2pSetBootstrapPeers") { peer: String, addresses: List<String> ->
      val session = active
      require(session.peer == peer)
      session.node.setBootstrapPeers(addresses)
    }
    Function("p2pLinkEnabled") { peer: String ->
      val session = active
      require(session.peer == peer)
      session.linkEnabled
    }
    Function("p2pSetLinkEnabled") { peer: String, enabled: Boolean ->
      val session = active
      require(session.peer == peer && (!enabled || session.internet))
      session.linkEnabled = enabled
    }
    Function("p2pLinkExchange") { peer: String, response: String, stop: Boolean ->
      val session = active
      require(session.peer == peer && (stop || (session.internet && session.linkEnabled)))
      session.node.linkExchange(response, stop)
    }
    Function("p2pSetPublicDirectory") { peer: String, text: String ->
      val session = active
      require(session.peer == peer && session.internet)
      session.node.setPublicDirectory(text).toInt()
    }
    Function("p2pInternetEnabled") { active.internet }
    Function("p2pConfigureInternet") { peer: String, enabled: Boolean, name: String ->
      val session = active
      require(session.peer == peer)
      session.configure(enabled, name)
    }
    Function("p2pFindInternetUsername") { peer: String, name: String ->
      val session = active
      require(session.peer == peer && session.internet)
      session.node.findInternetUsername(name)
    }
    Function("p2pDial") { peer: String, addresses: List<String> -> node.dial(peer, addresses) }
    Function("p2pResolvePeerAddresses") { peer: String -> node.resolvePeerAddresses(peer) }
    Function("p2pAnnounceAddresses") { addresses: List<String> -> node.announceAddresses(addresses) }
    Function("p2pSendEnvelope") { peer: String, data: ByteArray -> node.sendEnvelope(peer, data) }
    Function("p2pReserveRelaySlot") { address: String -> node.reserveRelaySlot(address) }
    Function("p2pAnnounceUsername") { name: String ->
      val session = active
      val signature = session.identity.sign(name.trim().lowercase().toByteArray())
      session.node.announceUsername(name, session.identity.publicKeyBytes() + signature)
    }
    Function("p2pResolveUsername") { name: String -> node.resolveUsername(name) }
    Function("p2pFetchBlob") { peer: String, id: String -> node.fetchBlob(peer, id.unhex()) }
    Function("p2pSetLocalBlobRaw") { id: String, data: ByteArray -> node.setLocalBlob(id.unhex(), data) }
    Function("p2pAnnounceAvatarPointer") { id: ByteArray -> node.announceAvatarPointer(id) }
    Function("p2pResolveAvatarPointer") { peer: String -> node.resolveAvatarPointer(peer) }
    Function("p2pRequestChainSync") { peer: String -> node.requestChainSync(peer) }
    Function("p2pQueryChainTip") { node.queryChainTip() }
    Function("p2pQueryUsernameOwner") { name: String -> node.queryUsernameOwner(name) }
    Function("p2pSubmitUsernameClaim") { tx: ByteArray -> node.submitUsernameClaim(tx) }
    Function("p2pSubmitMinedBlock") { block: ByteArray -> node.submitMinedBlock(block) }
    Function("ledgerBuildUsernameClaim") { name: String, height: Double, hash: ByteArray, nonce: ByteArray ->
      ledgerBuildUsernameClaim(active.identity, name, height.toULong(), hash, nonce)
    }
    Function("p2pStartMining") { key: String -> node.startMining(key.contactKey()) }
    Function("p2pStopMining") { node.stopMining() }
    Function("allowsDirectDelivery") { sessions.direct }
    Function("setAllowsDirectDelivery") { enabled: Boolean -> sessions.direct = enabled }
    Function("mixRelayParticipationEnabled") { sessions.mix }
    Function("setMixRelayParticipationEnabled") { enabled: Boolean -> sessions.mix = enabled }
    Function("mixDummyTrafficBytesPerHourEstimate") { p2pEstimatedMixDummyTrafficBytesPerHour().toDouble() }

    Function("blobSaveFromFile") { uri: String ->
      val bytes = readFile(uri)
      val id = blobContentId(bytes)
      blob(id.hex()).writeBytes(bytes)
      node.setLocalBlob(id, bytes)
      id.hex()
    }
    Function("blobLocalPath") { id: String -> blob(id).takeIf { it.isFile }?.localUri() }
    Function("blobClear") { id: String ->
      node.clearLocalBlob(id.unhex())
      blob(id).delete()
      Unit
    }
    Function("blobReserve") { id: String ->
      val file = blob(id)
      if (!file.isFile) false else {
        node.setLocalBlob(id.unhex(), file.readBytes())
        true
      }
    }

    Function("chatSendMessage") { peer: String, key: String, text: String ->
      chat.send(peer, key.contactKey(), text.toByteArray())
    }
    Function("chatMediaPath") { path: String -> mediaFiles.resolve(path)?.localUri() }
    Function("chatRemoveMedia") { path: String ->
      mediaFiles.resolve(path, allowCache = false)?.delete()
      Unit
    }
    AsyncFunction("chatSaveMedia") { path: String, mime: String, gallery: Boolean, promise: Promise ->
      mediaFiles.save(appContext.currentActivity, path, mime, gallery, promise)
    }
    OnActivityResult { _, (code, result, data) -> mediaFiles.result(code, result, data?.data) }
    Function("chatSendMedia") { peer: String, key: String, uri: String, mime: String, name: String?, ms: Int? ->
      val engine = chat
      engine.media.send(readFile(uri), mime, name, ms) { engine.send(peer, key.contactKey(), it) }
    }
    Function("chatCreateGroup") { name: String, members: List<String> -> chat.createGroup(name, members) }
    Function("chatSendGroupMessage") { id: String, text: String -> chat.sendGroup(id, text.toByteArray()) }
    Function("chatSendGroupMedia") { id: String, uri: String, mime: String, name: String?, ms: Int? ->
      val engine = chat
      engine.media.send(readFile(uri), mime, name, ms) { engine.sendGroup(id, it) }
    }
    Function("chatAddGroupMember") { id: String, peer: String -> chat.member(id, peer, true) }
    Function("chatRemoveGroupMember") { id: String, peer: String -> chat.member(id, peer, false) }
    Function("chatSetConsent") { peer: String, stance: String -> chat.setStance(peer, stance) }
    Function("chatConsentFor") { peer: String -> chat.stance(peer) }
    Function("chatConsentList") { chat.stances() }
    Function("recoveryBackupPublish") { json: String ->
      val session = active
      val backup = recoveryBackupEncrypt(session.identity.secretBytes(), json.toByteArray())
      session.node.announceRecoveryBackup(session.identity.publicKeyBytes(), backup)
    }
    Function("recoveryBackupRequest") {
      val session = active
      session.node.resolveRecoveryBackup(session.identity.publicKeyBytes())
    }
    Function("hasMicrophonePermission") { hasMic() }
    AsyncFunction("requestMicrophonePermission") { promise: Promise ->
      val manager = appContext.permissions
      if (manager == null || hasMic()) promise.resolve(hasMic())
      else manager.askForPermissions({ promise.resolve(hasMic()) }, RECORD_AUDIO)
    }
    Function("voiceRecordingStart") { check(hasMic()); voice.start() }
    Function("voiceRecordingStop") { voice.stop() }
    Function("voiceRecordingCancel") { voice.stop(true); Unit }
  }
}
