import { useRef, useState } from 'react'
import { ActivityIndicator, Alert, Linking, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useEvent } from 'expo'
import { Image } from 'expo-image'
import { useVideoPlayer, VideoView } from 'expo-video'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, { useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { chatSaveMedia } from '../modules/spiritchat-crypto-core'
import type { ChatMedia } from '../store/chat'

function useSave(media: ChatMedia) {
  const locked = useRef(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  async function save(gallery: boolean) {
    if (locked.current) return
    locked.current = true
    setSaving(true)
    setNotice('')
    try {
      const result = await chatSaveMedia(media.localPath, media.mime, gallery)
      if (result === 'gallery') setNotice(Platform.OS === 'ios' ? 'Сохранено в «Фото»' : 'Сохранено в галерею')
      if (result === 'files') setNotice('Файл сохранён')
    } catch (error) {
      if ((error as { code?: string })?.code === 'E_PHOTOS') {
        Alert.alert('Нет доступа к «Фото»', 'Разреши добавление фото и видео в настройках или сохрани вложение в «Файлы».', [
          { text: 'Закрыть', style: 'cancel' },
          { text: 'Настройки', onPress: () => { void Linking.openSettings() } },
        ])
      } else {
        Alert.alert('Не удалось сохранить', gallery ? 'Попробуй сохранить в «Файлы».' : 'Проверь доступ к папке и свободное место на устройстве.')
      }
    } finally {
      locked.current = false
      setSaving(false)
    }
  }
  return { save, saving, notice }
}

export function SaveAttachment({ media, color }: { media: ChatMedia; color: string }) {
  const { save, saving, notice } = useSave(media)
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={notice || 'Сохранить в Файлы'}
      style={s.icon} onPress={() => save(false)} disabled={saving}>
      {saving ? <ActivityIndicator color={color} /> :
        <Ionicons name={notice ? 'checkmark' : 'download-outline'} size={22} color={color} />}
    </Pressable>
  )
}

function Photo({ uri }: { uri: string }) {
  const [failed, setFailed] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const scale = useSharedValue(1)
  const start = useSharedValue(1)
  const x = useSharedValue(0)
  const y = useSharedValue(0)
  function move(dx: number, dy: number) {
    'worklet'
    const maxX = size.width * (scale.value - 1) / 2
    const maxY = size.height * (scale.value - 1) / 2
    x.value = Math.max(-maxX, Math.min(maxX, x.value + dx))
    y.value = Math.max(-maxY, Math.min(maxY, y.value + dy))
  }
  const pinch = Gesture.Pinch().onStart(() => { start.value = scale.value }).onUpdate(e => {
    scale.value = Math.max(1, Math.min(5, start.value * e.scale))
    move(0, 0)
  })
  const pan = Gesture.Pan().averageTouches(true).onChange(e => move(e.changeX, e.changeY))
  const zoom = Gesture.Tap().numberOfTaps(2).onEnd(e => {
    scale.value = scale.value > 1 ? 1 : 2.5
    move((size.width / 2 - e.x) * (scale.value - 1), (size.height / 2 - e.y) * (scale.value - 1))
  })
  const transform = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }))
  if (failed) return <Text style={s.text}>Не удалось открыть фото</Text>
  return (
    <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, zoom)}>
      <View style={StyleSheet.absoluteFill} onLayout={e => setSize(e.nativeEvent.layout)}>
        <Animated.View style={[StyleSheet.absoluteFill, transform]}>
          <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="contain" onError={() => setFailed(true)} />
        </Animated.View>
      </View>
    </GestureDetector>
  )
}

function Movie({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, p => p.play())
  const { status } = useEvent(player, 'statusChange', { status: player.status })
  if (status === 'error') return <Text style={s.text}>Не удалось воспроизвести видео</Text>
  return (
    <>
      <VideoView style={StyleSheet.absoluteFill} player={player} nativeControls contentFit="contain" />
      {status === 'loading' && <ActivityIndicator color="#fff" pointerEvents="none" />}
    </>
  )
}

export function MediaViewer({ media, onClose }: { media: ChatMedia, onClose: () => void }) {
  const insets = useSafeAreaInsets()
  const video = media.mime.startsWith('video/')
  const { save, saving, notice } = useSave(media)
  const canSaveToGallery = Platform.OS === 'ios' || (Platform.OS === 'android' && Number(Platform.Version) >= 29)
  return (
    <Modal backdropColor="#000000" visible animationType="fade" presentationStyle="fullScreen" onRequestClose={() => { if (!saving) onClose() }}>
      <GestureHandlerRootView style={[s.root, { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 12) }]}>
        <View style={s.header}>
          <Text style={s.title}>{video ? 'Видео' : 'Фото'}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="Закрыть" onPress={onClose} disabled={saving} style={s.icon}>
            <Ionicons name="close" size={27} color="#fff" />
          </Pressable>
        </View>
        <View style={s.stage}>
          {video ? <Movie uri={media.localPath} /> : <Photo uri={media.localPath} />}
        </View>
        <View style={s.notice} accessibilityLiveRegion="polite">
          {saving ? <ActivityIndicator color="#fff" /> : <Text style={s.text}>{notice}</Text>}
        </View>
        <View style={s.actions}>
          {canSaveToGallery && (
            <Pressable accessibilityRole="button" style={[s.button, s.primary]} onPress={() => save(true)} disabled={saving}>
              <Ionicons name="download-outline" size={19} color="#fff" />
              <Text style={s.label}>{Platform.OS === 'ios' ? 'Сохранить в Фото' : 'В галерею'}</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" style={s.button} onPress={() => save(false)} disabled={saving}>
            <Ionicons name="folder-outline" size={19} color="#fff" />
            <Text style={s.label}>В Файлы</Text>
          </Pressable>
        </View>
      </GestureHandlerRootView>
    </Modal>
  )
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 20, paddingRight: 10, height: 54 },
  title: { color: '#fff', fontSize: 18, fontWeight: '600' },
  icon: { width: 44, height: 44, justifyContent: 'center', alignItems: 'center' },
  stage: { flex: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  notice: { alignItems: 'center', justifyContent: 'center', minHeight: 40 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, paddingHorizontal: 10 },
  button: { minHeight: 46, paddingHorizontal: 14, flexDirection: 'row', gap: 6, borderRadius: 24, alignItems: 'center', backgroundColor: '#262629' },
  primary: { backgroundColor: '#1367da' },
  label: { fontWeight: '600', fontSize: 15, color: '#fff', flexShrink: 1 },
  text: { color: '#eee', fontSize: 15 },
})
