import { useEffect, useState } from 'react'
import { useAccountNetwork, useNetworkStore } from '../store/network'
import { useProfileStore } from '../store/profile'
import { fingerprint as activeFingerprint, queryLedgerUsernameOwner } from '../modules/spiritchat-crypto-core'
import { validateUsername } from '../utils/username'

export interface FoundUser {
  peerId: string
  fingerprint: string
  publicKeyBase64: string
  username: string
}

export function normalizeUsernameQuery(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, '')
}

/**
 * @username search is an exact lookup against this node's own materialized
 * `@username` ledger state, not a directory listing — there is no server
 * anywhere in this project that could hold a searchable index of every
 * handle, so unlike a typical "people search" this only ever answers "does
 * this exact handle currently resolve to someone on the chain" (0 or 1
 * result), not a live-narrowing list. See `queryLedgerUsernameOwner`'s own
 * doc comment for why this can occasionally miss a name someone else holds
 * (this node's local chain view not being caught up yet).
 */
export function useUsernameSearch(query: string) {
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState<{
    account: string
    name: string
    results: FoundUser[]
    error: string | null
  } | null>(null)
  const fingerprint = useProfileStore(s => s.fingerprint)
  const hasSynced = useAccountNetwork(s => s.syncedAt !== null && !s.lastSyncFailure)
  const normalized = normalizeUsernameQuery(query)
  const validation = validateUsername(normalized)

  useEffect(() => {
    setAnswer(null)
    if (!fingerprint || validation) return

    let cancelled = false
    let queued = false
    let busy = false
    let timer: ReturnType<typeof setTimeout>
    const scope = { account: fingerprint, name: normalized }

    // Coalesce tip changes without postponing the first read or clearing
    // an existing answer while the same account rechecks it.
    async function read() {
      try {
        // The native slot changes before the async profile reload completes.
        if (activeFingerprint() !== fingerprint) return
        const owner = await queryLedgerUsernameOwner(normalized)
        if (cancelled || activeFingerprint() !== fingerprint) return
        const results = owner.status === 'found'
          ? [{ peerId: owner.peerId, fingerprint: owner.fingerprint, publicKeyBase64: owner.ownerPublicKeyBase64, username: normalized }]
          : []
        setAnswer({ ...scope, results, error: null })
      } catch {
        if (!cancelled) setAnswer(prev => prev?.account === fingerprint && prev.name === normalized && prev.results.length
          ? prev : { ...scope, results: [], error: 'Не удалось проверить имя. Попробуйте позже.' })
      } finally {
        busy = false
        if (!cancelled && queued) schedule()
      }
    }

    function schedule(delay = 0) {
      queued = true
      if (busy) return
      busy = true
      timer = setTimeout(() => {
        queued = false
        void read()
      }, delay)
    }
    schedule(200)
    const unsubscribe = useNetworkStore.subscribe((next, prev) => {
      const current = next.accounts[fingerprint]
      const previous = prev.accounts[fingerprint]
      if (current?.chainHash !== previous?.chainHash || current?.syncedAt !== previous?.syncedAt ||
          (current?.search !== previous?.search && current?.search?.username === normalized && ['resolved', 'unconfirmed', 'missing', 'unreachable'].includes(current.search.stage))) schedule()
    })

    return () => {
      cancelled = true
      unsubscribe()
      clearTimeout(timer)
    }
  }, [normalized, fingerprint, validation, attempt])

  // Effects run after render. Never expose the previous account's answer,
  // even for the first frame after a switch with an unchanged search box.
  const current = answer?.account === fingerprint && answer.name === normalized ? answer : null
  return {
    results: current?.results ?? [],
    loading: !!fingerprint && !validation && !current,
    error: validation ?? current?.error ?? null,
    hasSynced,
    retry: () => setAttempt(n => n + 1),
  }
}
