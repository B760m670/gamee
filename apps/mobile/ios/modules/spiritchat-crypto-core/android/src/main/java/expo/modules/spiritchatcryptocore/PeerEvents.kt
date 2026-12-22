@file:OptIn(kotlin.io.encoding.ExperimentalEncodingApi::class, kotlin.ExperimentalStdlibApi::class)

package expo.modules.spiritchatcryptocore

import java.io.File
import kotlin.io.encoding.Base64
import uniffi.spiritchat_crypto_core_ffi.*
import uniffi.spiritchat_crypto_core_ffi.FfiP2pEvent as Event

internal typealias Payload = Map<String, Any?>
internal fun event(type: String, vararg fields: Pair<String, Any?>): Payload =
  mapOf("type" to type, *fields)

internal fun ByteArray.b64() = Base64.encode(this)
internal fun String.bytes64() = Base64.decode(this)
internal fun String.contactKey(): ByteArray = bytes64().also {
  require(it.size == 32 && it.b64() == this) { "Некорректный ключ контакта" }
}

internal fun ByteArray.hex() = toHexString()
internal fun String.unhex(): ByteArray {
  require(isNotEmpty() && length <= 128)
  return hexToByteArray()
}

internal fun File.localUri() = "file://$absolutePath"
internal fun contactIdentity(key: ByteArray) = mapOf(
  "peerId" to p2pPeerIdFromPublicKey(key),
  "fingerprint" to identityFingerprintOfPublicKey(key)
)

internal fun Event.encode(identity: FfiIdentity, blobs: File): Payload = when (this) {
  is Event.ListeningOn -> event("listeningOn", "address" to address)
  is Event.ListenAddressExpired -> event("listenAddressExpired", "address" to address)
  is Event.PeerDiscoveredLocally -> event("peerDiscoveredLocally", "peerId" to peerId)
  is Event.PeerConnected -> event("peerConnected", "peerId" to peerId)
  is Event.PeerIdentified -> event("peerIdentified", "peerId" to peerId, "supportsChainSync" to supportsChainSync)
  is Event.PeerDisconnected -> event("peerDisconnected", "peerId" to peerId)
  is Event.DialFailed -> event("dialFailed", "peerId" to peerId, "reason" to reason)
  is Event.RelayReservationFailed -> event("relayReservationFailed", "reason" to reason)
  is Event.InternetSearch -> event("internetSearch", "username" to username, "stage" to stage)
  is Event.EnvelopeReceived -> event("envelopeReceived", "fromPeerId" to fromPeerId, "bytes" to bytes)
  is Event.EnvelopeDelivered -> event("envelopeDelivered", "toPeerId" to toPeerId)
  is Event.EnvelopeDeliveryFailed -> event("envelopeDeliveryFailed", "toPeerId" to toPeerId, "reason" to reason)
  is Event.PeerAddressesResolved -> event("peerAddressesResolved", "peerId" to peerId, "addresses" to addresses)
  is Event.PeerAddressResolutionFailed -> event("peerAddressResolutionFailed", "peerId" to peerId)
  is Event.AddressesAnnounced -> event("addressesAnnounced")
  is Event.AddressAnnouncementFailed -> event("addressAnnouncementFailed", "reason" to reason)
  is Event.SingleUseBlobsExhausted -> event("singleUseBlobsExhausted", "id" to id.hex())
  is Event.BlobFetched -> {
    if (id.contentEquals("spiritchat-avatar-pointer-v1".toByteArray()) && bytes.size <= 64) {
      event("blobFetched", "peerId" to peerId, "id" to id.hex(), "avatarPointer" to bytes.decodeToString(), "localPath" to "")
    } else {
      val file = File(blobs, id.hex())
      if (id.size == 32 && blobContentId(bytes).contentEquals(id) && runCatching { file.writeBytes(bytes) }.isSuccess) {
        event("blobFetched", "peerId" to peerId, "id" to id.hex(), "localPath" to file.localUri())
      } else {
        event("blobFetchFailed", "peerId" to peerId, "id" to id.hex(), "reason" to "Invalid or unwritable blob")
      }
    }
  }
  is Event.BlobFetchFailed -> event("blobFetchFailed", "peerId" to peerId, "id" to id.hex(), "reason" to reason)
  is Event.ContactCardAnnounced -> event("contactCardAnnounced")
  is Event.ContactCardAnnouncementFailed -> event("contactCardAnnouncementFailed", "reason" to reason)
  is Event.ContactCardResolved -> event("contactCardResolved", "ownerIdentityPublicKeyBase64" to ownerIdentityPublicKey.b64(), "card" to card)
  is Event.ContactCardResolutionFailed -> event("contactCardResolutionFailed", "ownerIdentityPublicKeyBase64" to ownerIdentityPublicKey.b64())
  is Event.AvatarPointerAnnounced -> event("avatarPointerAnnounced")
  is Event.AvatarPointerAnnouncementFailed -> event("avatarPointerAnnouncementFailed", "reason" to reason)
  is Event.AvatarPointerResolved -> event("avatarPointerResolved", "peerId" to peerId, "avatarContentId" to avatarContentId)
  is Event.AvatarPointerResolutionFailed -> event("avatarPointerResolutionFailed", "peerId" to peerId)
  is Event.RecoveryBackupAnnounced -> event("recoveryBackupAnnounced")
  is Event.RecoveryBackupAnnouncementFailed -> event("recoveryBackupAnnouncementFailed", "reason" to reason)
  is Event.RecoveryBackupResolved -> runCatching {
    require(identity.publicKeyBytes().contentEquals(ownerIdentityPublicKey))
    val json = recoveryBackupDecrypt(identity.secretBytes(), backup).decodeToString(throwOnInvalidSequence = true)
    event("recoveryBackupRestored", "json" to json)
  }.getOrElse { event("recoveryBackupResolutionFailed") }
  is Event.RecoveryBackupResolutionFailed -> event("recoveryBackupResolutionFailed", "ownerIdentityPublicKeyBase64" to ownerIdentityPublicKey.b64())
  is Event.UsernameResolved -> {
    val key = claim.takeIf { it.size == 96 }?.copyOfRange(0, 32)
    if (key != null && identityVerify(key, username.trim().lowercase().toByteArray(), claim.copyOfRange(32, 96))) {
      event("usernameResolved", "username" to username, "publicKeyBase64" to key.b64()) + contactIdentity(key)
    } else event("usernameClaimInvalid", "username" to username)
  }
  is Event.UsernameResolutionFailed -> event("usernameResolutionFailed", "username" to username)
  is Event.UsernameAnnounced -> event("usernameAnnounced", "username" to username)
  is Event.UsernameAnnouncementFailed -> event("usernameAnnouncementFailed", "username" to username, "reason" to reason)
  is Event.ChainTipChanged -> event("chainTipChanged", "height" to height.toDouble(), "hash" to hash)
  is Event.UsernameClaimResult -> event("usernameClaimResult", "username" to username, "queued" to queued)
  is Event.LedgerSubmissionRejected -> event("ledgerSubmissionRejected", "reason" to reason)
  is Event.UsernameOwnerResolved -> event("usernameOwnerResolved", "username" to username,
    "ownerPublicKeyBase64" to ownerPublicKey.b64(), "claimedAtHeight" to claimedAtHeight.toDouble()) +
    contactIdentity(ownerPublicKey)
  is Event.UsernameOwnerNotFound -> event("usernameOwnerNotFound", "username" to username)
  is Event.ChainSyncCompleted -> event("chainSyncCompleted", "peerId" to peerId, "height" to height.toDouble())
  is Event.ChainSyncFailed -> event("chainSyncFailed", "peerId" to peerId, "reason" to reason)
  is Event.NewBlockMined -> event("newBlockMined", "height" to height.toDouble())
  is Event.MixPacketArrived -> event("mixPacketArrived", "payload" to payload)
  is Event.MixForwardFailed -> event("mixForwardFailed", "reason" to reason)
  is Event.MixRelayDiscovered -> event("mixRelayDiscovered", "peerId" to peerId)
  is Event.PublicRelayAnnounced -> event("publicRelayAnnounced")
  is Event.PublicRelayAnnouncementFailed -> event("publicRelayAnnouncementFailed", "reason" to reason)
  is Event.PublicRelayDiscovered -> event("publicRelayDiscovered", "peerId" to peerId)
  is Event.MailboxDepositStored -> event("mailboxDepositStored")
  is Event.MailboxEnvelopeRetrieved -> event("mailboxEnvelopeRetrieved", "envelope" to envelope)
}
