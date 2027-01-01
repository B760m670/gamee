import { useCallback, useRef, useState, type ComponentProps } from 'react'
import { Alert, AppState, type NativeSyntheticEvent, type ViewProps } from 'react-native'
import { requireNativeView, requireOptionalNativeModule } from 'expo'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useProfileStore } from '../store/profile'
import {
  hasMicrophonePermission, requestMicrophonePermission, voiceRecordingStart,
  voiceRecordingCancel, voiceRecordingStop,
} from '../modules/spiritchat-crypto-core'

type Props = ComponentProps<typeof import('./ChatInputBar').ChatInputBar>
type Action = NativeSyntheticEvent<{ key: string; value: string }>
interface ComposerProps extends ViewProps {
  recording: boolean
  canRecord: boolean
  onComposerAction: (e: Action) => void
  onComposerHeight: (e: NativeSyntheticEvent<{ height: number }>) => void
}

const Surface = requireOptionalNativeModule('SpiritComposer')
  ? requireNativeView<ComposerProps>('SpiritComposer') : null

function Composer({ account, onSend, onSendVoice, onAttach }: Props & { account: string }) {
  const [height, setHeight] = useState(50)
  const [recording, setRecording] = useState(false)
  const focused = useRef(false)
  const attempt = useRef(0)
  const started = useRef<number | null>(null)
  function active() { return focused.current && useProfileStore.getState().fingerprint === account }

  const cancel = useCallback(() => {
    attempt.current++
    if (started.current !== null) {
      started.current = null
      voiceRecordingCancel()
      setRecording(false)
    }
  }, [])

  useFocusEffect(useCallback(() => {
    focused.current = true
    const listener = AppState.addEventListener('change', state => { if (state !== 'active') cancel() })
    return () => { focused.current = false; listener.remove(); cancel() }
  }, [cancel]))

  async function handle({ nativeEvent: { key, value } }: Action) {
    if (!active()) return
    if (key === 'send' && value.trim()) { onSend(value); return }
    if (key === 'attach') { onAttach?.(); return }
    if (key === 'cancel') { cancel(); return }
    if (key === 'start' && onSendVoice && started.current === null) {
      const token = ++attempt.current
      try {
        const granted = hasMicrophonePermission() || await requestMicrophonePermission()
        if (!active() || attempt.current !== token) return
        if (!granted) { Alert.alert('Разрешите доступ к микрофону в настройках iPhone'); return }
        voiceRecordingStart()
        started.current = Date.now()
        setRecording(true)
      } catch {
        if (active() && attempt.current === token) Alert.alert('Не удалось начать запись')
      }
    } else if (key === 'stop') {
      attempt.current++
      if (started.current === null) return
      // Cancel before stop clears the recorder URL, so an accidental tap
      // doesn't leave a recording behind in Caches.
      if (Date.now() - started.current < 500) { cancel(); return }
      started.current = null
      setRecording(false)
      const result = voiceRecordingStop()
      if (result && result.durationMs >= 500) onSendVoice?.(result.fileUri, result.durationMs)
    }
  }

  return Surface && <Surface style={{ height }} recording={recording} canRecord={!!onSendVoice}
    onComposerAction={handle}
    onComposerHeight={({ nativeEvent }) => setHeight(Math.max(50, Math.min(256, nativeEvent.height)))} />
}

function AccountComposer(props: Props) {
  const account = useProfileStore(s => s.fingerprint)
  const { userId, groupId } = useLocalSearchParams<{ userId?: string; groupId?: string }>()
  return <Composer key={JSON.stringify([account, userId, groupId])} account={account} {...props} />
}

export const ChatInputBar = Surface ? AccountComposer : require('./ChatInputBar.tsx').ChatInputBar
