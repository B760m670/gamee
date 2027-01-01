import { themedStyles } from '../../store/appearance'
import { useState } from 'react'
import { View, Text, Pressable, ScrollView, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { GlassView } from '../../components/GlassView'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { SettingsGroup, SettingsRow, SettingsSwitch } from '../../components/SettingsRow'
import {
  mixRelayParticipationEnabled,
  setMixRelayParticipationEnabled,
  mixDummyTrafficBytesPerHourEstimate,
  allowsDirectDelivery,
  setAllowsDirectDelivery,
} from '../../modules/spiritchat-crypto-core'

const BTN_H = 42

function formatBytesPerHour(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б/ч`
  return `${(bytes / 1024).toFixed(0)} КБ/ч`
}

export default function PrivacyScreen() {
  const { s, colors } = useStyles()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const [mixRelayEnabled, setMixRelayEnabled] = useState(() => mixRelayParticipationEnabled())
  const [trafficEstimate] = useState(() => mixDummyTrafficBytesPerHourEstimate())

  const [directAllowed, setDirectAllowed] = useState(() => allowsDirectDelivery())

  const toggleMixRelay = (value: boolean) => {
    setMixRelayParticipationEnabled(value)
    setMixRelayEnabled(value)
  }

  const toggleDirect = (value: boolean) => {
    setAllowsDirectDelivery(value)
    setDirectAllowed(value)
  }

  return (
    <View style={s.root}>
      {/* Nav */}
      <View style={[s.nav, { paddingTop: insets.top + 8 }]}>
        <Pressable onPress={() => router.back()} style={s.backWrap} accessibilityLabel="Назад" accessibilityRole="button">
          <GlassView style={s.backBtn} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </GlassView>
        </Pressable>
        <Text style={s.navTitle}>Конфиденциальность</Text>
        <View style={s.navSpacer} />
      </View>

      {/* Rows */}
      <ScrollView contentContainerStyle={[s.content, { paddingBottom: insets.bottom + 24 }]}>
        <SettingsGroup>
          <SettingsRow title="Облачный пароль" icon="shield-checkmark" color="#8b5cf6"
            onPress={() => router.push('/settings/cloud-password')} />
          <SettingsRow title="Заблокированные" icon="ban" color={colors.danger} separator
            onPress={() => router.push('/settings/blocked')} />
        </SettingsGroup>

        <View style={s.section}>
          <SettingsGroup>
            <SettingsSwitch title="Разрешить прямую доставку" icon="flash" color="#ed941b"
              value={directAllowed} onChange={toggleDirect} />
          </SettingsGroup>
          <Text style={s.hint}>
            Для первого сообщения собеседник должен быть в сети. При прямой отправке виден факт связи. Разрешение действует для всех аккаунтов и сообщений в очереди.
          </Text>
        </View>

        <View style={s.section}>
          <SettingsGroup>
            <SettingsSwitch title="Ретрансляция сообщений" icon="git-network" color="#0eacb8"
              value={mixRelayEnabled} onChange={toggleMixRelay} />
          </SettingsGroup>
          <Text style={s.hint}>
            Пока приложение открыто и телефон заряжается, он помогает передавать чужие зашифрованные сообщения. Фоновый трафик около {formatBytesPerHour(trafficEstimate)} без учёта переписки.
          </Text>
        </View>
      </ScrollView>
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },

  nav: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  backWrap:  { zIndex: 1 },
  backBtn: {
    width: BTN_H, height: BTN_H, borderRadius: BTN_H / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  navTitle:  { flex: 1, color: colors.text, fontSize: 17, fontWeight: '600', textAlign: 'center' },
  navSpacer: { width: BTN_H },

  content: { paddingHorizontal: 16, paddingTop: 20 },

  section: { marginTop: 24 },
  hint: { marginTop: 8, marginHorizontal: 14, fontSize: 13, lineHeight: 18, color: colors.secondary },
}))
