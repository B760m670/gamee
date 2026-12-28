import { useOperatorDiscovery } from '../hooks/useOperatorDiscovery'
import { AndroidUpdates } from '../components/AndroidUpdates'
import { Component, useEffect } from 'react'
import { View, Text, ScrollView } from 'react-native'
import { Stack } from 'expo-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { useFonts, Nunito_700Bold, Nunito_800ExtraBold } from '@expo-google-fonts/nunito'
import {
  addP2pEventListener,
  configureInternet,
  internetEnabled,
  addChatEventListener,
} from '../modules/spiritchat-crypto-core'
import { useProfileStore, handleRecoveryBackupEvent } from '../store/profile'
import { watchUsername } from '../store/usernameClaim'
import { useChatStore } from '../store/chat'
import { useGroupStore } from '../store/groups'
import { useContactsStore } from '../store/contacts'
import { useConsentStore } from '../store/consent'
import { useNetworkStore } from '../store/network'
import { handlePeerAvatarEvent } from '../store/peerAvatars'

const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 30_000, retry: 2 } },
})

class ErrorBoundary extends Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null }
  static getDerivedStateFromError(error: Error) { return { error } }
  render() {
    if (this.state.error) {
      return (
        <ScrollView style={{ flex: 1, backgroundColor: '#000', padding: 20 }}>
          <Text style={{ color: '#ef4444', fontSize: 16, fontWeight: '700', marginBottom: 8 }}>
            App Error
          </Text>
          <Text style={{ color: '#fca5a5', fontSize: 13 }}>{String(this.state.error)}</Text>
        </ScrollView>
      )
    }
    return this.props.children
  }
}

/**
 * Global, always-visible surface for `p2pStartupError` (see profile.ts's
 * doc comment on the field) — onboarding no longer blocks on a P2P
 * startup failure, so this is the only place left where the real
 * underlying reason is still shown, in an environment (sideloaded via
 * LiveContainer) where standard OS crash/diagnostic logs aren't reliably
 * reachable. Not dismissible: it reflects live state (see profile.ts's
 * background retry loop in `bootstrap`) and disappears on its own the
 * moment P2P actually comes up.
 */
function P2pStartupErrorBanner() {
  const error = useProfileStore(s => s.p2pStartupError)
  if (!error) return null
  return (
    <View style={{
      position: 'absolute', top: 50, left: 12, right: 12, zIndex: 999,
      backgroundColor: 'rgba(127,29,29,0.92)', borderRadius: 12, borderWidth: 1, borderColor: '#b91c1c',
      padding: 12,
    }}>
      <Text style={{ color: '#fecaca', fontSize: 11, fontWeight: '700', marginBottom: 4 }}>
        P2P не запустился
      </Text>
      <Text style={{ color: '#fecaca', fontSize: 11 }}>{error}</Text>
    </View>
  )
}

export default function RootLayout() {
  const [fontsLoaded] = useFonts({ Nunito_700Bold, Nunito_800ExtraBold })
  const fingerprint = useProfileStore(s => s.fingerprint)
  const peerId = useProfileStore(s => s.peerId)
  const username = useProfileStore(s => s.username)
  useOperatorDiscovery(fingerprint, peerId)
  useEffect(() => watchUsername(fingerprint), [fingerprint, peerId])
  useEffect(() => {
    if (!fingerprint || !peerId) return
    try {
      const enabled = internetEnabled()
      if (enabled) configureInternet(peerId, true, username)
      useNetworkStore.getState().setInternet(fingerprint, enabled)
    } catch {
      useNetworkStore.getState().setInternet(fingerprint, false)
    }
  }, [fingerprint, peerId, username])

  // Chat events are handled entirely in the stores (see store/chat.ts and
  // store/groups.ts) — this just wires the native event stream to both,
  // once for the app's lifetime; each ignores whatever event type isn't
  // its own. Every registered account's node runs concurrently now, so
  // events arrive tagged with their owning account's fingerprint and the
  // stores route inactive accounts' traffic into that account's own
  // namespaced storage — nothing here needs to change on an account
  // switch either way.
  useEffect(() => {
    return addChatEventListener((event) => {
      useChatStore.getState().handleChatEvent(event)
      useGroupStore.getState().handleChatEvent(event)
    })
  }, [])

  // Loads the active account's own conversations/groups whenever
  // `fingerprint` changes — on first bootstrap, and again on every account
  // switch, since a different fingerprint means an entirely different,
  // namespaced set of both (see store/chat.ts's and store/groups.ts's own
  // AsyncStorage key helpers). Resets to empty when it goes blank (signed
  // out of every account).
  useEffect(() => {
    if (fingerprint) {
      useChatStore.getState().loadForFingerprint(fingerprint)
      useGroupStore.getState().loadForFingerprint(fingerprint, peerId)
      useContactsStore.getState().loadForFingerprint(fingerprint)
      // Not namespaced by fingerprint like the others: the native store is
      // already per account slot, and this is only a mirror of it (see
      // store/consent.ts). It still has to be re-read on every switch, since
      // the slot behind it changed.
      useConsentStore.getState().load()
    } else {
      useChatStore.getState().reset()
      useGroupStore.getState().reset()
      useContactsStore.getState().reset()
      useConsentStore.getState().reset()
    }
  }, [fingerprint])

  useEffect(() => {
    const unsubscribe = addP2pEventListener((event) => {
      handlePeerAvatarEvent(event)
      handleRecoveryBackupEvent(event)
    })
    return unsubscribe
  }, [])

  useEffect(() => addP2pEventListener(useNetworkStore.getState().handleEvent, { includeInactive: true }), [])

  return (
    <ErrorBoundary>
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: '#000000' }}>
        <SafeAreaProvider style={{ backgroundColor: '#000000' }}>
          <QueryClientProvider client={queryClient}>
            <StatusBar style="light" />
            <P2pStartupErrorBanner />
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: '#000000' },
              }}
            >
              <Stack.Screen name="settings/edit-profile" options={{ animation: 'fade', gestureEnabled: false }} />
            </Stack>
            <AndroidUpdates />
          </QueryClientProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </ErrorBoundary>
  )
}
