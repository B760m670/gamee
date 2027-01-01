import { useEffect } from 'react'
import { AppState } from 'react-native'
import { fetch } from 'expo/fetch'
import { bootstrapPeers, linkExchange } from '../modules/spiritchat-crypto-core'
import { useAccountNetwork, useNetworkStore } from '../store/network'
import { startLink } from '../utils/httpsLink'

export function useHttpsLink(account: string | null, peer: string | null) {
  const enabled = useAccountNetwork(s => s.internetEnabled && s.linkEnabled)
  useEffect(() => {
    if (!enabled || !account || !peer) return
    const update = useNetworkStore.getState().setLink
    let stop: (() => void) | undefined
    const change = (state: string) => {
      if (state === 'active') {
        stop ??= startLink(fetch, (reply, end) => linkExchange(peer, reply, end),
          status => update(account, status), () => bootstrapPeers(peer).length > 0)
      } else if (state !== 'inactive') {
        stop?.()
        stop = undefined
        update(account, 'off')
      }
    }
    const sub = AppState.addEventListener('change', change)
    change(AppState.currentState)
    return () => { sub.remove(); change('background') }
  }, [account, peer, enabled])
}
