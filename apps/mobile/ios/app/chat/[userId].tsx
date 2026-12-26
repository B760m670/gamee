import { useCallback, useEffect, useState } from 'react'
import {
  View, Text, FlatList, Pressable, Alert,
  KeyboardAvoidingView, Platform, StyleSheet,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { GlassView } from '../../components/GlassView'
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { allowsDirectDelivery } from '../../modules/spiritchat-crypto-core'
import { useAccountNetwork } from '../../store/network'
import { PeerAvatar } from '../../components/PeerAvatar'
import { MessageBubble } from '../../components/MessageBubble'
import { ChatInputBar } from '../../components/ChatInputBar'
import { useMediaAttach } from '../../hooks/useMediaAttach'
import { useContactsStore } from '../../store/contacts'
import { useChatStore, type ChatMessage, type PeerInfo } from '../../store/chat'

const BTN_H = 44

export default function ChatScreen() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const params = useLocalSearchParams<{
    userId: string
    peerFingerprint?: string
    peerPublicKeyBase64?: string
    peerUsername?: string
  }>()
  const peerId = params.userId

  // A search result carries the peer's info in the route params (first
  // time this device has ever seen them); reopening an existing
  // conversation from the Chats list doesn't, so fall back to what's
  // already known locally — either is enough for `openConversation`.
  const known = useChatStore(s => s.conversations[peerId] ?? s.activePeers[peerId])
  const account = useChatStore(s => s.myFingerprint)
  const contact = useContactsStore(s => s.myFingerprint === account && !!s.contacts[peerId])
  const request = useChatStore(s => !!s.conversations[peerId] && !s.conversations[peerId].accepted)
  const openConversation = useChatStore(s => s.openConversation)
  const sendMessage = useChatStore(s => s.sendMessage)
  const sendVoice = useChatStore(s => s.sendVoice)
  const sendMedia = useChatStore(s => s.sendMedia)
  const deleteMessage = useChatStore(s => s.deleteMessage)
  const messages = useChatStore(s => s.messages[peerId] ?? [])

  const [ready, setReady] = useState(false)
  const [directAllowed, setDirectAllowed] = useState(false)
  const connected = useAccountNetwork(s => s.connectedPeers.includes(peerId))
  const discoverable = useAccountNetwork(s => s.internetEnabled)
  useFocusEffect(useCallback(() => {
    setDirectAllowed(allowsDirectDelivery())
  }, []))

  useEffect(() => {
    const peer: PeerInfo = known ?? {
      peerId,
      peerFingerprint: params.peerFingerprint ?? '',
      peerPublicKeyBase64: params.peerPublicKeyBase64 ?? '',
      peerUsername: params.peerUsername ?? null,
    }
    openConversation(peer).finally(() => setReady(true))
  }, [peerId])

  const title = known?.peerUsername ? `@${known.peerUsername}` : (known?.peerFingerprint || params.peerFingerprint || 'Чат')

  function openProfile() {
    router.push({ pathname: '/profile/[id]', params: { id: peerId } })
  }

  function handleSend(text: string) {
    sendMessage(peerId, text)
  }

  function handleSendVoice(fileUri: string, durationMs: number) {
    sendVoice(peerId, fileUri, durationMs).catch(() => Alert.alert('Не удалось отправить запись', 'Проверьте свободное место и повторите попытку.'))
  }

  const handleAttach = useMediaAttach(m =>
    sendMedia(peerId, m.fileUri, m.mime, m.filename, m.durationMs),
  )

  function confirmDeleteMessage(msg: ChatMessage) {
    Alert.alert('Удалить сообщение?', 'Оно удалится только на этом устройстве.', [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Удалить', style: 'destructive', onPress: () => deleteMessage(peerId, msg.localId) },
    ])
  }

  return (
    <KeyboardAvoidingView
      style={s.root}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={0}
    >
      {/* Header */}
      <View style={[s.header, { paddingTop: insets.top + 6 }]}>
        <Pressable onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)/messages')} style={s.backOverlay}>
          <GlassView style={s.backBtn} glassEffectStyle="regular" isInteractive colorScheme="dark">
            <Ionicons name="chevron-back" size={22} color="#fff" />
          </GlassView>
        </Pressable>
        <Pressable style={s.headerCenter} onPress={openProfile}>
          <Text style={s.headerTitle} numberOfLines={1}>{title}</Text>
        </Pressable>
        <View style={s.headerRight}>
          <Pressable onPress={openProfile}>
            <PeerAvatar peerId={peerId} size={32} username={known?.peerUsername ?? undefined} />
          </Pressable>
        </View>
      </View>

      <FlatList
        data={[...messages].reverse()}
        inverted
        keyExtractor={m => m.localId}
        renderItem={({ item }: { item: ChatMessage }) => (
          <MessageBubble msg={item} onLongPress={confirmDeleteMessage} />
        )}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ paddingVertical: 10 }}
        ListEmptyComponent={
          ready ? (
            <View style={s.emptyChat}>
              <Text style={s.emptyText}>Нет сообщений. Напишите первым!</Text>
            </View>
          ) : null
        }
      />

      {ready && !directAllowed && (messages.length === 0 || messages.every(m => m.outgoing && (m.status === 'queued' || m.status === 'sending'))) && (
        <Pressable style={s.notice} onPress={() => router.push('/settings/privacy')}>
          <Text style={s.noticeText}>Для первого сообщения разрешите прямую доставку в настройках конфиденциальности. Собеседник должен быть в сети.</Text>
          <Ionicons name="chevron-forward" size={16} color="#77adff" />
        </Pressable>
      )}
      {ready && directAllowed && !connected && (messages.length === 0 || messages.some(m => m.outgoing && m.status === 'queued')) && (
        <Pressable style={s.notice} onPress={() => router.push('/settings/network')} accessibilityRole="button">
          <Text style={s.noticeText}>{discoverable
            ? 'Нет связи с устройством. Оставьте SpiritChat открытым на обоих телефонах и проверьте маршрут в разделе «Сеть».'
            : 'Устройство не подключено. Для разных сетей включите обнаружение через интернет на обоих телефонах.'}</Text>
          <Ionicons name="chevron-forward" size={16} color="#77adff" />
        </Pressable>
      )}
      <View style={{ paddingBottom: insets.bottom + 6 }}>
        {request && !contact ? (
          <Pressable
            accessibilityRole="button"
            style={{ padding: 16, alignItems: 'center' }}
            onPress={() => useChatStore.getState().acceptRequest(peerId).catch(() => Alert.alert('Не удалось сохранить решение', 'Попробуйте ещё раз.'))}
          >
            <Text style={{ color: '#4592FF', fontSize: 17, fontWeight: '600' }}>Принять запрос</Text>
          </Pressable>
        ) : ready && <ChatInputBar onSend={handleSend} onSendVoice={handleSendVoice} onAttach={handleAttach} />}
      </View>
    </KeyboardAvoidingView>
  )
}

const s = StyleSheet.create({
  root:   { flex: 1, backgroundColor: '#000' },

  header: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 12, paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#1c1c1e',
  },
  backOverlay: {},
  backBtn: {
    width: BTN_H, height: BTN_H, borderRadius: BTN_H / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  headerCenter: { flex: 1, alignItems: 'center' },
  headerTitle:  { color: '#fff', fontSize: 17, fontWeight: '600' },
  headerRight:  { width: BTN_H, alignItems: 'flex-end' },

  notice: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, marginBottom: 8, padding: 12, gap: 6, backgroundColor: '#122039', borderRadius: 14 },
  noticeText: { flex: 1, color: '#bad7ff', fontSize: 14, lineHeight: 19 },
  emptyChat: { transform: [{ scaleY: -1 }], alignItems: 'center', paddingTop: 60 },
  emptyText: { color: '#52525b', fontSize: 15 },
})
