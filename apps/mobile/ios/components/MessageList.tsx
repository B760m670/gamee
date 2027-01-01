import { themedStyles } from '../store/appearance'
import { memo, useCallback, useLayoutEffect, useRef } from 'react'
import { Platform, StyleSheet, Text, View, VirtualizedList, type ListRenderItemInfo } from 'react-native'
import { Easing, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated'
import type { ChatMessage } from '../store/chat'
import { appendedTo, messageCount, newestFirst, type Tail } from '../utils/timeline'
import { MessageBubble } from './MessageBubble'

interface Props {
  messages: readonly ChatMessage[]
  ready: boolean
  onLongPress?: (msg: ChatMessage) => void
}

const keyFor = (message: ChatMessage) => message.localId
const arrival = { duration: 160, easing: Easing.out(Easing.cubic), reduceMotion: ReduceMotion.System }

function AnimatedTimeline(props: Props) {
  const { messages, ready } = props
  // One animation per mounted timeline, independent of the number of cells.
  // Never start one from a row mount (virtualization remounts old rows).
  const previous = useRef<Tail>({ count: 0, ready: false })
  const reducedMotion = useReducedMotion()
  const progress = useSharedValue(1)
  const latestStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: 9 * (1 - progress.value) }],
    opacity: 0.55 + 0.45 * progress.value,
  }))
  useLayoutEffect(() => {
    const lastId = newestFirst(messages, 0)?.localId
    if (!reducedMotion && appendedTo(previous.current, messages, ready)) {
      progress.value = 0
      progress.value = withTiming(1, arrival)
    } else if (previous.current.lastId !== lastId) {
      progress.value = 1
    }
    previous.current = { count: messages.length, lastId, ready }
  }, [messages, ready, progress, reducedMotion])

  return <Timeline {...props} latestStyle={latestStyle} />
}

function Timeline({ messages, ready, onLongPress, latestStyle }: Props & {
  latestStyle?: ReturnType<typeof useAnimatedStyle>
}) {
  const { s } = useStyles()
  const renderItem = useCallback(({ item, index }: ListRenderItemInfo<ChatMessage>) => (
    <MessageBubble msg={item} onLongPress={onLongPress} arrivalStyle={index === 0 ? latestStyle : undefined} />
  ), [onLongPress, latestStyle])

  return (
    <VirtualizedList<ChatMessage>
      data={messages}
      getItem={newestFirst}
      getItemCount={messageCount}
      keyExtractor={keyFor}
      renderItem={renderItem}
      inverted
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerStyle={s.content}
      ListEmptyComponent={ready ? (
        <View style={s.emptyChat}>
          <Text style={s.emptyText}>Нет сообщений. Напишите первым!</Text>
        </View>
      ) : null}
    />
  )
}

// Our Android paired runs showed higher frame times with the extra animation
// during input. Keep list virtualization without registering a worklet there.
export const MessageList = memo<Props>(Platform.OS === 'ios' ? AnimatedTimeline : Timeline)

const useStyles = themedStyles(colors => StyleSheet.create({
  content: { paddingVertical: 10 },
  emptyChat: { alignItems: 'center', paddingTop: 60 },
  emptyText: { color: colors.muted, fontSize: 15 },
}))
