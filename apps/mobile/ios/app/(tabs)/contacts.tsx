import { themedStyles } from '../../store/appearance'
import { NativeHome, hasNativeHome } from '../../components/NativeHome'
import { contactRows } from '../../utils/homeRows'
import { useProfileStore } from '../../store/profile'
import { useState } from 'react'
import { QrCodeModal } from '../../components/QrCodeModal'
import { View, Text, Pressable, Alert, StyleSheet } from 'react-native'
import { FlashList } from '@shopify/flash-list'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { PeerAvatar } from '../../components/PeerAvatar'
import { useContactsStore, type Contact } from '../../store/contacts'

// Saved contacts only — people explicitly added from their profile, not
// every past search or conversation. Everything here is local to this
// account (there is no server-side address book, and nobody learns they
// were added); tapping a contact opens the chat directly, carrying the
// saved key material the same way a search result does.
export default function ContactsScreen() {
  const { s, colors } = useStyles()
  const [qrVisible, setQrVisible] = useState(false)
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const account = useProfileStore(s => s.fingerprint)
  const contacts = useContactsStore(s => s.myFingerprint === account ? s.contacts : null)
  const removeContact = useContactsStore(s => s.removeContact)

  const list = Object.values(contacts ?? {}).sort((a, b) => {
    const nameA = a.peerUsername ?? a.peerFingerprint
    const nameB = b.peerUsername ?? b.peerFingerprint
    return nameA.localeCompare(nameB)
  })

  function openContact(contact: Contact) {
    router.push({
      pathname: '/chat/[userId]',
      params: {
        userId: contact.peerId,
        peerFingerprint: contact.peerFingerprint,
        peerPublicKeyBase64: contact.peerPublicKeyBase64,
        peerUsername: contact.peerUsername ?? undefined,
      },
    })
  }

  function confirmRemove(contact: Contact) {
    const name = contact.peerUsername ? `@${contact.peerUsername}` : contact.peerFingerprint
    Alert.alert('Удалить контакт', `${name} исчезнет из списка. Переписка не удалится.`, [
      { text: 'Отмена', style: 'cancel' },
      { text: 'Удалить', style: 'destructive', onPress: () => {
        if (useContactsStore.getState().myFingerprint === account && useProfileStore.getState().fingerprint === account) {
          removeContact(contact.peerId)
        }
      } },
    ])
  }

  if (hasNativeHome) return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <NativeHome page="contacts" rows={contactRows(list)} onAction={(action, id) => {
        if (action === 'qr') return setQrVisible(true)
        const contact = contacts?.[id]
        if (!contact) return
        if (action === 'contact') openContact(contact)
        if (action === 'remove') confirmRemove(contact)
      }} />
      <QrCodeModal visible={qrVisible} onClose={() => setQrVisible(false)} />
    </View>
  )

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Text style={s.title}>Контакты</Text>
        <Pressable onPress={() => setQrVisible(true)} hitSlop={10} accessibilityLabel="Мой QR-код и сканер" accessibilityRole="button">
          <Ionicons name="qr-code-outline" size={23} color={colors.accent} />
        </Pressable>
      </View>
      <QrCodeModal visible={qrVisible} onClose={() => setQrVisible(false)} />

      {list.length === 0 ? (
        <View style={s.empty}>
          <Ionicons name="person-add-outline" size={48} color={colors.muted} />
          <Text style={s.emptyText}>Пока нет контактов</Text>
          <Pressable onPress={() => setQrVisible(true)} hitSlop={10} accessibilityRole="button">
            <Text style={s.action}>Добавить по QR-коду</Text>
          </Pressable>
        </View>
      ) : (
        <FlashList
          data={list}
          keyExtractor={c => c.peerId}
          renderItem={({ item }) => (
            <Pressable
              style={({ pressed }) => [s.row, pressed && s.rowPressed]}
              onPress={() => openContact(item)}
              onLongPress={() => confirmRemove(item)}
            >
              <PeerAvatar peerId={item.peerId} size={46} username={item.peerUsername ?? undefined} />
              <View style={s.rowText}>
                <Text style={s.rowTitle} numberOfLines={1}>
                  {item.peerUsername ? `@${item.peerUsername}` : item.peerFingerprint}
                </Text>
                <Text style={s.rowSubtitle} numberOfLines={1}>{item.peerFingerprint}</Text>
              </View>
              <Ionicons name="chatbubble-outline" size={20} color={colors.accent} />
            </Pressable>
          )}
          contentContainerStyle={{ paddingBottom: insets.bottom + 90 }}
        />
      )}
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root:   { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 14 },
  title:  { color: colors.text, fontSize: 28, fontWeight: '700' },

  row: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingVertical: 10,
  },
  rowPressed:  { backgroundColor: colors.card },
  rowText:     { flex: 1, gap: 2 },
  rowTitle:    { color: colors.text, fontSize: 16, fontWeight: '600' },
  rowSubtitle: { color: colors.muted, fontSize: 13, fontVariant: ['tabular-nums'] },

  empty:     { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 32, paddingTop: 40 },
  emptyText: { color: colors.text, fontSize: 20, fontWeight: '600', textAlign: 'center' },
  action: { color: colors.accent, fontSize: 17, fontWeight: '500', paddingVertical: 10 },
}))
