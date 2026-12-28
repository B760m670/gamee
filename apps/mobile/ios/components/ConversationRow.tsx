import { memo } from 'react'
import { Pressable, View, Text, StyleSheet } from 'react-native'
import { PeerAvatar } from './PeerAvatar'
import type { Conversation } from '../store/chat'

interface Props {
  item: Conversation
  onPress: (peerId: string) => void
  /** Long-press on the row — e.g. the Chats list's delete menu. */
  onLongPress?: (item: Conversation) => void
}

function formatWhen(epochMs: number): string {
  if (!epochMs) return ''
  const d = new Date(epochMs)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) {
    return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
  }
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return 'Вчера'
  return `${d.getDate().toString().padStart(2, '0')}.${(d.getMonth() + 1).toString().padStart(2, '0')}`
}

function ConversationRowBase({ item, onPress, onLongPress }: Props) {
  const title = item.peerUsername ? `@${item.peerUsername}` : item.peerFingerprint

  return (
    <Pressable
      style={({ pressed }) => [s.row, pressed && s.rowPressed]}
      onPress={() => onPress(item.peerId)}
      onLongPress={onLongPress ? () => onLongPress(item) : undefined}
      delayLongPress={350}
    >
      <PeerAvatar peerId={item.peerId} size={54} username={item.peerUsername ?? undefined} />
      <View style={s.details}>
        <View style={s.center}>
          <Text style={s.title} numberOfLines={1}>{title}</Text>
          <Text style={s.time}>{formatWhen(item.lastMessageAt)}</Text>
        </View>
        <Text style={s.preview} numberOfLines={1}>{item.lastMessageText}</Text>
      </View>
    </Pressable>
  )
}

export const ConversationRow = memo(ConversationRowBase)

const s = StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingLeft: 16,
  },
  rowPressed: { backgroundColor: '#1a1a1e' },
  details: { flex: 1, minHeight: 72, paddingVertical: 10, paddingRight: 16, gap: 4, justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#26262a' },
  center: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title:   { flex: 1, color: '#fff', fontSize: 17, fontWeight: '600' },
  preview: { color: '#9a9aa1', fontSize: 15 },
  time:    { color: '#919198', fontSize: 13 },
})
