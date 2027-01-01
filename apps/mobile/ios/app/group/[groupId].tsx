import { themedStyles } from '../../store/appearance'
import { useEffect, useState } from 'react'
import { Alert, View, Text, Pressable, KeyboardAvoidingView, Platform, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { GlassView } from '../../components/GlassView'
import { useRouter, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { MessageList } from '../../components/MessageList'
import { ChatInputBar } from '../../components/ChatInputBar'
import { useMediaAttach } from '../../hooks/useMediaAttach'
import { useGroupStore, type GroupMessage } from '../../store/groups'

const BTN_H = 44
const EMPTY_MESSAGES: GroupMessage[] = []

export default function GroupChatScreen() {
  const { s, colors } = useStyles()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const { groupId } = useLocalSearchParams<{ groupId: string }>()

  const group = useGroupStore(s => s.groups[groupId])
  const openGroup = useGroupStore(s => s.openGroup)
  const sendMessage = useGroupStore(s => s.sendMessage)
  const sendVoice = useGroupStore(s => s.sendVoice)
  const sendMedia = useGroupStore(s => s.sendMedia)
  const messages = useGroupStore(s => s.messages[groupId] ?? EMPTY_MESSAGES)

  const [ready, setReady] = useState(false)

  useEffect(() => {
    openGroup(groupId).finally(() => setReady(true))
  }, [groupId])

  function handleSend(text: string) {
    sendMessage(groupId, text)
  }

  function handleSendVoice(fileUri: string, durationMs: number) {
    try { sendVoice(groupId, fileUri, durationMs) } catch { Alert.alert('Не удалось отправить запись') }
  }

  const handleAttach = useMediaAttach(m =>
    sendMedia(groupId, m.fileUri, m.mime, m.filename, m.durationMs),
  )

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} keyboardVerticalOffset={0}>
      <View style={[s.header, { paddingTop: insets.top + 6 }]}>
        <Pressable onPress={() => router.back()} style={s.backOverlay}>
          <GlassView style={s.backBtn} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </GlassView>
        </Pressable>
        <Pressable style={s.headerCenter} onPress={() => router.push({ pathname: '/group/[groupId]/members', params: { groupId } })}>
          <Text style={s.headerTitle} numberOfLines={1}>{group?.name ?? 'Группа'}</Text>
          {group ? (
            <Text style={s.headerSubtitle} numberOfLines={1}>
              {group.members.length + 1} участник{group.members.length === 0 ? '' : 'ов'}
            </Text>
          ) : null}
        </Pressable>
        <View style={s.headerRight} />
      </View>

      <MessageList key={groupId} messages={messages} ready={ready} />

      <View style={{ paddingBottom: insets.bottom + 6 }}>
        <ChatInputBar onSend={handleSend} onSendVoice={handleSendVoice} onAttach={handleAttach} />
      </View>
    </KeyboardAvoidingView>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },

  header: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 12, paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator,
  },
  backOverlay: {},
  backBtn: {
    width: BTN_H, height: BTN_H, borderRadius: BTN_H / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  headerCenter:   { flex: 1, alignItems: 'center' },
  headerTitle:    { color: colors.text, fontSize: 17, fontWeight: '600' },
  headerSubtitle: { color: colors.muted, fontSize: 12, marginTop: 1 },
  headerRight:    { width: BTN_H },

}))
