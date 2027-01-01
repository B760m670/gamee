import { themedStyles } from '../../../store/appearance'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router'
import { Ionicons } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { allowsDirectDelivery, contactIdentity, hasIdentity, p2pDial } from '../../../modules/spiritchat-crypto-core'
import { useChatStore, type PeerInfo } from '../../../store/chat'
import { useContactsStore } from '../../../store/contacts'
import { useConsentStore } from '../../../store/consent'
import { useProfileStore } from '../../../store/profile'
import { publicKeyFromPath, relayAddress } from '../../../utils/contactLink'

function readPeer(key: unknown): PeerInfo | null {
  const publicKey = publicKeyFromPath(key)
  if (!publicKey) return null
  try {
    const { peerId, fingerprint } = contactIdentity(publicKey)
    return { peerId, peerFingerprint: fingerprint, peerPublicKeyBase64: publicKey, peerUsername: null }
  } catch {
    return null
  }
}

// A link is an invitation, not permission to add a contact, send a message
// or look up a remote avatar. The preview needs no network and no ledger.
export default function ContactPreview() {
  const { s, colors } = useStyles()
  const { key, via } = useLocalSearchParams<{ key: string; via?: string }>()
  const route = relayAddress(via)
  const [direct, setDirect] = useState(false)
  useFocusEffect(useCallback(() => { setDirect(allowsDirectDelivery()) }, []))
  const peer = useMemo(() => readPeer(key), [key])
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const account = useProfileStore(s => s.fingerprint)
  const ownKey = useProfileStore(s => s.publicKey)
  const chatAccount = useChatStore(s => s.myFingerprint)
  const contactsAccount = useContactsStore(s => s.myFingerprint)
  const saved = useContactsStore(s => peer ? s.contacts[peer.peerId] : undefined)
  const chat = useChatStore(s => peer ? s.conversations[peer.peerId] : undefined)
  const blocked = useConsentStore(s => !!peer && s.isBlocked(peer.peerId))
  const [loadError, setLoadError] = useState('')

  // Cold links bypass app/index.tsx.
  useEffect(() => {
    if (account) return
    if (!hasIdentity()) {
      setLoadError('Сначала настройте свой аккаунт. Затем откройте ссылку ещё раз.')
      return
    }
    useProfileStore.getState().bootstrap().catch(() => setLoadError('Не удалось загрузить аккаунт.'))
  }, [account])

  const ready = !!account && account === contactsAccount && account === chatAccount
  const conflict = [saved, chat].some(c => c && c.peerPublicKeyBase64 !== peer?.peerPublicKeyBase64)
  const error = loadError || (!peer || (via !== undefined && !route) ? 'Проверьте ссылку или попросите новый QR-код.'
    : peer.peerPublicKeyBase64 === ownKey ? 'Это ссылка на ваш аккаунт.'
    : blocked ? 'Этот пользователь заблокирован.'
    : conflict ? 'Ключ отличается от сохранённого. Проверьте контакт.'
    : '')

  function close() {
    if (router.canGoBack()) router.back()
    else router.replace('/')
  }

  function open(save: boolean) {
    if (!peer || !ready || error || account !== useProfileStore.getState().fingerprint) return
    if (route && direct && allowsDirectDelivery()) {
      // Only after a tap, and always authenticate the destination from the key.
      try { p2pDial(peer.peerId, [route + '/p2p/' + peer.peerId]) }
      catch {
        Alert.alert('Маршрут недоступен', 'Попросите собеседника показать свежий QR-код.')
        return
      }
    }
    if (save && !saved) {
      useContactsStore.getState().addContact({ ...peer, peerUsername: chat?.peerUsername ?? null })
    }
    router.replace({
      pathname: '/chat/[userId]',
      params: {
        userId: peer.peerId,
        peerFingerprint: peer.peerFingerprint,
        peerPublicKeyBase64: peer.peerPublicKeyBase64,
        peerUsername: saved?.peerUsername ?? chat?.peerUsername ?? undefined,
      },
    })
  }

  return (
    <View style={[s.root, { paddingTop: insets.top + 10, paddingBottom: insets.bottom + 16 }]}>
      <Pressable onPress={close} hitSlop={12} style={s.close}>
        <Text style={s.action}>Закрыть</Text>
      </Pressable>
      <ScrollView contentContainerStyle={s.body}>
        <Ionicons name="person-circle-outline" size={76} color={colors.accent} />
        <Text style={s.title}>{saved ? 'Ваш контакт' : 'Контакт SpiritChat'}</Text>
        {error ? <Text style={s.text}>{error}</Text> : !ready || !peer ? (
          <ActivityIndicator color={colors.accent} />
        ) : (
          <>
            <Text selectable style={s.fingerprint}>{peer.peerFingerprint}</Text>
            <Text style={s.text}>Сверьте эти цифры с собеседником по другому каналу или при встрече.</Text>
            <Text style={s.detail}>{route
              ? 'Если разрешена прямая доставка, при открытии чата ретранслятор увидит ваш IP и факт связи.'
              : 'Для подключения из другой сети может понадобиться новый QR-код с включённым обнаружением через интернет.'}</Text>
            {!direct && <Pressable hitSlop={8} style={route ? s.button : undefined} onPress={() => router.push('/settings/privacy')}>
              <Text style={route ? s.primary : s.action}>Настроить прямую доставку</Text>
            </Pressable>}
            <Pressable style={route && !direct ? undefined : s.button} onPress={() => open(!saved)}>
              <Text style={route && !direct ? s.action : s.primary}>{saved ? 'Открыть чат' : 'Добавить и открыть чат'}{route && !direct ? ' без подключения' : ''}</Text>
            </Pressable>
            {!saved && (!route || direct) && <Pressable hitSlop={10} onPress={() => open(false)}>
              <Text style={s.action}>Открыть без добавления</Text>
            </Pressable>}
          </>
        )}
      </ScrollView>
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.panel },
  close: { alignSelf: 'flex-start', marginHorizontal: 20, paddingVertical: 8 },
  body: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 18, padding: 26 },
  title: { color: colors.text, fontSize: 24, fontWeight: '700' },
  fingerprint: { color: colors.text, fontSize: 26, letterSpacing: 1, fontVariant: ['tabular-nums'] },
  text: { color: colors.text, fontSize: 16, lineHeight: 22, textAlign: 'center' },
  detail: { color: colors.secondary, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  button: { backgroundColor: '#2167d2', borderRadius: 16, width: '100%', padding: 16, marginTop: 16 },
  primary: { color: colors.onAccent, textAlign: 'center', fontWeight: '600', fontSize: 17 },
  action: { color: colors.accent, fontSize: 16 },
}))
