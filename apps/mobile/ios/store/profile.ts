import { create } from 'zustand'
import AsyncStorage from '@react-native-async-storage/async-storage'
import {
  hasIdentity,
  fingerprint as cryptoCoreFingerprint,
  publicKeyBase64,
  p2pLocalPeerId,
  p2pLastStartupErrorDescription,
  blobSaveFromFile,
  blobLocalPath,
  blobClear,
  blobReserve,
  queryLedgerUsernameOwner,
  submitLedgerUsernameClaim,
  signOut as nativeSignOut,
  accountSlots as nativeAccountSlots,
  activeAccountSlot,
  switchAccount as nativeSwitchAccount,
  removeAccount as nativeRemoveAccount,
  recoveryBackupPublish,
  recoveryBackupRequest,
  type AccountSlot,
  type P2pEvent,
} from '../modules/spiritchat-crypto-core'
import { publishOwnAvatarPointer } from './peerAvatars'
import { useContactsStore, type Contact } from './contacts'

// Namespaced by fingerprint rather than fixed keys: this device's Keychain
// identity is recoverable via its phrase, so signing out and restoring the
// *same* identity later should bring these local labels back with it, not
// wipe them the way a genuinely different identity's data must never leak
// into. Namespacing gets both for free — a different identity simply reads
// under a different, empty namespace — without `signOut` needing to
// actively delete anything (see `signOut`'s own doc comment below).
export const displayNameKey = (fingerprint: string) => `profile.${fingerprint}.displayName`
const bioKey         = (fingerprint: string) => `profile.${fingerprint}.bio`
const avatarIdKey    = (fingerprint: string) => `profile.${fingerprint}.avatarId`
const usernameKey    = (fingerprint: string) => `profile.${fingerprint}.username`

// There is no account server: this device's identity is the Keychain-backed
// key pair from IdentitySession (see the native module), not a row in a
// database. `fingerprint`/`publicKey`/`peerId` are derived from it and never
// change; `displayName`/`bio` are just local labels, persisted on-device so
// they survive restarts without needing anywhere to validate or look them up.
//
// The avatar works the same way, just with a bigger payload: `avatarId` is
// the image's content hash (see blob.rs), persisted so this device knows
// which blob is "current"; the bytes themselves live in BlobStore.swift and
// are (re-)registered with the P2P node via `blobReserve` on every launch,
// since the Rust node keeps nothing on disk between runs. A contact fetches
// it directly from this device the same way `blobSaveFromFile` registered
// it in the first place — there is no upload step.
//
// `username` is the odd one out: it's the one piece of profile data that
// *is* published somewhere else — the phone-run `@username` ledger (see
// spiritchat-ledger-core), a small purpose-built proof-of-work chain, not a
// server — so unlike a display name, a stranger with no prior connection
// can look someone up by it, and (once a claim is mined and confirmed) it's
// guaranteed to be unique, not just advisory the way the old DHT-based
// claims were. Optional, since nothing else in this app depends on having
// one. This store only ever persists an *already-confirmed-or-submitted*
// username locally (`persistUsername`) — the multi-stage submit/confirm
// flow itself lives in app/settings/username.tsx, since it needs to show
// fine-grained progress a single store action couldn't expose.
interface ProfileState {
  isReady:         boolean
  fingerprint:     string
  publicKey:       string
  peerId:          string
  /**
   * The underlying reason the P2P/ledger node hasn't started, if it
   * hasn't — surfaced from `p2pLastStartupErrorDescription()` (see its own
   * doc comment) so this is visible in the UI without a device console.
   * `null` once P2P comes up; identity/profile data is usable regardless,
   * since a P2P failure no longer blocks onboarding (see `bootstrap`).
   */
  p2pStartupError: string | null
  displayName:     string
  bio:             string
  avatarId:        string | null
  avatarLocalPath: string | null
  username:        string | null
  /** Every account registered on this device (up to 3) — for the account switcher. */
  accounts:        AccountSlot[]
  /** Which entry in `accounts` this store's other fields currently reflect. */
  activeSlot:      number

  bootstrap:          () => Promise<void>
  setDisplayName:     (name: string) => Promise<void>
  setBio:             (bio: string) => Promise<void>
  setAvatarFromFile:  (fileUri: string) => Promise<void>
  clearAvatar:        () => Promise<void>
  persistUsername:    (username: string) => Promise<void>
  signOut:            () => Promise<void>
  /** Instant — no recovery phrase needed for a slot already on this device. */
  switchAccount:      (slot: number) => Promise<void>
  /** Permanent — the only way back into `slot` afterward is its own recovery phrase. */
  removeAccount:      (slot: number) => Promise<void>
}

/** How often to retry reading `peerId` while P2P hasn't come up yet. */
const P2P_RETRY_INTERVAL_MS = 1000
/** Give up updating the store after this many retries — P2P keeps trying
 * to start in the background regardless (see P2pSession.swift); this just
 * bounds how long `bootstrap` itself keeps polling for a first success. */
const P2P_RETRY_ATTEMPTS = 30

/** How often to re-publish this device's avatar pointer into the DHT so
 * the record doesn't expire while the app stays open across a long
 * session — mirrors the same "DHT records expire, re-announce
 * periodically" reasoning already applied to contact cards/addresses. */
const AVATAR_POINTER_REANNOUNCE_INTERVAL_MS = 30 * 60 * 1000

/** Started once, after this store's first successful bootstrap — not
 * per-account, since the interval callback reads whichever account is
 * currently active via `get()` at fire time (see the module doc comment
 * on `switchAccount`/`signOut` for why that's safe without restarting
 * this timer on every account change). */
let avatarPointerReannounceStarted = false
function ensureAvatarPointerReannounceStarted(get: () => ProfileState) {
  if (avatarPointerReannounceStarted) return
  avatarPointerReannounceStarted = true
  setInterval(() => {
    if (get().isReady) {
      publishOwnAvatarPointer(get().avatarId)
      // The recovery backup is a DHT record too, with the same expiry —
      // ride the same re-announce cadence.
      scheduleRecoveryBackupPublish()
    }
  }, AVATAR_POINTER_REANNOUNCE_INTERVAL_MS)
}

// --- Recovery backup ------------------------------------------------------
//
// Everything an account would otherwise lose on a fresh install (except
// what forward secrecy forbids backing up — see crypto-core's backup.rs):
// display name, bio, @username, saved contacts. Serialized, encrypted
// natively under a key derived from the recovery phrase's own seed, and
// published into the public DHT. A fresh install that restores the phrase
// pulls it back — from the network, not from any server.

/** Collapses bursts of changes into one publish. */
let backupPublishTimer: ReturnType<typeof setTimeout> | null = null
export function scheduleRecoveryBackupPublish() {
  if (backupPublishTimer) clearTimeout(backupPublishTimer)
  backupPublishTimer = setTimeout(() => {
    backupPublishTimer = null
    const profile = useProfileStore.getState()
    if (!profile.isReady) return
    const contacts = Object.values(useContactsStore.getState().contacts)
    // Nothing worth publishing yet — an empty snapshot would only
    // overwrite a real one this identity published from a previous
    // install (exactly the record a restore is about to need).
    if (!profile.displayName && !profile.bio && !profile.username && contacts.length === 0) return
    const snapshot = {
      v: 1,
      displayName: profile.displayName,
      bio: profile.bio,
      username: profile.username,
      contacts,
    }
    try {
      recoveryBackupPublish(JSON.stringify(snapshot))
    } catch {
      // P2P not up right now — the periodic re-announce retries.
    }
  }, 3000)
}

/** How many times, and how often, a fresh install re-asks the DHT for its
 * backup — a single ask right after the first connection can miss simply
 * because the DHT walk hasn't warmed up yet. Stops early the moment any
 * profile data exists (restored or user-entered). */
const RESTORE_ATTEMPTS = 5
const RESTORE_RETRY_MS = 15_000
function requestRestoreFromNetwork(get: () => ProfileState, attempt = 0) {
  const profile = get()
  const hasAnythingAlready =
    !!profile.displayName || !!profile.username || Object.keys(useContactsStore.getState().contacts).length > 0
  if (hasAnythingAlready || attempt >= RESTORE_ATTEMPTS) return
  try {
    recoveryBackupRequest()
  } catch {
    // P2P not up yet — the retry below covers it.
  }
  setTimeout(() => requestRestoreFromNetwork(get, attempt + 1), RESTORE_RETRY_MS)
}

/**
 * Applies a decrypted backup snapshot — called from app/_layout.tsx's
 * P2P event listener on `recoveryBackupRestored`. Only ever fills what's
 * locally empty: anything the user already set on this install wins over
 * the network copy.
 */
export function handleRecoveryBackupEvent(event: P2pEvent) {
  if (event.type !== 'recoveryBackupRestored') return
  let snapshot: { displayName?: string; bio?: string; username?: string | null; contacts?: Contact[] }
  try {
    snapshot = JSON.parse(event.json)
  } catch {
    return
  }
  const profile = useProfileStore.getState()
  if (!profile.isReady) return
  const fingerprint = profile.fingerprint
  const updates: Partial<ProfileState> = {}

  if (!profile.displayName && typeof snapshot.displayName === 'string' && snapshot.displayName) {
    updates.displayName = snapshot.displayName
    AsyncStorage.setItem(displayNameKey(fingerprint), snapshot.displayName).catch(() => {})
  }
  if (!profile.bio && typeof snapshot.bio === 'string' && snapshot.bio) {
    updates.bio = snapshot.bio
    AsyncStorage.setItem(bioKey(fingerprint), snapshot.bio).catch(() => {})
  }
  if (!profile.username && typeof snapshot.username === 'string' && snapshot.username) {
    // The claim itself is permanent chain state under this same identity —
    // the launch-time reconciliation in `bootstrap` re-verifies it against
    // the ledger once the chain syncs, so a stale local label can't stick.
    updates.username = snapshot.username
    AsyncStorage.setItem(usernameKey(fingerprint), snapshot.username).catch(() => {})
  }
  if (Object.keys(updates).length > 0) {
    useProfileStore.setState(updates)
  }

  if (Array.isArray(snapshot.contacts)) {
    const contactsStore = useContactsStore.getState()
    for (const contact of snapshot.contacts) {
      if (contact && typeof contact.peerId === 'string' && !contactsStore.contacts[contact.peerId]) {
        contactsStore.addContact(contact)
      }
    }
  }
}

export const useProfileStore = create<ProfileState>((set, get) => ({
  isReady:         false,
  fingerprint:     '',
  publicKey:       '',
  peerId:          '',
  p2pStartupError: null,
  displayName:     '',
  bio:             '',
  avatarId:        null,
  avatarLocalPath: null,
  username:        null,
  accounts:        [],
  activeSlot:      0,

  bootstrap: async () => {
    // Read first — the identity is already real the moment this runs
    // (bootstrap only ever follows `hasIdentity()`/`setIdentityFromWords`
    // succeeding), and every local key below is namespaced by it.
    const fingerprint = cryptoCoreFingerprint()
    const accounts = nativeAccountSlots()
    const activeSlot = activeAccountSlot()

    const [storedName, storedBio, storedAvatarId, storedUsername] = await Promise.all([
      AsyncStorage.getItem(displayNameKey(fingerprint)),
      AsyncStorage.getItem(bioKey(fingerprint)),
      AsyncStorage.getItem(avatarIdKey(fingerprint)),
      AsyncStorage.getItem(usernameKey(fingerprint)),
    ])
    if (!hasIdentity() || cryptoCoreFingerprint() !== fingerprint) return

    // A P2P/ledger startup failure must never block onboarding — the
    // identity itself (fingerprint/publicKey, both purely local) is
    // already real regardless of whether P2P ever comes up. `peerId` is
    // the only field genuinely dependent on it; degrade to an empty
    // string and surface the real reason instead of throwing.
    let peerId = ''
    let p2pStartupError: string | null = null
    let p2pReady = true
    try {
      peerId = p2pLocalPeerId()
    } catch {
      p2pStartupError = p2pLastStartupErrorDescription()
      p2pReady = false
    }

    // blobReserve needs the same P2P session peerId does (registering the
    // blob with the running node), so it's just as liable to hit the same
    // transient not-ready-yet race — most visibly right after
    // switchAccount, which tears down the previous node synchronously and
    // leaves this one to lazily respawn. Skip it (rather than let it throw
    // uncaught) whenever P2P isn't up yet; the retry loop below picks the
    // avatar back up together with peerId once it is.
    const avatarId = (p2pReady && storedAvatarId && blobReserve(storedAvatarId)) ? storedAvatarId : null
    // Lets peers who message this device find its current avatar (see
    // store/peerAvatars.ts) — republished every launch since the P2P node
    // itself remembers nothing between runs, same reasoning as `blobReserve`.
    if (p2pReady) publishOwnAvatarPointer(avatarId)
    ensureAvatarPointerReannounceStarted(get)

    // A namespace with no profile data at all is the "fresh install
    // restored from a phrase" signature — try pulling this account's own
    // encrypted backup from the network. Deliberately also fine to run
    // when it's genuinely a brand new account: no record exists, the
    // lookups come back empty, nothing changes.
    if (!storedName && !storedUsername) {
      requestRestoreFromNetwork(get)
    } else {
      // Existing data — make sure the network copy is fresh.
      scheduleRecoveryBackupPublish()
    }

    set({
      isReady:         true,
      fingerprint,
      publicKey:       publicKeyBase64(),
      peerId,
      p2pStartupError,
      displayName:     storedName ?? '',
      bio:             storedBio ?? '',
      avatarId,
      avatarLocalPath: avatarId ? blobLocalPath(avatarId) : null,
      username:        storedUsername,
      accounts,
      activeSlot,
    })

    // P2pSession.swift retries starting the node in the background on its
    // own (every 200ms) regardless of this store — poll for a first
    // success here just long enough to update `peerId`/clear the error
    // without the user having to relaunch once it does come up. Explicitly
    // NOT awaited: onboarding is waiting on `bootstrap()`'s own promise to
    // navigate into the app, and blocking that on up to
    // P2P_RETRY_ATTEMPTS * P2P_RETRY_INTERVAL_MS would defeat the entire
    // point of degrading gracefully instead of failing outright.
    if (!peerId) {
      void (async () => {
        for (let attempt = 0; attempt < P2P_RETRY_ATTEMPTS; attempt++) {
          await new Promise((resolve) => setTimeout(resolve, P2P_RETRY_INTERVAL_MS))
          try {
            const newPeerId = p2pLocalPeerId()
            const update: Partial<ProfileState> = { peerId: newPeerId, p2pStartupError: null }
            // The avatar reservation deferred above for the same reason —
            // now that P2P is confirmed up, retry it too so the avatar
            // doesn't stay blank for the rest of the session.
            if (storedAvatarId && !get().avatarId) {
              try {
                if (blobReserve(storedAvatarId)) {
                  update.avatarId = storedAvatarId
                  update.avatarLocalPath = blobLocalPath(storedAvatarId)
                }
              } catch {
                // still not reservable — leave it for next launch rather than loop forever here
              }
            }
            publishOwnAvatarPointer((update.avatarId as string | undefined) ?? get().avatarId)
            set(update)
            return
          } catch {
            // still not up — keep the latest error text current in case it changed
            set({ p2pStartupError: p2pLastStartupErrorDescription() })
          }
        }
      })()
    }

    // Unlike the old DHT claims, a confirmed ledger claim never expires or
    // needs re-publishing — it's permanent chain state. But this node's
    // *local* mempool is never persisted (see p2p-core's node.rs), so a
    // claim submitted just before the app last closed could easily have
    // been lost before any miner included it. Reconcile on every launch,
    // without blocking startup on it: if the chain already shows this
    // device as the owner, there's nothing to do; if someone else's claim
    // won a race that happened while this device was offline, drop the
    // now-invalid local name instead of continuing to show one that isn't
    // actually held; otherwise (not found yet) resubmit — safe either way,
    // since it's the same username/owner claim regardless of how many
    // times it's (re)signed.
    if (storedUsername) {
      queryLedgerUsernameOwner(storedUsername)
        .then((owner) => {
          if (get().fingerprint !== fingerprint || get().username !== storedUsername ||
              !hasIdentity() || cryptoCoreFingerprint() !== fingerprint) return
          if (owner.status === 'found' && owner.ownerPublicKeyBase64 === get().publicKey) return
          if (owner.status === 'found') {
            AsyncStorage.removeItem(usernameKey(fingerprint)).catch(() => {})
            set({ username: null })
            return
          }
          submitLedgerUsernameClaim(storedUsername).catch(() => {})
        })
        .catch(() => {})
    }
  },

  setDisplayName: async (name) => {
    const trimmed = name.trim()
    await AsyncStorage.setItem(displayNameKey(get().fingerprint), trimmed)
    set({ displayName: trimmed })
    scheduleRecoveryBackupPublish()
  },

  setBio: async (bio) => {
    const trimmed = bio.trim()
    await AsyncStorage.setItem(bioKey(get().fingerprint), trimmed)
    set({ bio: trimmed })
    scheduleRecoveryBackupPublish()
  },

  setAvatarFromFile: async (fileUri) => {
    const previousId = get().avatarId
    const id = blobSaveFromFile(fileUri)
    if (previousId && previousId !== id) blobClear(previousId)
    await AsyncStorage.setItem(avatarIdKey(get().fingerprint), id)
    publishOwnAvatarPointer(id)
    set({ avatarId: id, avatarLocalPath: blobLocalPath(id) })
  },

  clearAvatar: async () => {
    const previousId = get().avatarId
    if (previousId) blobClear(previousId)
    await AsyncStorage.removeItem(avatarIdKey(get().fingerprint))
    publishOwnAvatarPointer(null)
    set({ avatarId: null, avatarLocalPath: null })
  },

  // Purely local: writes whatever username the caller already confirmed
  // (or cleared) with the ledger — see app/settings/username.tsx, which
  // owns the actual submit/confirm flow, since it needs to show
  // fine-grained progress this store doesn't track.
  persistUsername: async (username) => {
    const fingerprint = get().fingerprint
    const key = usernameKey(fingerprint)
    if (username) {
      await AsyncStorage.setItem(key, username)
    } else {
      await AsyncStorage.removeItem(key)
    }
    if (get().fingerprint !== fingerprint) return
    set({ username: username || null })
    scheduleRecoveryBackupPublish()
  },

  // There is no server session to invalidate — this permanently forgets
  // the *active* Keychain identity (see IdentitySession.removeSlot). The
  // local labels above are namespaced by fingerprint, not wiped here: if
  // the *same* identity is ever registered on this device again (its own
  // recovery phrase is the only way back in), its display name/bio/
  // avatar/username come back with it, while a genuinely *different*
  // identity simply reads under its own, empty namespace and never sees
  // them. If another account is also registered on this device, it
  // becomes active automatically (see `afterAccountChange`) instead of
  // forcing a trip through onboarding.
  signOut: async () => {
    nativeSignOut()
    await afterAccountChange(set, get)
  },

  // Instant — every registered slot's full key material already lives in
  // this device's Keychain, so switching never needs a recovery phrase.
  switchAccount: async (slot) => {
    nativeSwitchAccount(slot)
    await afterAccountChange(set, get)
  },

  // Permanent removal of `slot`, regardless of whether it's active — see
  // `signOut`'s doc comment for the same "falls back to another account
  // if one exists" behavior when it is.
  removeAccount: async (slot) => {
    nativeRemoveAccount(slot)
    await afterAccountChange(set, get)
  },
}))

// Shared by signOut/switchAccount/removeAccount: all three can leave this
// device either still logged into *some* account (the new active one, or
// a fallback the native side already switched to) or logged into none —
// re-bootstrap in the first case, reset to the empty pre-onboarding state
// in the second, rather than duplicating this check in three places.
async function afterAccountChange(
  set: (partial: Partial<ProfileState>) => void,
  get: () => ProfileState
) {
  if (hasIdentity()) {
    await get().bootstrap()
  } else {
    set({
      isReady:         false,
      fingerprint:     '',
      publicKey:       '',
      peerId:          '',
      p2pStartupError: null,
      displayName:     '',
      bio:             '',
      avatarId:        null,
      avatarLocalPath: null,
      username:        null,
      accounts:        [],
      activeSlot:      0,
    })
  }
}
