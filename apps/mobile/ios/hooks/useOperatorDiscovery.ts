import { useEffect } from 'react'
import { AppState } from 'react-native'
import { fetch } from 'expo/fetch'
import { bootstrapPeers, p2pListenAddresses, setPublicDirectory } from '../modules/spiritchat-crypto-core'
import { useAccountNetwork, useNetworkStore } from '../store/network'
import { nextDirectoryDelay, refreshDirectory } from '../utils/operatorDirectory'

// Native LAN, cache and release-seed discovery already run for every slot.
// Never require HTTP for startup. Allow the native peers to reconnect first.
export function useOperatorDiscovery(account: string | null, peer: string | null) {
  const enabled = useAccountNetwork(s => s.internetEnabled)
  useEffect(() => {
    if (!account || !peer || !enabled) return
    const update = useNetworkStore.getState().setDirectory
    let failures = 0
    let next = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let request: AbortController | undefined
    const pause = () => {
      clearTimeout(timer)
      request?.abort()
      request = undefined
    }
    const tick = async () => {
      if (AppState.currentState !== 'active') return
      const now = Date.now()
      try {
        // Explicit pins choose the operator. Even a failed pin must not
        // silently opt this installation in to a third-party HTTP lookup.
        if (bootstrapPeers(peer).length || p2pListenAddresses().some(a => a.includes('/p2p-circuit'))) {
          update(account, 'idle')
          timer = setTimeout(tick, 30_000)
          return
        }
      } catch {
        timer = setTimeout(tick, 10_000)
        return
      }
      if (next > now) {
        timer = setTimeout(tick, next - now)
        return
      }
      const attempt = new AbortController()
      request = attempt
      update(account, 'loading')
      const result = await refreshDirectory(fetch, text => {
        if (bootstrapPeers(peer).length) throw Error('Manual operator selected')
        return setPublicDirectory(peer, text)
      }, attempt.signal)
      if (attempt.signal.aborted) return
      request = undefined
      update(account, result)
      const delay = nextDirectoryDelay(result, failures) * (1 + Math.random() * 0.1)
      failures = result === 'unavailable' ? failures + 1 : 0
      next = Date.now() + delay
      timer = setTimeout(tick, delay)
    }
    const resume = () => {
      pause()
      timer = setTimeout(tick, 5000)
    }
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') resume()
      else pause()
    })
    resume()
    return () => { subscription.remove(); pause(); update(account, 'idle') }
  }, [account, peer, enabled])
}
