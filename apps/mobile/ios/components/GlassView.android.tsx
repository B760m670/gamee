import { StyleSheet, View } from 'react-native'
import type { GlassViewProps } from 'expo-glass-effect'

// Expo renders a plain View on Android. Supply the dark surface and
// fine edge for floating controls over photos, lists and the camera.
export function GlassView({
  glassEffectStyle, isInteractive, colorScheme, tintColor, style, ...props
}: GlassViewProps) {
  return <View {...props} style={[styles.surface, style]} />
}

const styles = StyleSheet.create({
  surface: {
    backgroundColor: 'rgba(32,32,36,0.93)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.22)',
    overflow: 'hidden',
  },
})
