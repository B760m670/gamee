import { useEffect, useState } from 'react'
import { useAccountNetwork } from '../store/network'
import { useProfileStore } from '../store/profile'
import { queryLedgerUsernameOwner } from '../modules/spiritchat-crypto-core'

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
  const [results, setResults] = useState<FoundUser[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError]     = useState<string | null>(null)
  const fingerprint = useProfileStore(s => s.fingerprint)
  const chainHash = useAccountNetwork(s => s.chainHash)
  const syncedAt = useAccountNetwork(s => s.syncedAt)
  const normalized = normalizeUsernameQuery(query)

  useEffect(() => {
    setResults([])
    setError(null)
    if (normalized.length < 5 || !/^[a-z0-9_]+$/.test(normalized)) {
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)
    const timer = setTimeout(async () => {
      try {
        const owner = await queryLedgerUsernameOwner(normalized)
        if (cancelled) return
        setResults(owner.status === 'found'
          ? [{ peerId: owner.peerId, fingerprint: owner.fingerprint, publicKeyBase64: owner.ownerPublicKeyBase64, username: normalized }]
          : [])
      } catch {
        if (!cancelled) setError('Не удалось проверить локальный реестр имён')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, 350)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [normalized, fingerprint, chainHash, syncedAt])

  return { results, loading, error, hasSynced: syncedAt !== null }
}
