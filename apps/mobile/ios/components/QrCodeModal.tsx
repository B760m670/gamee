import { themedStyles } from '../store/appearance'
import { useState, useRef, useEffect } from 'react'
import {
  View, Modal, Pressable, Text, Share, StyleSheet, Dimensions, Alert, ActivityIndicator,
} from 'react-native'
import QRCode from 'react-native-qrcode-svg'
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import { GlassView } from './GlassView'
import { Ionicons } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Path } from 'react-native-svg'
import { useRouter } from 'expo-router'
import { contactLink, invitationRoute, linkKey, linkRoute } from '../utils/contactLink'
import { p2pListenAddresses } from '../modules/spiritchat-crypto-core'
import { useAccountNetwork } from '../store/network'
import { Avatar } from './Avatar'
import { useProfileStore } from '../store/profile'

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get('window')
const QR_SIZE  = Math.round(Math.min(SCREEN_W * 0.58, SCREEN_H * 0.31))
const BTN_H    = 44

// Square scan frame — vertically centred, shifted up slightly for the cancel button
const FRAME_SIZE = Math.round(SCREEN_W * 0.65)
const FRAME_X    = (SCREEN_W - FRAME_SIZE) / 2
const FRAME_Y    = (SCREEN_H - FRAME_SIZE) / 2 - 50

// Dark overlay with a square transparent hole (evenodd fill rule)
const scanPath = [
  `M 0 0 H ${SCREEN_W} V ${SCREEN_H} H 0 Z`,
  `M ${FRAME_X} ${FRAME_Y} H ${FRAME_X + FRAME_SIZE} V ${FRAME_Y + FRAME_SIZE} H ${FRAME_X} Z`,
].join(' ')

type Props = {
  visible: boolean
  onClose: () => void
}

export function QrCodeModal({ visible, onClose }: Props) {
  const { s, colors } = useStyles()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const peerId = useProfileStore(s => s.peerId)
  const internet = useAccountNetwork(s => s.internetEnabled)
  const [reservation, setReservation] = useState<{ peer: string; via: string } | null>(null)
  const [keyOnly, setKeyOnly] = useState(false)
  const via = internet && reservation?.peer === peerId ? reservation.via : null
  const waiting = internet && !via && !keyOnly
  const publicKey = useProfileStore(s => s.publicKey)
  const link = waiting ? null : contactLink(publicKey, via)
  const { displayName, fingerprint, avatarLocalPath } = useProfileStore(s => ({
    displayName:     s.displayName,
    fingerprint:     s.fingerprint,
    avatarLocalPath: s.avatarLocalPath,
  }))
  const [permission, requestPermission] = useCameraPermissions()
  const [scanning, setScanning] = useState(false)
  const didScan = useRef(false)

  useEffect(() => {
    setReservation(null)
    setKeyOnly(false)
    if (!visible || !internet || !peerId) return
    function refresh() {
      let route: string | null = null
      try { route = invitationRoute(p2pListenAddresses(), peerId) } catch {}
      setReservation(route ? { peer: peerId, via: route } : null)
    }
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [visible, internet, peerId])

  useEffect(() => {
    if (!visible) setScanning(false)
  }, [visible])

  async function handleShare() {
    if (!link) return
    try { await Share.share({ message: link }) } catch {
      Alert.alert('Не удалось поделиться ссылкой')
    }
  }

  async function handleScan() {
    if (!permission?.granted) {
      const { granted } = await requestPermission()
      if (!granted) {
        Alert.alert('Нет доступа к камере', 'Разрешите доступ в настройках устройства или вставьте ссылку в поиск на вкладке «Чаты».')
        return
      }
    }
    didScan.current = false
    setScanning(true)
  }

  function handleBarcodeScanned({ data }: BarcodeScanningResult) {
    if (didScan.current) return
    didScan.current = true
    setScanning(false)
    const key = linkKey(data)
    if (!key) {
      Alert.alert('Не удалось прочитать контакт', data.startsWith('spiritchat://id/')
        ? 'Этот QR-код содержит только отпечаток. Попросите собеседника обновить SpiritChat и показать новый код.'
        : 'Нужен QR-код из настроек SpiritChat.')
      return
    }
    onClose()
    const route = linkRoute(data)
    router.push({ pathname: '/contact/v1/[key]', params: { key, ...(route ? { via: route } : {}) } })
  }

  return (
    <Modal backdropColor={colors.background} visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[s.root, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 16 }]}>

        {scanning ? (
          <>
            <CameraView
              style={StyleSheet.absoluteFill}
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={handleBarcodeScanned}
            />
            <Svg
              width={SCREEN_W}
              height={SCREEN_H}
              style={StyleSheet.absoluteFill}
              pointerEvents="none"
            >
              <Path d={scanPath} fill="rgba(0,0,0,0.6)" fillRule="evenodd" />
            </Svg>
            <View style={s.topBar}>
              <Pressable onPress={() => setScanning(false)}>
                <GlassView style={s.pill} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
                  <Text style={s.pillLabel}>Отмена</Text>
                </GlassView>
              </Pressable>
            </View>
            <Text style={[s.scanHint, { top: FRAME_Y + FRAME_SIZE + 20 }]}>
              Наведите на QR‑код
            </Text>
          </>
        ) : (
          <>
            <View style={s.topBar}>
              <Pressable onPress={onClose}>
                <GlassView style={s.pill} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
                  <Text style={s.pillLabel}>Закрыть</Text>
                </GlassView>
              </Pressable>
            </View>

            <View style={s.content}>
              <Avatar uri={avatarLocalPath} size={80} username={displayName || '?'} />
              <Text style={s.name}>{displayName || 'Без имени'}</Text>
              <Text style={s.handle}>{fingerprint}</Text>

              {link ? <View style={s.qrCard}>
                <QRCode
                  value={link}
                  size={QR_SIZE}
                  backgroundColor="white"
                  color="black"
                />
              </View> : waiting ? <ActivityIndicator size="large" color={colors.accent} /> : null}
              <Text style={s.shareHint}>{via
                ? 'Код для связи через интернет готов. Оставьте приложение открытым.'
                : waiting ? 'Готовим код для связи через интернет…'
                  : internet ? 'Пока можно добавить контакт. Код для связи через интернет появится автоматически.'
                  : 'Этот код добавляет контакт. Для связи из разных сетей включите обнаружение через интернет.'}</Text>
              {waiting && <Pressable hitSlop={6} onPress={() => setKeyOnly(true)}>
                <Text style={s.pillLabel}>Показать код контакта</Text>
              </Pressable>}
              {!via && (
                <Pressable hitSlop={8} onPress={() => { onClose(); router.push('/settings/network') }}>
                  <Text style={s.pillLabel}>Настройки сети</Text>
                </Pressable>
              )}
            </View>

            <View style={s.toolbar}>
              <Pressable style={s.toolItem} onPress={handleScan}>
                <GlassView style={s.toolBtn} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
                  <Ionicons name="scan-outline" size={26} color={colors.text} />
                </GlassView>
                <Text style={s.toolLabel}>Сканировать</Text>
              </Pressable>
              <Pressable style={[s.toolItem, !link && { opacity: 0.4 }]} disabled={!link} onPress={handleShare}>
                <GlassView style={s.toolBtn} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
                  <Ionicons name="share-outline" size={26} color={colors.text} />
                </GlassView>
                <Text style={s.toolLabel}>Поделиться</Text>
              </Pressable>
            </View>
          </>
        )}

      </View>
    </Modal>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root:    { flex: 1, backgroundColor: colors.panel },
  topBar:  { paddingHorizontal: 16 },
  pill:    {
    height: BTN_H, paddingHorizontal: 16, borderRadius: BTN_H / 2,
    alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start',
  },
  pillLabel: { color: colors.text, fontSize: 17, fontWeight: '500' },

  content:  { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 },
  name:     { color: colors.text, fontSize: 22, fontWeight: '600', marginTop: 12 },
  handle:   { color: colors.secondary, fontSize: 15 },

  shareHint: { fontSize: 14, color: colors.secondary, lineHeight: 19, textAlign: 'center', paddingHorizontal: 32, marginTop: 8 },
  qrCard:   { marginTop: 12, backgroundColor: '#fff', borderRadius: 20, padding: 16 },

  toolbar:   { flexDirection: 'row', justifyContent: 'center', gap: 56, paddingTop: 16, paddingBottom: 8 },
  toolItem:  { alignItems: 'center', gap: 8 },
  toolBtn:   { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
  toolLabel: { color: colors.secondary, fontSize: 12 },

  scanHint:  { position: 'absolute', left: 0, right: 0, textAlign: 'center', color: colors.onAccent, fontSize: 15, fontWeight: '500' },
}))
