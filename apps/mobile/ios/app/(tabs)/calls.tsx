import { themedStyles } from '../../store/appearance'
import { NativeHome, hasNativeHome } from '../../components/NativeHome'
import { View, Text, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'

export default function CallsScreen() {
  const { s: styles, colors } = useStyles()
  const insets = useSafeAreaInsets()
  if (hasNativeHome) return (
    <View style={[styles.root, { paddingTop: insets.top }]}><NativeHome page="calls" /></View>
  )
  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Text style={styles.title}>Звонки</Text>
      </View>
      <View style={styles.empty}>
        <Ionicons name="call-outline" size={48} color={colors.muted} />
        <Text style={styles.emptyText}>Звонки пока недоступны</Text>
      </View>
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root:      { flex: 1, backgroundColor: colors.background },
  header:    { paddingHorizontal: 16, paddingVertical: 14 },
  title:     { color: colors.text, fontSize: 28, fontWeight: '700' },
  empty:     { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  emptyText: { color: colors.secondary, fontSize: 16 },
}))
