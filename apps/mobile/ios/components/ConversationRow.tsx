import { themedStyles } from '../store/appearance'
import { memo } from 'react'
import { Pressable, View, Text, StyleSheet } from 'react-native'
import { formatWhen } from '../utils/homeRows'
import { PeerAvatar } from './PeerAvatar'
import type { Conversation } from '../store/chat'

interface Props {
  item: Conversation
  onPress: (peerId: string) => void
  /** Long-press on the row — e.g. the Chats list's delete menu. */
  onLongPress?: (item: Conversation) => void
}

function ConversationRowBase({ item, onPress, onLongPress }: Props) {
  const { s } = useStyles()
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

const useStyles = themedStyles(colors => StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingLeft: 16,
  },
  rowPressed: { backgroundColor: colors.card },
  details: { flex: 1, minHeight: 72, paddingVertical: 10, paddingRight: 16, gap: 4, justifyContent: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.separator },
  center: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title:   { flex: 1, color: colors.text, fontSize: 17, fontWeight: '600' },
  preview: { color: colors.muted, fontSize: 15 },
  time:    { color: colors.muted, fontSize: 13 },
}))
