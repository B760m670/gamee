import { themedStyles } from '../store/appearance'
import { useEffect, useRef, useState } from 'react'
import { Platform, View, TextInput, Pressable, Text, StyleSheet } from 'react-native'
import Animated, { ReduceMotion, ZoomIn } from 'react-native-reanimated'
import { Ionicons } from '@expo/vector-icons'
import {
  voiceRecordingStart, voiceRecordingStop, voiceRecordingCancel,
  hasMicrophonePermission, requestMicrophonePermission,
} from '../modules/spiritchat-crypto-core'

interface Props {
  onSend: (text: string) => void
  /** Called with a recorded voice note's file URL and duration once the
   *  mic button is released (unless the recording was too short). */
  onSendVoice?: (fileUri: string, durationMs: number) => void
  onAttach?: () => void
}

/** Recordings shorter than this are treated as an accidental tap. */
const MIN_VOICE_MS = 500
const arrow = <Ionicons name="arrow-up" size={22} color="#fff" />
const sendIcon = Platform.OS === 'ios'
  ? <Animated.View entering={ZoomIn.duration(140).reduceMotion(ReduceMotion.System)} pointerEvents="none">{arrow}</Animated.View>
  : arrow

export function ChatInputBar({ onSend, onSendVoice, onAttach }: Props) {
  const { s, colors } = useStyles()
  const [text, setText] = useState('')
  const [recording, setRecording] = useState(false)
  const holding = useRef(false)
  const recordingNow = useRef(false)
  useEffect(() => () => {
    holding.current = false
    if (recordingNow.current) voiceRecordingCancel()
  }, [])
  const canSend = text.trim().length > 0

  function handleSend() {
    if (!canSend) return
    onSend(text)
    setText('')
  }

  async function startRecording() {
    if (!onSendVoice || recordingNow.current) return
    holding.current = true
    try {
      if (!hasMicrophonePermission()) {
        const granted = await requestMicrophonePermission()
        if (!granted || !holding.current) return
      }
      voiceRecordingStart()
      recordingNow.current = true
      setRecording(true)
    } catch {
      setRecording(false)
    }
  }

  function stopRecording() {
    holding.current = false
    if (!recordingNow.current) return
    recordingNow.current = false
    setRecording(false)
    const result = voiceRecordingStop()
    if (result && result.durationMs >= MIN_VOICE_MS) {
      onSendVoice?.(result.fileUri, result.durationMs)
    } else {
      voiceRecordingCancel()
    }
  }

  return (
    <View style={s.row}>
      <Pressable onPress={onAttach} hitSlop={8} style={s.attach}>
        <Ionicons name="add" size={26} color={colors.muted} />
      </Pressable>
      <View style={[s.field, recording && s.fieldRecording]}>
        {recording ? (
          <View style={s.recordingRow}>
            <View style={s.recDot} />
            <Text style={s.recText}>Идёт запись… отпустите, чтобы отправить</Text>
          </View>
        ) : (
          <TextInput
            style={s.input}
            value={text}
            onChangeText={setText}
            placeholder="Сообщение"
            placeholderTextColor={colors.muted}
            multiline
          />
        )}
      </View>
      {canSend ? (
        <Pressable onPress={handleSend} style={s.send} accessibilityRole="button" accessibilityLabel="Отправить сообщение">
          {sendIcon}
        </Pressable>
      ) : (
        <Pressable
          onPressIn={startRecording}
          onPressOut={stopRecording}
          disabled={!onSendVoice}
          style={[s.send, recording ? s.sendRecording : s.sendMic]}
        >
          <Ionicons name={recording ? 'mic' : 'mic-outline'} size={22} color={recording ? colors.onAccent : colors.text} />
        </Pressable>
      )}
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 8,
    paddingHorizontal: 10, paddingTop: 8,
  },
  attach: { paddingBottom: 6 },
  field: {
    flex: 1, backgroundColor: colors.card, borderRadius: 20,
    paddingHorizontal: 14, paddingVertical: 8, minHeight: 38, justifyContent: 'center',
  },
  fieldRecording: { backgroundColor: colors.errorPanel },
  input:   { color: colors.text, fontSize: 16, maxHeight: 120, padding: 0 },
  recordingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recDot:  { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.danger },
  recText: { color: colors.danger, fontSize: 14 },
  send: {
    width: 38, height: 38, borderRadius: 19, backgroundColor: colors.primary,
    alignItems: 'center', justifyContent: 'center',
  },
  sendMic: { backgroundColor: colors.pressed },
  sendRecording: { backgroundColor: colors.danger },
}))
