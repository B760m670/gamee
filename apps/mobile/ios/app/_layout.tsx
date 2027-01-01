import { restoreAppearance, useAppearance, usePalette } from '../store/appearance'
import { useHttpsLink } from '../hooks/useHttpsLink'
import { useOperatorDiscovery } from '../hooks/useOperatorDiscovery'
import { AndroidUpdates } from '../components/AndroidUpdates'
import { Component, useEffect, useLayoutEffect, useMemo } from 'react'
import { Appearance, View, Text, ScrollView } from 'react-native'
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router'
import * as SystemUI from 'expo-system-ui'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import { useFonts, Nunito_700Bold, Nunito_800ExtraBold } from '@expo-google-fonts/nunito'
import {
  addP2pEventListener,
  configureInternet,
  internetEnabled, linkEnabled,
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

// Keep diagnostics in Settings. The banner must never cover a back button.
function ConnectionNotice() {
  const colors = usePalette()
  const insets = useSafeAreaInsets()
  const failed = useProfileStore(s => !!s.p2pStartupError)
  if (!failed) return null
  return (
    <View pointerEvents="none" style={{ backgroundColor: colors.errorPanel, padding: 8, paddingBottom: Math.max(8, insets.bottom) }}>
      <Text accessibilityRole="alert" style={{ color: colors.danger, textAlign: 'center', fontSize: 13 }}>
        Нет связи. Пробуем подключиться снова…
      </Text>
    </View>
  )
}

export default function RootLayout() {
  const colors = usePalette()
  const ready = useAppearance(s => s.ready)
  const background = colors.background
  const theme = useMemo(() => {
    const base = colors.mode === 'dark' ? DarkTheme : DefaultTheme
    return { ...base, colors: { ...base.colors, background, card: background, primary: colors.primary } }
  }, [colors, background])
  useEffect(() => { void restoreAppearance() }, [])
  useLayoutEffect(() => {
    if (!ready) return
    // Match UIKit, native tabs and the window exposed by a swipe-back.
    Appearance.setColorScheme(colors.mode)
    void SystemUI.setBackgroundColorAsync(background).catch(() => {})
  }, [ready, colors, background])
  const [fontsLoaded] = useFonts({ Nunito_700Bold, Nunito_800ExtraBold })
  const fingerprint = useProfileStore(s => s.fingerprint)
  const peerId = useProfileStore(s => s.peerId)
  const username = useProfileStore(s => s.username)
  useOperatorDiscovery(fingerprint, peerId)
  useHttpsLink(fingerprint, peerId)
  useEffect(() => watchUsername(fingerprint), [fingerprint, peerId])
  useEffect(() => {
    if (!fingerprint || !peerId) return
    try {
      const enabled = internetEnabled()
      if (enabled) configureInternet(peerId, true, username)
      useNetworkStore.getState().setInternet(fingerprint, enabled, enabled && linkEnabled(peerId))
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

  if (!ready) return null
  return (
    <ErrorBoundary>
      <GestureHandlerRootView style={{ flex: 1, backgroundColor: background }}>
        <SafeAreaProvider style={{ backgroundColor: background }}>
          <QueryClientProvider client={queryClient}>
            <StatusBar style={colors.mode === 'dark' ? 'light' : 'dark'} />
            <ThemeProvider value={theme}>
              <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: background } }}>
                <Stack.Screen name="settings/edit-profile" options={{ animation: 'fade', gestureEnabled: false }} />
              </Stack>
              <ConnectionNotice />
            </ThemeProvider>
            <AndroidUpdates />
          </QueryClientProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </ErrorBoundary>
  )
}
