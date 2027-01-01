import { themedStyles } from '../store/appearance'
import { type ComponentProps, memo, useMemo, useState } from 'react'
import { Ionicons } from '@expo/vector-icons'
import Animated from 'react-native-reanimated'
import { Alert, Platform, Pressable, View, Text, StyleSheet } from 'react-native'
import type { ChatMessage } from '../store/chat'
import { chatMediaPath } from '../modules/spiritchat-crypto-core'
import { MediaViewer, SaveAttachment } from './MediaViewer'
import { VoiceNote } from './VoiceNote'
import { MediaThumb } from './MediaThumb'

interface Props {
  msg: ChatMessage
  arrivalStyle?: ComponentProps<typeof Animated.View>['style']
  /** Long-press on the bubble — e.g. the chat screen's delete menu. */
  onLongPress?: (msg: ChatMessage) => void
}

function formatTime(epochMs: number): string {
  const d = new Date(epochMs)
  const hh = d.getHours().toString().padStart(2, '0')
  const mm = d.getMinutes().toString().padStart(2, '0')
  return `${hh}:${mm}`
}

// A transport acknowledgement is not a read receipt.
const delivery = {
  sending: { icon: 'ellipsis-horizontal', label: 'Отправляется', detail: 'Передаём сообщение…' },
  queued: { icon: 'time-outline', label: 'В очереди', detail: 'Сообщение сохранено на этом устройстве и ждёт отправки.' },
  relayAccepted: { icon: 'cloud-done-outline', label: 'Принято ретранслятором', detail: 'Сообщение передано дальше. Устройство собеседника ещё не подтвердило получение.' },
  peerAccepted: { icon: 'checkmark-done', label: 'Получено устройством', detail: 'Устройство собеседника приняло сообщение. Статус прочтения неизвестен.' },
  sent: { icon: 'checkmark', label: 'Отправлено', detail: 'Подтверждения получения нет.' },
} as const

function MessageBubbleBase({ msg, onLongPress, arrivalStyle }: Props) {
  const { s, colors } = useStyles()
  const status = msg.outgoing ? delivery[msg.status] : null
  const time = formatTime(msg.at)

  function showStatus() {
    if (!status) return
    const reason = msg.queueReason
    Alert.alert(status.label, status.detail, [
      ...(msg.status === 'queued' && reason ? [{ text: 'Подробнее', onPress: () => Alert.alert('Причина задержки', reason) }] : []),
      { text: 'Закрыть', style: 'cancel' },
    ])
  }

  const [viewing, setViewing] = useState(false)
  const media = useMemo(() => {
    if (!msg.media) return null
    try {
      const localPath = chatMediaPath(msg.media.localPath)
      return localPath ? { ...msg.media, localPath } : null
    } catch { return null }
  }, [msg.media])
  const isVoice = media && media.mime.startsWith('audio/') && !!media.localPath
  const isThumb = media && (media.mime.startsWith('image/') || media.mime.startsWith('video/')) && !!media.localPath
  const wrap = [s.wrap, msg.outgoing ? s.wrapMine : s.wrapOther]
  const contents = (
    <>
      <Pressable
        style={[
          s.bubble, msg.outgoing ? s.bubbleMine : s.bubbleOther,
          isThumb && s.bubbleThumb,
        ]}
        onPress={isThumb ? () => setViewing(true) : status && !media ? showStatus : undefined}
        accessibilityRole={isThumb || (status && !media) ? 'button' : undefined}
        accessibilityLabel={isThumb ? (media.mime.startsWith('video/') ? 'Открыть видео' : 'Открыть фото') : undefined}
        accessibilityHint={status && !media ? 'Показать статус сообщения' : undefined}
        onLongPress={onLongPress ? () => onLongPress(msg) : undefined}
        delayLongPress={350}
      >
        {msg.media && !media ? (
          <Text style={[s.text, msg.outgoing && s.mineText]}>Файл больше не доступен на устройстве</Text>
        ) : isVoice ? (
          <View style={s.voice}>
            <VoiceNote media={media} outgoing={msg.outgoing} />
            <SaveAttachment media={media} color={msg.outgoing ? colors.onAccent : colors.accent} />
          </View>
        ) : isThumb ? (
          <MediaThumb media={media} />
        ) : media ? (
          <><Text style={[s.text, msg.outgoing && s.mineText]}>{msg.text}</Text><SaveAttachment media={media} color={msg.outgoing ? colors.onAccent : colors.accent} /></>
        ) : (
          <Text style={[s.text, msg.outgoing && s.mineText]}>{msg.text}</Text>
        )}
        <Pressable style={[s.meta, isThumb && s.metaThumb]} disabled={!status}
          onPress={showStatus} hitSlop={5}
          accessibilityRole={status ? 'button' : undefined}
          accessibilityLabel={status ? time + ', ' + status.label : time}>
          <Text style={[s.time, (msg.outgoing || isThumb) && s.lightTime]}>{time}</Text>
          {status && <Ionicons name={status.icon} size={16} color={colors.onAccent} />}
        </Pressable>
      </Pressable>
      {viewing && media && <MediaViewer media={media} onClose={() => setViewing(false)} />}
    </>
  )
  // Keep the wrapper type stable when another message arrives, including
  // while a voice note is playing or a media viewer is open.
  return Platform.OS === 'ios'
    ? <Animated.View style={[wrap, arrivalStyle ?? s.still]}>{contents}</Animated.View>
    : <View style={wrap}>{contents}</View>
}

export const MessageBubble = memo(MessageBubbleBase)

const useStyles = themedStyles(colors => StyleSheet.create({
  wrap:      { paddingHorizontal: 10, marginVertical: 2, maxWidth: '100%' },
  still: { opacity: 1, transform: [{ translateY: 0 }] },
  wrapMine:  { alignItems: 'flex-end' },
  wrapOther: { alignItems: 'flex-start' },
  bubble: {
    maxWidth: '78%', borderRadius: 18, paddingHorizontal: 12, paddingVertical: 7,
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', columnGap: 6, rowGap: 2,
  },
  voice: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bubbleThumb: { padding: 3, gap: 0 },
  bubbleMine:  { backgroundColor: colors.bubble, borderBottomRightRadius: 5 },
  bubbleOther: { backgroundColor: colors.card, borderBottomLeftRadius: 5 },
  mineText: { color: colors.onAccent },
  text: { color: colors.text, fontSize: 16, lineHeight: 21 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 3, marginLeft: 'auto' },
  metaThumb: {
    position: 'absolute', right: 8, bottom: 8,
    backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 10,
    paddingHorizontal: 6, paddingVertical: 2,
  },
  time: { color: colors.secondary, fontSize: 11, fontVariant: ['tabular-nums'] },
  lightTime: { color: 'rgba(255,255,255,0.87)' },
}))
