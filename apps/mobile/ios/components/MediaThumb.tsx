import { memo, useState } from 'react'
import { Ionicons } from '@expo/vector-icons'
import { StyleSheet, View, Text } from 'react-native'
import { Image } from 'expo-image'
import { useVideoPlayer, VideoView } from 'expo-video'
import type { ChatMedia } from '../store/chat'

interface Props {
  media: ChatMedia
}

const MAX_W = 240
const MAX_H = 320

/** Inline photo bubble, sized to the image's own aspect ratio once loaded. */
function ImageThumb({ media }: { media: ChatMedia }) {
  const [ratio, setRatio] = useState(1)
  const [failed, setFailed] = useState(false)
  if (failed) return <Text style={{ color: '#fff', padding: 28 }}>Открыть фото</Text>
  const width = MAX_W
  const height = Math.min(MAX_H, Math.round(MAX_W / ratio))
  return (
    <Image
      source={{ uri: media.localPath }}
      style={[s.media, { width, height }]}
      contentFit="cover"
      transition={150}
      onError={() => setFailed(true)}
      onLoad={e => {
        const { width: w, height: h } = e.source
        if (w > 0 && h > 0) setRatio(w / h)
      }}
    />
  )
}

// Let the bubble handle both tap and long press, including on Android.
function VideoThumb({ media }: { media: ChatMedia }) {
  const player = useVideoPlayer(media.localPath)
  return (
    <View pointerEvents="none" style={[s.media, s.video]}>
      <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="cover"
        surfaceType="textureView" nativeControls={false} />
      <Ionicons name="play-circle" size={54} color="#fff" style={s.play} />
    </View>
  )
}

/**
 * Renders a downloaded photo or video attachment inside a message bubble.
 * The bytes arrived E2E-encrypted over content-addressed blobs and were
 * decrypted to `localPath` on disk — here they're just a local file.
 */
function MediaThumbBase({ media }: Props) {
  if (media.mime.startsWith('video/')) return <VideoThumb media={media} />
  return <ImageThumb media={media} />
}

export const MediaThumb = memo(MediaThumbBase)

const s = StyleSheet.create({
  video: { width: MAX_W, height: 158, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  play: { borderRadius: 28, backgroundColor: 'rgba(0,0,0,0.4)' },
  media: { borderRadius: 12, backgroundColor: '#000' },
})
