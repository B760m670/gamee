import { themedStyles } from '../store/appearance'
import { useCallback, useMemo, useRef, useState } from 'react'
import { View, Text, FlatList, Pressable, Alert, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { GlassView } from '../components/GlassView'
import { useFocusEffect, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PeerAvatar } from '../components/PeerAvatar'
import { useChatStore } from '../store/chat'
import { useContactsStore } from '../store/contacts'
import { useConsentStore } from '../store/consent'
import { useProfileStore } from '../store/profile'
import { fingerprint as activeFingerprint } from '../modules/spiritchat-crypto-core'
import { hasNativeDirectory, NativeHome } from '../components/NativeHome'
import { requestRows } from '../utils/homeRows'

/**
 * Conversations strangers started that this device has not consented to yet
 * — phase 1 of `docs/consent-and-moderation.md`.
 *
 * The messages are already here and already decrypted; what is withheld is
 * *attention*, not delivery. Nothing on this screen is visible to the sender:
 * they cannot tell a request that is sitting unread from one that was
 * accepted, which is deliberate, since a "your request was ignored" signal
 * would be a message a stranger could extract from you.
 */
export default function RequestsScreen() {
  const { s, colors } = useStyles()
  const insets = useSafeAreaInsets()
  const router = useRouter()

  const account = useProfileStore(s => s.fingerprint)
  const conversations = useChatStore(s => s.myFingerprint === account ? s.conversations : null)
  const contacts = useContactsStore(s => s.myFingerprint === account ? s.contacts : null)
  const focused = useRef(false)
  const saving = useRef(false)
  const [busyPeer, setBusyPeer] = useState<string | null>(null)
  useFocusEffect(useCallback(() => {
    focused.current = true
    return () => { focused.current = false }
  }, [account]))

  const requests = useMemo(
    () => conversations && contacts ? Object.values(conversations)
      .filter(c => c.accepted !== true && !contacts[c.peerId])
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt) : [],
    [conversations, contacts],
  )

  // A confirmation can outlive a profile, the screen, or the request.
  function current() {
    if (!focused.current || !account || useProfileStore.getState().fingerprint !== account ||
        useChatStore.getState().myFingerprint !== account || useContactsStore.getState().myFingerprint !== account) return false
    try { return activeFingerprint() === account } catch { return false }
  }

  function pending(peerId: string) {
    if (saving.current || !current()) return false
    const conversation = useChatStore.getState().conversations[peerId]
    return !!conversation && !conversation.accepted && !useContactsStore.getState().contacts[peerId]
  }

  function preview(peerId: string) {
    if (pending(peerId)) router.push({ pathname: '/chat/[userId]', params: { userId: peerId } })
  }

  async function decide(peerId: string, choice: 'accept' | 'delete' | 'block') {
    if (!pending(peerId)) return
    saving.current = true
    setBusyPeer(peerId)
    try {
      if (choice === 'accept') {
        await useChatStore.getState().acceptRequest(peerId)
        if (current() && useChatStore.getState().conversations[peerId]?.accepted) {
          router.replace({ pathname: '/chat/[userId]', params: { userId: peerId } })
        }
      } else {
        if (choice === 'block' && !useConsentStore.getState().apply(peerId, 'blocked')) {
          Alert.alert('Не удалось заблокировать отправителя', 'Запрос сохранён. Попробуйте ещё раз.')
          return
        }
        await useChatStore.getState().deleteChat(peerId)
      }
    } catch {
      if (current()) Alert.alert('Не удалось сохранить решение', 'Попробуйте ещё раз.')
    } finally {
      saving.current = false
      setBusyPeer(null)
    }
  }

  function decline(peerId: string, name: string) {
    if (!pending(peerId)) return
    Alert.alert(
      name,
      'Удалить запрос или заблокировать отправителя? Он не узнает ни о том, ни о другом.',
      [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Удалить запрос', onPress: () => decide(peerId, 'delete') },
        { text: 'Заблокировать', style: 'destructive', onPress: () => decide(peerId, 'block') },
      ],
    )
  }

  if (hasNativeDirectory) {
    return (
      <View style={[s.root, { paddingTop: insets.top }]}>
        <NativeHome page="requests" rows={requestRows(requests, busyPeer)} onAction={(action, id) => {
          if (action === 'back') return router.back()
          const item = requests.find(c => c.peerId === id)
          if (!item) return
          if (action === 'pending') preview(id)
          else if (action === 'accept') void decide(id, 'accept')
          else if (action === 'options') decline(id, item.peerUsername ? '@' + item.peerUsername : item.peerFingerprint)
        }} />
      </View>
    )
  }

  return (
    <View style={s.root}>
      <View style={[s.nav, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => router.back()} style={s.backWrap}>
          <GlassView style={s.backBtn} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </GlassView>
        </Pressable>
        <Text style={s.navTitle}>Запросы</Text>
        <View style={s.navSpacer} />
      </View>

      <FlatList
        data={requests}
        keyExtractor={c => c.peerId}
        contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 24 }}
        ListHeaderComponent={
          requests.length > 0 ? (
            <Text style={s.hint}>
              Переписка появится в чатах, когда вы примете запрос.
            </Text>
          ) : null
        }
        ListEmptyComponent={
          <View style={s.empty}>
            <Ionicons name="mail-outline" size={40} color={colors.muted} />
            <Text style={s.emptyText}>Нет запросов</Text>
          </View>
        }
        renderItem={({ item }) => {
          const name = item.peerUsername ? `@${item.peerUsername}` : item.peerFingerprint
          return (
            <View style={s.row}>
              <Pressable style={s.rowMain} onPress={() => preview(item.peerId)}>
                <PeerAvatar peerId={item.peerId} size={44} username={item.peerUsername ?? undefined} />
                <View style={s.rowText}>
                  <Text style={s.rowTitle} numberOfLines={1}>{name}</Text>
                  <Text style={s.rowSub} numberOfLines={1}>{item.lastMessageText}</Text>
                </View>
              </Pressable>
              <View style={s.rowActions}>
                <Pressable
                  disabled={!!busyPeer}
                  onPress={() => decide(item.peerId, 'accept')}
                  hitSlop={6}
                  style={({ pressed }) => [s.acceptBtn, pressed && { opacity: 0.7 }]}
                >
                  <Text style={s.acceptText}>Принять</Text>
                </Pressable>
                <Pressable onPress={() => decline(item.peerId, name)} hitSlop={6}>
                  <Ionicons name="ellipsis-horizontal" size={20} color={colors.muted} />
                </Pressable>
              </View>
            </View>
          )
        }}
      />
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },

  nav: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingBottom: 10 },
  backWrap: {},
  backBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  navTitle: { flex: 1, textAlign: 'center', color: colors.text, fontSize: 17, fontWeight: '600' },
  navSpacer: { width: 40 },

  hint: { color: colors.muted, fontSize: 13, lineHeight: 18, paddingVertical: 12 },

  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator,
  },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowText: { flex: 1 },
  rowTitle: { color: colors.text, fontSize: 16 },
  rowSub: { color: colors.muted, fontSize: 13, marginTop: 2 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  acceptBtn: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: colors.primary },
  acceptText: { color: colors.onAccent, fontSize: 14, fontWeight: '600' },

  empty: { alignItems: 'center', paddingTop: 80, gap: 12 },
  emptyText: { color: colors.muted, fontSize: 15 },
}))
