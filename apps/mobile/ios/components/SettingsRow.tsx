import { themedStyles } from '../store/appearance'
import type { ComponentProps, ReactNode } from 'react'
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'

type Item = {
  title: string
  icon: ComponentProps<typeof Ionicons>['name']
  color: string
  onPress: () => void
  separator?: boolean
  disabled?: boolean
}

export function SettingsGroup({ children }: { children: ReactNode }) {
  const { s } = useStyles()
  return <View style={s.group}>{children}</View>
}

function Label({ icon, color, title, accent }: Omit<Item, 'onPress'> & { accent?: boolean }) {
  const { s, colors } = useStyles()
  return <>
    <View style={[s.icon, { backgroundColor: color }]}>
      <Ionicons name={icon} size={19} color={colors.onAccent} />
    </View>
    <Text style={[s.title, accent && s.accent]}>{title}</Text>
  </>
}

export function SettingsRow({
  separator, onPress, disabled, value, action, expanded, ...label
}: Item & { value?: string; action?: boolean; expanded?: boolean }) {
  const { s, colors } = useStyles()
  return <>
    {separator && <View style={s.separator} />}
    <Pressable accessibilityRole="button" accessibilityState={{ disabled, expanded }}
      disabled={disabled} onPress={onPress} style={({ pressed }) => [s.row, pressed && s.pressed]}>
      <Label {...label} accent={action} />
      {!!value && <Text numberOfLines={1} style={s.value}>{value}</Text>}
      {!action && <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={17} color={colors.muted} />}
    </Pressable>
  </>
}

export function SettingsSwitch({
  value, onChange, disabled, separator, ...label
}: Omit<Item, 'onPress'> & { value: boolean; onChange: (value: boolean) => void }) {
  const { s, colors } = useStyles()
  return <>
    {separator && <View style={s.separator} />}
    <View style={s.switchRow}>
      <Pressable disabled={disabled} onPress={() => onChange(!value)} accessible={false}
        style={({ pressed }) => [s.row, s.switchLabel, pressed && s.pressed]}>
        <Label {...label} />
      </Pressable>
      <Switch accessibilityLabel={label.title} value={value} disabled={disabled}
        onValueChange={onChange} trackColor={{ false: colors.track, true: '#30b968' }} />
    </View>
  </>
}

const useStyles = themedStyles(colors => StyleSheet.create({
  group: { backgroundColor: colors.card, borderRadius: 20, borderCurve: 'continuous', overflow: 'hidden' },
  row: { minHeight: 51, paddingHorizontal: 14, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 12 },
  switchRow: { flexDirection: 'row', alignItems: 'center', paddingRight: 14 },
  switchLabel: { flex: 1 },
  separator: { height: StyleSheet.hairlineWidth, marginLeft: 56, backgroundColor: colors.separator },
  pressed: { backgroundColor: colors.pressed },
  icon: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, color: colors.text, fontSize: 17 },
  value: { color: colors.secondary, fontSize: 16, maxWidth: '42%' },
  accent: { color: colors.accent },
}))
