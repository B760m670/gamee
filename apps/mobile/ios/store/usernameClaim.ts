import AsyncStorage from '@react-native-async-storage/async-storage'
import { create } from 'zustand'
import {
  addP2pEventListener, fingerprint, hasIdentity, LEDGER_CONFIRMATION_DEPTH,
  queryLedgerChainTip, queryLedgerUsernameOwner, submitLedgerUsernameClaim,
} from '../modules/spiritchat-crypto-core'
import { validateUsername } from '../utils/username'
import { useProfileStore } from './profile'

export type ClaimStatus =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'pending' }
  | { kind: 'confirming'; depth: number }
  | { kind: 'confirmed' }
  | { kind: 'rejected'; reason: string }

type Claim = { account: string; name: string; status: ClaimStatus }
const idle: ClaimStatus = { kind: 'idle' }
export const useUsernameClaim = create<Claim>(() => ({ account: '', name: '', status: idle }))
const key = (account: string) => 'pendingUsername.' + account
let generation = 0
let lastSent = 0
let anchor = ''
let lastHash = ''
let reconcile = () => {}

function active(account: string, token: number) {
  return token === generation && useProfileStore.getState().fingerprint === account &&
    hasIdentity() && fingerprint() === account
}

export async function beginClaim(name: string) {
  const { account, status } = useUsernameClaim.getState()
  if (!account || !active(account, generation) || status.kind !== 'idle' || validateUsername(name)) return
  const token = ++generation
  useUsernameClaim.setState({ name, status: { kind: 'submitting' } })
  try {
    await submitLedgerUsernameClaim(name)
    // An account switch can happen while its own node acknowledges the claim.
    await AsyncStorage.setItem(key(account), name)
    if (!active(account, token)) return
    lastSent = Date.now()
    anchor = lastHash
    useUsernameClaim.setState({ status: { kind: 'pending' } })
    reconcile()
  } catch (e) {
    if (active(account, token)) useUsernameClaim.setState({
      status: { kind: 'rejected', reason: e instanceof Error ? e.message : 'Не удалось сохранить заявку' },
    })
  }
}

// Stopping local tracking cannot withdraw a transaction already broadcast.
export async function stopTracking() {
  const { account, status } = useUsernameClaim.getState()
  if (status.kind !== 'pending' || !active(account, generation)) return
  const token = ++generation
  await AsyncStorage.removeItem(key(account))
  if (active(account, token)) useUsernameClaim.setState({ name: '', status: idle })
}

// Only dismiss completed/failed UI. A pending claim survives navigation.
export function dismissClaim() {
  const { status } = useUsernameClaim.getState()
  if (status.kind === 'confirmed' || status.kind === 'rejected') {
    useUsernameClaim.setState({ name: '', status: idle })
  }
}

// One observer per active account, independent of the settings screen.
// Querying a tip emits chainTipChanged itself. Ignore identical hashes and
// serialize lookups so reading progress cannot trigger a feedback loop.
export function watchUsername(account: string) {
  const initial = ++generation
  lastSent = 0
  useUsernameClaim.setState({ account, name: '', status: idle })
  if (!account) return
  let busy = false
  let dirty = false
  let stopped = false
  lastHash = ''
  anchor = ''
  let restored = false

  async function check() {
    const token = generation
    if (stopped || !active(account, token)) return
    if (busy) { dirty = true; return }
    busy = true
    try {
      if (!restored) {
        const saved = await AsyncStorage.getItem(key(account))
        if (!active(account, token)) return
        restored = true
        if (saved && !validateUsername(saved) && token === initial) {
          useUsernameClaim.setState({ name: saved, status: { kind: 'pending' } })
        }
      }
      const claim = useUsernameClaim.getState()
      if (claim.status.kind === 'submitting' || claim.status.kind === 'rejected') return
      const profile = useProfileStore.getState()
      const name = claim.name || profile.username
      if (!name) return
      const owner = await queryLedgerUsernameOwner(name)
      if (!active(account, token) || (!claim.name && useProfileStore.getState().username !== name)) return
      if (owner.status === 'found' && owner.ownerPublicKeyBase64 !== profile.publicKey) {
        if (profile.username === name) await profile.persistUsername('')
        if (claim.name && active(account, token)) {
          await AsyncStorage.removeItem(key(account))
          if (active(account, token)) useUsernameClaim.setState({
            status: { kind: 'rejected', reason: 'В текущем реестре имя принадлежит другому аккаунту' },
          })
        }
        return
      }
      if (owner.status !== 'found') {
        // A restart drops the in-memory queue. A longer chain may also
        // invalidate the original anchor. Retry with a fresh tip, bounded.
        if (!claim.name || claim.status.kind !== 'pending') {
          await AsyncStorage.setItem(key(account), name)
          if (!active(account, token)) return
          if (profile.username === name) await profile.persistUsername('')
          if (!active(account, token)) return
          useUsernameClaim.setState({ name, status: { kind: 'pending' } })
        }
        if (!lastSent || (lastHash !== anchor && Date.now() - lastSent >= 60_000)) {
          lastSent = Date.now()
          try {
            await submitLedgerUsernameClaim(name)
            if (active(account, token)) anchor = lastHash
          } catch {
            if (active(account, token)) lastSent = 0
          }
        }
        return
      }
      if (!claim.name || claim.status.kind === 'confirmed') return
      if (profile.username !== name) await profile.persistUsername(name)
      if (!active(account, token)) return
      const tip = await queryLedgerChainTip()
      if (!active(account, token)) return
      const depth = tip.height - owner.claimedAtHeight + 1
      if (depth < 1) return
      if (depth >= LEDGER_CONFIRMATION_DEPTH) {
        await AsyncStorage.removeItem(key(account))
        if (active(account, token)) useUsernameClaim.setState({ status: { kind: 'confirmed' } })
      } else {
        useUsernameClaim.setState({ status: { kind: 'confirming', depth } })
      }
    } catch {
      // A slow native startup or a missed reply is not a rejection.
    } finally {
      busy = false
      if (dirty && !stopped) { dirty = false; void check() }
    }
  }

  reconcile = () => { void check() }
  const unsubscribe = addP2pEventListener(event => {
    if (event.selfFingerprint && event.selfFingerprint !== account) return
    if (event.type === 'chainTipChanged' && event.hash !== lastHash) {
      lastHash = event.hash
      void check()
    } else if (event.type === 'chainSyncCompleted') {
      void check()
    }
  })
  const timer = setInterval(() => {
    const kind = useUsernameClaim.getState().status.kind
    if (!restored || kind === 'pending' || kind === 'confirming') void check()
  }, 15_000)
  void check()
  return () => {
    stopped = true
    generation++
    reconcile = () => {}
    unsubscribe()
    clearInterval(timer)
  }
}
