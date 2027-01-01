import { themedStyles } from '../../store/appearance'
import { chooseAppearance } from '../../store/appearance'
import { NativeHome, hasNativeHome } from '../../components/NativeHome'
import { UpdatesRow } from '../../components/AndroidUpdates'
import { useState } from 'react'
import {
  View, Text, Pressable, StyleSheet,
} from 'react-native'
import Animated, {
  Extrapolation, interpolate, useAnimatedScrollHandler, useAnimatedStyle, useReducedMotion, useSharedValue,
} from 'react-native-reanimated'
import { GlassView } from '../../components/GlassView'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useProfileStore } from '../../store/profile'
import { Avatar } from '../../components/Avatar'
import { SettingsGroup, SettingsRow, SettingsSwitch } from '../../components/SettingsRow'
import { QrCodeModal } from '../../components/QrCodeModal'
import { useAvatarUpload } from '../../hooks/useAvatarUpload'
import { AvatarEditorModal } from '../../components/AvatarEditorModal'

const AVATAR_SIZE = 100
const BTN_H       = 44

export default function SettingsScreen() {
  const { s, colors } = useStyles()
  const insets = useSafeAreaInsets()
  const router  = useRouter()
  const displayName = useProfileStore(s => s.displayName)
  const username = useProfileStore(s => s.username)
  const fingerprint = useProfileStore(s => s.fingerprint)
  const avatarLocalPath = useProfileStore(s => s.avatarLocalPath)
  const count = useProfileStore(s => s.accounts.length)
  const { pickAndUpload, uploading, error, editorUri, handleEditorDone, handleEditorCancel } = useAvatarUpload()

  const [qrVisible, setQrVisible] = useState(false)

  const offset = useSharedValue(0)
  const reducedMotion = useReducedMotion()
  const onScroll = useAnimatedScrollHandler(event => { offset.value = event.contentOffset.y })
  const photoMotion = useAnimatedStyle(() => ({
    transform: [{ scale: reducedMotion ? 1 : interpolate(
      offset.value, [-90, 0, 100], [1.12, 1, 0.88], Extrapolation.CLAMP,
    ) }],
  }))

  const photoLabel = avatarLocalPath ? 'Изменить фото' : 'Выбрать фотографию'

  return (
    <View style={s.root}>
      {hasNativeHome ? (
        <View style={{ flex: 1, paddingTop: insets.top }}>
          <NativeHome page="settings"
            profile={{ name: displayName, username: username || '', avatar: avatarLocalPath || '',
              fingerprint, light: colors.mode === 'light', accounts: count, uploading, error: error || '' }}
            onAction={action => {
              switch (action) {
                case 'qr': setQrVisible(true); break
                case 'edit': router.push('/settings/edit-profile'); break
                case 'photo': if (!uploading) void pickAndUpload(); break
                case 'username': router.push('/settings/username'); break
                case 'accounts': router.push('/settings/accounts'); break
                case 'light': case 'dark': void chooseAppearance(action); break
                case 'privacy': router.push('/settings/privacy'); break
                case 'network': router.push('/settings/network'); break
              }
            }}
          />
        </View>
      ) : <Animated.ScrollView
        onScroll={reducedMotion ? undefined : onScroll}
        scrollEventThrottle={16}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={{ paddingTop: insets.top + 10, paddingHorizontal: 16, paddingBottom: insets.bottom + 96 }}
        showsVerticalScrollIndicator={false}
      >
        <View style={s.profile}>
          <View style={s.toolbar}>
            <Pressable onPress={() => setQrVisible(true)} accessibilityRole="button" accessibilityLabel="Мой QR-код и сканер">
              <GlassView style={s.qrShape} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
                <Ionicons name="qr-code" size={24} color={colors.text} />
              </GlassView>
            </Pressable>
            <Pressable onPress={() => router.push('/settings/edit-profile')} accessibilityRole="button"
              accessibilityHint="Изменить профиль">
              <GlassView style={s.pillShape} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
                <Text style={s.btnLabel}>Изм.</Text>
              </GlassView>
            </Pressable>
          </View>
          <Pressable onPress={pickAndUpload} disabled={uploading} accessibilityRole="button" accessibilityLabel={photoLabel}
            style={({ pressed }) => ({ opacity: uploading || pressed ? 0.65 : 1 })}>
            <Animated.View style={photoMotion}>
              <Avatar uri={avatarLocalPath} size={AVATAR_SIZE} username={displayName || username || '?'} />
            </Animated.View>
          </Pressable>
          <Text numberOfLines={2} style={s.name}>{displayName || 'Без имени'}</Text>
          <Text selectable style={s.subInfo}>{fingerprint}</Text>
        </View>

        <SettingsGroup>
          <SettingsRow icon="camera" color="#347bfa" title={uploading ? 'Сохранение…' : photoLabel}
            action onPress={pickAndUpload} disabled={uploading} />
          <SettingsRow icon="at" color="#20a8df" title="Имя пользователя" separator
            value={username ? '@' + username : 'Задать'} onPress={() => router.push('/settings/username')} />
          <SettingsRow icon="people" color="#32b775" title="Аккаунты" separator
            value={count > 1 ? String(count) : undefined} onPress={() => router.push('/settings/accounts')} />
        </SettingsGroup>
        {error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}

        <View style={s.space} />
        <SettingsGroup>
          <SettingsRow icon="lock-closed" color="#8a5df6" title="Конфиденциальность"
            onPress={() => router.push('/settings/privacy')} />
          <SettingsSwitch icon="sunny" title="Светлая тема" color="#ed941b" separator
            value={colors.mode === 'light'} onChange={on => { void chooseAppearance(on ? 'light' : 'dark') }} />
          <SettingsRow icon="globe-outline" color="#2588ed" title="Сеть" separator
            onPress={() => router.push('/settings/network')} />
          <UpdatesRow />
        </SettingsGroup>
      </Animated.ScrollView>}

      <QrCodeModal
        visible={qrVisible}
        onClose={() => setQrVisible(false)}
      />
      <AvatarEditorModal
        uri={editorUri}
        onDone={handleEditorDone}
        onCancel={handleEditorCancel}
      />
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.grouped },

  profile: { alignItems: 'center', paddingTop: 10, paddingBottom: 26 },
  toolbar: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', justifyContent: 'space-between' },
  name: { color: colors.text, fontSize: 28, fontWeight: '600', textAlign: 'center', marginTop: 13 },
  subInfo: { color: colors.secondary, fontSize: 16, marginTop: 4, fontVariant: ['tabular-nums'] },
  error: { color: colors.danger, marginTop: 8, marginHorizontal: 14 },
  space: { height: 24 },
  qrShape: {
    width: BTN_H, height: BTN_H, borderRadius: BTN_H / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  pillShape: {
    height: BTN_H, paddingHorizontal: 12, borderRadius: BTN_H / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  btnLabel: { color: colors.text, fontSize: 17, fontWeight: '500' },
}))
