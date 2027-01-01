import { useCallback, useEffect, useMemo, useRef } from 'react'
import { Platform, type NativeSyntheticEvent, type ViewProps } from 'react-native'
import { requireNativeView, requireOptionalNativeModule } from 'expo'
import { useFocusEffect } from 'expo-router'
import { usePeerAvatarStore, requestPeerAvatar } from '../store/peerAvatars'
import { useProfileStore } from '../store/profile'
import type { HomeRow } from '../utils/homeRows'

interface Props {
  page: 'settings' | 'messages' | 'calls' | 'contacts' | 'requests'
  rows?: HomeRow[]
  profile?: {
    name: string; fingerprint: string; username: string; avatar: string
    accounts: number; light: boolean; uploading: boolean; error: string
  }
  searching?: boolean
  resetToken?: number
  directoryQuery?: string
  onAction?: (key: string, id: string) => void
}

interface SurfaceProps extends ViewProps, Omit<Props, 'onAction'> {
  onRoute: (event: NativeSyntheticEvent<{ key: string; id: string }>) => void
  onPeers: (event: NativeSyntheticEvent<{ ids: string[] }>) => void
}

const home = Platform.OS === 'ios' ? requireOptionalNativeModule<{ directoryVersion?: number }>('SpiritHome') : null
export const hasNativeDirectory = home?.directoryVersion === 1
const Surface = home
  ? requireNativeView<SurfaceProps>('SpiritHome') : null
export const hasNativeHome = !!Surface

// Keep the same request lifetimes as PeerAvatar, including tab blur,
// virtualization, profile switches and returning from a pushed screen.
export function NativeHome({ onAction, rows, ...props }: Props) {
  const account = useProfileStore(s => s.fingerprint)
  const paths = usePeerAvatarStore(s => s.localPaths)
  const projected = useMemo(() => rows?.map(row => {
    const path = ['chat', 'contact', 'pending', 'saved', 'found'].includes(row.kind) && paths[row.id]
    return path ? { ...row, avatar: path } : row
  }), [rows, paths])
  const active = useRef(false)
  const visible = useRef<string[]>([])
  const readers = useRef(new Map<string, () => void>())
  const sync = useCallback(() => {
    const next = new Set(active.current ? visible.current : [])
    for (const [peer, stop] of readers.current) {
      if (!next.has(peer)) {
        stop()
        readers.current.delete(peer)
      }
    }
    for (const peer of next) {
      if (!readers.current.has(peer)) {
        const stop = requestPeerAvatar(peer)
        if (stop) readers.current.set(peer, stop)
      }
    }
  }, [])

  useEffect(() => {
    visible.current = []
    sync()
  }, [account, sync])
  useFocusEffect(useCallback(() => {
    active.current = true
    sync()
    return () => { active.current = false; sync() }
  }, [account, sync]))

  if (!Surface) return null
  return <Surface key={account} {...props} rows={projected}
    style={props.searching ? { height: 112 } : { flex: 1 }}
    onRoute={({ nativeEvent: { key, id } }) => {
      if (active.current && account === useProfileStore.getState().fingerprint) onAction?.(key, id)
    }}
    onPeers={({ nativeEvent: { ids } }) => {
      if (account !== useProfileStore.getState().fingerprint) return
      visible.current = ids
      sync()
    }}
  />
}
