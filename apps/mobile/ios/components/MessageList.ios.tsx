import { usePalette } from '../store/appearance'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import { Alert, type NativeSyntheticEvent, type ViewProps } from 'react-native'
import { requireNativeView, requireOptionalNativeModule, useEventListener } from 'expo'
import { useVideoPlayer } from 'expo-video'
import { useFocusEffect } from 'expo-router'
import { chatMediaPath, chatSaveMedia } from '../modules/spiritchat-crypto-core'
import type { ChatMedia } from '../store/chat'
import { useProfileStore } from '../store/profile'
import { chatPage, pageSize, receipts } from '../utils/chatRows.ios'
import { MediaViewer } from './MediaViewer'

type Props = ComponentProps<typeof import('./MessageList').MessageList>
type Action = NativeSyntheticEvent<{ key: string; id: string }>
interface TimelineProps extends ViewProps {
  rows: ReturnType<typeof chatPage>['rows']
  ready: boolean
  more: boolean
  newer: boolean
  allowDelete: boolean
  playing: string
  onMessageAction: (e: Action) => void
}

const Surface = requireOptionalNativeModule('SpiritTimeline')
  ? requireNativeView<TimelineProps>('SpiritTimeline') : null

function resolve(media: ChatMedia) {
  try { return chatMediaPath(media.localPath) ?? '' } catch { return '' }
}

function Timeline({ account, messages, ready, onLongPress }: Props & { account: string }) {
  const colors = usePalette()
  const [start, setStart] = useState<number | null>(null)
  const previous = useRef(messages.at(-1)?.localId)
  useEffect(() => {
    const last = messages.at(-1)
    if (last?.outgoing && last.localId !== previous.current && messages.at(-2)?.localId === previous.current) {
      setStart(null)
    }
    previous.current = last?.localId
  }, [messages])
  const [viewing, setViewing] = useState<ChatMedia | null>(null)
  const [voice, setVoice] = useState('')
  const player = useVideoPlayer(null)
  const focused = useRef(false)
  const playback = useRef(0)
  const loaded = useRef('')
  const saving = useRef(false)
  const paths = useRef(new WeakMap<ChatMedia, string>())
  const page = useMemo(() => chatPage(messages, start, media => {
    const path = paths.current.get(media) ?? resolve(media)
    if (path) paths.current.set(media, path)
    return path
  }), [messages, start])

  function active() { return focused.current && useProfileStore.getState().fingerprint === account }
  const stop = useCallback(() => {
    playback.current++
    loaded.current = ''
    try { player.pause() } catch { /* unmounted player */ }
    setVoice('')
  }, [player])
  useFocusEffect(useCallback(() => {
    focused.current = true
    return () => { focused.current = false; stop() }
  }, [stop]))
  useEventListener(player, 'playToEnd', stop)
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'error' && active() && voice) {
      stop()
      Alert.alert('Не удалось воспроизвести запись')
    }
  })
  useEffect(() => { if (voice && !page.byId.has(voice)) stop() }, [page, voice, stop])

  async function handle({ nativeEvent: { key, id } }: Action) {
    if (!active()) return
    if (key === 'older') {
      if (page.rows[0]?.id === id && page.offset) setStart(Math.max(0, page.offset - pageSize))
      return
    }
    if (key === 'newer' || key === 'latest') {
      if (page.rows.at(-1)?.id === id && page.newer) setStart(key === 'latest' ? null : page.next)
      return
    }
    const message = page.byId.get(id)
    if (!message) return
    if (key === 'delete') { onLongPress?.(message); return }
    if (key === 'status' && message.outgoing) {
      const receipt = receipts[message.status]
      const reason = message.queueReason
      if (receipt) Alert.alert(receipt[0], receipt[1], [
        ...(message.status === 'queued' && reason ? [{ text: 'Подробнее', onPress: () => Alert.alert('Причина задержки', reason) }] : []),
        { text: 'Закрыть', style: 'cancel' },
      ])
      return
    }
    const media = message.media
    if (!media) return
    const localPath = resolve(media)
    if (!localPath) { Alert.alert('Файл больше не доступен на устройстве'); return }
    if (key === 'save' && !saving.current) {
      saving.current = true
      try {
        const result = await chatSaveMedia(localPath, media.mime, false)
        if (result === 'files' && active()) Alert.alert('Файл сохранён')
      } catch {
        if (active()) Alert.alert('Не удалось сохранить файл')
      } finally { saving.current = false }
    } else if (key === 'open') {
      if (media.mime.startsWith('audio/')) {
        const token = ++playback.current
        if (voice === id) {
          player.pause()
          setVoice('')
          return
        }
        player.pause()
        setVoice(id)
        try {
          if (loaded.current !== localPath) {
            loaded.current = ''
            await player.replaceAsync(localPath)
          }
          if (active() && playback.current === token) {
            loaded.current = localPath
            player.play()
          }
        } catch {
          if (active() && playback.current === token) { stop(); Alert.alert('Не удалось воспроизвести запись') }
        }
      } else if (/^(image|video)\//.test(media.mime)) {
        stop()
        setViewing({ ...media, localPath })
      }
    }
  }

  if (!Surface) return null
  return <>
    <Surface rows={page.rows} ready={ready} more={page.offset > 0} newer={page.newer}
      allowDelete={!!onLongPress} playing={voice} onMessageAction={handle}
      style={{ flex: 1, backgroundColor: colors.background }} />
    {viewing && <MediaViewer media={viewing} onClose={() => setViewing(null)} />}
  </>
}

function AccountTimeline(props: Props) {
  const account = useProfileStore(s => s.fingerprint)
  return <Timeline key={account} account={account} {...props} />
}

// Exact extension selects the existing shared implementation on older binaries.
export const MessageList = Surface ? memo(AccountTimeline) : require('./MessageList.tsx').MessageList
