import { themedStyles } from '../store/appearance'
import { View, TextInput, Pressable, Text, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'

interface Props {
  value: string
  onChangeText: (t: string) => void
  onCancel: () => void
  autoFocus?: boolean
}

export function SearchBar({ value, onChangeText, onCancel, autoFocus }: Props) {
  const { s, colors } = useStyles()
  return (
    <View style={s.row}>
      <View style={s.field}>
        <Ionicons name="search" size={18} color={colors.muted} />
        <TextInput
          style={s.input}
          value={value}
          onChangeText={onChangeText}
          placeholder="Поиск"
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus={autoFocus}
          returnKeyType="search"
          accessibilityRole="search"
        />
        {value.length > 0 ? (
          <Pressable onPress={() => onChangeText('')} hitSlop={8}>
            <Ionicons name="close-circle" size={18} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>
      <Pressable onPress={onCancel} hitSlop={8}>
        <Text style={s.cancel}>Отмена</Text>
      </Pressable>
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  row: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    paddingHorizontal: 16, paddingVertical: 8,
  },
  field: {
    flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: colors.card, borderRadius: 12,
    paddingHorizontal: 12, height: 38,
  },
  input:  { flex: 1, color: colors.text, fontSize: 16, height: '100%', padding: 0 },
  cancel: { color: colors.accent, fontSize: 16 },
}))
