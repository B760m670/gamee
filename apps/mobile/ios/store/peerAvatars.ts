import { create } from 'zustand'
import {
  p2pAnnounceAvatarPointer,
  p2pFetchBlob,
  p2pResolveAvatarPointer,
  p2pSetLocalBlobRaw,
  type P2pEvent,
} from '../modules/spiritchat-crypto-core'

function asciiToHex(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; i++) out += text.charCodeAt(i).toString(16).padStart(2, '0')
  return out
}

function asciiToBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

function bytesToAscii(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i])
  return out
}

/**
 * The fixed, non-content-addressed blob id every SpiritChat node serves its
 * own current avatar's content id under, as plain UTF-8 text (or empty
 * bytes if it has no avatar right now) — a peer fetches this first, then
 * fetches the real, content-addressed avatar blob under whatever id it
 * names. Two hops instead of one because the *pointer* has to live at a
 * fixed, guessable id (there's nothing else to look it up by, unlike a real
 * avatar image which is addressed by its own hash) — this keeps the actual
 * image bytes properly content-addressed, so two different peers' avatars
 * can never collide in this device's local blob cache.
 */
const AVATAR_POINTER_BLOB_ID = asciiToHex('spiritchat-avatar-pointer-v1')

interface PeerAvatarState {
  /** peerId -> resolved local file path, once the real avatar blob (not just its pointer) has been fetched. */
  localPaths: Record<string, string>
}

export const usePeerAvatarStore = create<PeerAvatarState>(() => ({ localPaths: {} }))

type FetchState = {
  readers: number
  attempts: number
  contentId?: string
  viaDht?: boolean
  timer?: ReturnType<typeof setTimeout>
}

const visible = new Map<string, FetchState>()

/**
 * Publishes (or clears) this device's own avatar pointer so peers can find
 * its current avatar — call at bootstrap and every time the avatar
 * changes (see store/profile.ts). Publishes both ways: the existing
 * fixed-id local blob (fetchable only while this device is online) and,
 * since the DHT-published contact-card fix, also a DHT record under this
 * device's own peer id, so the pointer itself (not the avatar bytes,
 * which still need a live connection either way) is discoverable even
 * while this device is currently offline.
 */
export function publishOwnAvatarPointer(avatarId: string | null) {
  const bytes = asciiToBytes(avatarId ?? '')
  try {
    p2pSetLocalBlobRaw(AVATAR_POINTER_BLOB_ID, bytes)
  } catch {
    // P2P isn't up yet — profile.ts's own P2P-ready retry loop re-bootstraps
    // and calls this again once it is.
  }
  try {
    p2pAnnounceAvatarPointer(bytes)
  } catch {
    // Same as above — profile.ts's periodic re-announce sweep retries.
  }
}

function start(peerId: string, job: FetchState) {
  clearTimeout(job.timer)
  job.attempts++
  job.contentId = undefined
  job.viaDht = false
  // Native requests may have no reply while the peer is still being dialled.
  // Limit retries to visible avatars, and wake them immediately on connect.
  if (job.attempts <= 3) {
    job.timer = setTimeout(() => start(peerId, job), [3000, 7000, 15000][job.attempts - 1])
  }
  try { p2pFetchBlob(peerId, AVATAR_POINTER_BLOB_ID) } catch { /* node starting */ }
}

export function requestPeerAvatar(peerId: string) {
  if (!peerId) return
  const job = visible.get(peerId) ?? { readers: 0, attempts: 0 }
  visible.set(peerId, job)
  if (++job.readers === 1) start(peerId, job)
  return () => {
    if (--job.readers === 0) {
      clearTimeout(job.timer)
      visible.delete(peerId)
    }
  }
}

function fetchContent(peerId: string, job: FetchState, id?: string) {
  if (id === '') {
    job.contentId = undefined
    clearTimeout(job.timer)
    usePeerAvatarStore.setState(state => {
      const localPaths = { ...state.localPaths }
      delete localPaths[peerId]
      return { localPaths }
    })
    return
  }
  if (!id || !/^[0-9a-f]{64}$/.test(id) || job.contentId === id) return
  job.contentId = id
  try { p2pFetchBlob(peerId, id) } catch { job.contentId = undefined }
}

export function handlePeerAvatarEvent(event: P2pEvent) {
  if (!('peerId' in event) || !event.peerId) return
  const job = visible.get(event.peerId)
  if (!job) return
  const peerId = event.peerId
  if (event.type === 'peerConnected') {
    job.attempts = 0
    start(peerId, job)
  } else if (event.type === 'blobFetched') {
    if (event.id === AVATAR_POINTER_BLOB_ID) {
      job.viaDht = false
      fetchContent(peerId, job, event.avatarPointer)
    } else if (job.contentId === event.id && event.localPath) {
      clearTimeout(job.timer)
      usePeerAvatarStore.setState(state => ({ localPaths: { ...state.localPaths, [peerId]: event.localPath } }))
    }
  } else if (event.type === 'blobFetchFailed' && event.id === AVATAR_POINTER_BLOB_ID && !job.contentId && !job.viaDht) {
    job.viaDht = true
    try { p2pResolveAvatarPointer(peerId) } catch { job.viaDht = false }
  } else if (event.type === 'avatarPointerResolved' && job.viaDht) {
    job.viaDht = false
    if (!job.contentId && event.avatarContentId.length === 64) fetchContent(peerId, job, bytesToAscii(event.avatarContentId))
  }
}
