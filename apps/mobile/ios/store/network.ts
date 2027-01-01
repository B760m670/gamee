import { create } from 'zustand'
import type { P2pEvent } from '../modules/spiritchat-crypto-core'
import { useProfileStore } from './profile'
import type { DirectoryState } from '../utils/operatorDirectory'

export type LinkStatus = 'off' | 'starting' | 'ready' | 'failed' | 'manual'

interface NetworkSnapshot {
  linkEnabled: boolean
  link: LinkStatus
  directory: DirectoryState
  internetEnabled: boolean
  search: { username: string; stage: string } | null
  reservationError: string | null
  connectedPeers: string[]
  ledgerPeers: string[]
  knownMixRelays: string[]
  locallyDiscovered: string[]
  chainHeight: number | null
  chainHash: string | null
  syncedAt: number | null
  lastSyncFailure: string | null
  lastDialFailure: { peerId: string | null; reason: string } | null
}

const EMPTY: NetworkSnapshot = {
  linkEnabled: false,
  link: 'off',
  directory: 'idle',
  internetEnabled: false,
  search: null,
  reservationError: null,
  connectedPeers: [],
  ledgerPeers: [],
  knownMixRelays: [],
  locallyDiscovered: [],
  chainHeight: null,
  chainHash: null,
  syncedAt: null,
  lastSyncFailure: null,
  lastDialFailure: null,
}

function addPeer(peers: string[], peerId: string) {
  return peers.includes(peerId) ? peers : [peerId, ...peers]
}

function updateSnapshot(snapshot: NetworkSnapshot, event: P2pEvent): NetworkSnapshot {
  switch (event.type) {
    case 'internetSearch':
      return snapshot.internetEnabled
        ? { ...snapshot, search: { username: event.username, stage: event.stage } }
        : snapshot
    case 'relayReservationFailed':
      return { ...snapshot, reservationError: event.reason }
    case 'listeningOn':
      return event.address.includes('/p2p-circuit') ? { ...snapshot, reservationError: null } : snapshot
    case 'peerConnected':
      return { ...snapshot, connectedPeers: addPeer(snapshot.connectedPeers, event.peerId) }
    case 'peerIdentified':
      return event.supportsChainSync
        ? { ...snapshot, ledgerPeers: addPeer(snapshot.ledgerPeers, event.peerId) }
        : snapshot
    case 'peerDisconnected':
      return {
        ...snapshot,
        connectedPeers: snapshot.connectedPeers.filter(id => id !== event.peerId),
        ledgerPeers: snapshot.ledgerPeers.filter(id => id !== event.peerId),
      }
    case 'peerDiscoveredLocally':
      return { ...snapshot, locallyDiscovered: addPeer(snapshot.locallyDiscovered, event.peerId) }
    case 'mixRelayDiscovered':
      return { ...snapshot, knownMixRelays: addPeer(snapshot.knownMixRelays, event.peerId) }
    case 'chainTipChanged':
      return { ...snapshot, chainHeight: event.height, chainHash: event.hash }
    case 'chainSyncCompleted':
      return { ...snapshot, chainHeight: event.height, syncedAt: Date.now(), lastSyncFailure: null }
    case 'chainSyncFailed':
      return { ...snapshot, lastSyncFailure: event.reason }
    case 'dialFailed':
      return { ...snapshot, lastDialFailure: { peerId: event.peerId, reason: event.reason } }
    default:
      return snapshot
  }
}

interface NetworkState {
  accounts: Record<string, NetworkSnapshot>
  setDirectory: (account: string, state: DirectoryState) => void
  setInternet: (account: string, enabled: boolean, linkEnabled?: boolean) => void
  setLink: (account: string, link: LinkStatus) => void
  handleEvent: (event: P2pEvent) => void
}

export const useNetworkStore = create<NetworkState>((set) => ({
  accounts: {},
  setDirectory: (account, directory) => set(state => ({
    accounts: { ...state.accounts, [account]: {
      ...(state.accounts[account] ?? EMPTY), directory,
    } },
  })),
  setLink: (account, link) => set(state => {
    const current = state.accounts[account] ?? EMPTY
    return current.link === link ? state : { accounts: { ...state.accounts, [account]: { ...current, link } } }
  }),
  setInternet: (account, enabled, linkEnabled = false) => set(state => ({
    accounts: { ...state.accounts, [account]: {
      ...(state.accounts[account] ?? EMPTY), internetEnabled: enabled, linkEnabled: enabled && linkEnabled,
      link: enabled && linkEnabled ? state.accounts[account]?.link ?? 'starting' : 'off', reservationError: null, search: null,
    } },
  })),
  handleEvent: (event) => {
    const fingerprint = event.selfFingerprint
    if (!fingerprint) return
    set(state => {
      const current = state.accounts[fingerprint] ?? EMPTY
      const next = updateSnapshot(current, event)
      return current === next ? state : { accounts: { ...state.accounts, [fingerprint]: next } }
    })
  },
}))

export function useAccountNetwork<T>(select: (snapshot: NetworkSnapshot) => T): T {
  const fingerprint = useProfileStore(s => s.fingerprint)
  return useNetworkStore(s => select(fingerprint ? s.accounts[fingerprint] ?? EMPTY : EMPTY))
}
