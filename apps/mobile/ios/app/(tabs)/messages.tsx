import { useEffect, useMemo, useState } from 'react'
import {
  View, Text, TextInput, FlatList, Pressable,
  ActivityIndicator, Keyboard, Alert, StyleSheet,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { linkKey, linkRoute } from '../../utils/contactLink'
import { findInternetUsername } from '../../modules/spiritchat-crypto-core'
import { useAccountNetwork } from '../../store/network'
import { QrCodeModal } from '../../components/QrCodeModal'
import { UserListItem } from '../../components/UserListItem'
import { ConversationRow } from '../../components/ConversationRow'
import { useUsernameSearch, normalizeUsernameQuery, type FoundUser } from '../../hooks/useUsernameSearch'
import { useChatStore } from '../../store/chat'
import { useGroupStore } from '../../store/groups'
import { useProfileStore } from '../../store/profile'
import { useContactsStore } from '../../store/contacts'

// An internet lookup is a separate action. Never send partial search text
// to providers while the user is typing. Results come from the ledger hook.
function InternetLookup({ peerId, term }: { peerId: string; term: string }) {
  const enabled = useAccountNetwork(s => s.internetEnabled)
  const [status, setStatus] = useState<'idle' | 'checking' | 'timeout' | 'error'>('idle')
  useEffect(() => {
    if (status !== 'checking') return
    const timer = setTimeout(() => setStatus('timeout'), 60_000)
    return () => clearTimeout(timer)
  }, [status])
  if (!enabled) return <Text style={s.hintSubtext}>Для поиска через LTE включите обнаружение через интернет в разделе «Сеть».</Text>
  function lookup() {
    try {
      findInternetUsername(peerId, term)
      setStatus('checking')
    } catch { setStatus('error') }
  }
  return (
    <>
      <Pressable onPress={lookup} disabled={status === 'checking'} accessibilityRole="button">
        <Text style={s.linkText}>{status === 'checking' ? 'Ищем узел и проверяем реестр…' : 'Искать через интернет'}</Text>
      </Pressable>
      <Text style={s.hintSubtext}>
        {status === 'error' ? 'Не удалось запустить поиск.'
          : status === 'timeout' ? 'Имя пока не подтверждено. Попросите собеседника показать свежий QR-код.'
            : 'По запросу в публичной сети можно узнать, какое имя вы ищете.'}
      </Text>
    </>
  )
}

// Deliberately a plain, always-in-flow search field — not a hidden,
// pull-to-reveal trigger that opens a separate absolutely-positioned
// overlay screen (the previous version of this screen did that, and a
// broken position style on the overlay made it render as a normal in-flow
// block shoved to the bottom of the screen, under the tab bar, instead of
// covering it — see the bug report this replaced). A search field that's
// simply always there has no equivalent failure mode.
export default function ChatsScreen() {
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const conversations = useChatStore(s => s.conversations)
  const contacts = useContactsStore(s => s.contacts)
  const groups = useGroupStore(s => s.groups)
  const myPeerId = useProfileStore(s => s.peerId)
  const myKey = useProfileStore(s => s.publicKey)
  const myFingerprint = useProfileStore(s => s.fingerprint)
  const multipleAccounts = useProfileStore(s => s.accounts.length > 1)

  const [query, setQuery] = useState('')
  const [qrVisible, setQrVisible] = useState(false)
  const active = query.length > 0
  const isContactLink = query.trim().startsWith('spiritchat://')
  const key = linkKey(query)
  function inspectContact() {
    if (!key) return
    const via = linkRoute(query)
    Keyboard.dismiss()
    setQuery('')
    router.push({ pathname: '/contact/v1/[key]', params: { key, ...(via ? { via } : {}) } })
  }

  const { results: rawResults, loading: searching, error, hasSynced } = useUsernameSearch(isContactLink ? '' : query)
  // The ledger resolves at most one owner. A self-match is a real result,
  // even when the local node hasn't reported its peer ID yet.
  const isSelf = rawResults.some(u => u.publicKeyBase64 === myKey || (!!myPeerId && u.peerId === myPeerId))
  // A conversation a stranger started stays out of the inbox until this
  // device consents to it — see docs/consent-and-moderation.md. Being in
  // Contacts counts as consent already given, which is why that check lives
  // here rather than in the store: the store would have to reach across into
  // another store to know it.
  const allConversations = useMemo(
    () => Object.values(conversations).sort((a, b) => b.lastMessageAt - a.lastMessageAt),
    [conversations],
  )
  const items = useMemo(
    () => allConversations.filter(c => c.accepted === true || !!contacts[c.peerId]),
    [allConversations, contacts],
  )
  const requests = useMemo(
    () => allConversations.filter(c => c.accepted !== true && !contacts[c.peerId]),
    [allConversations, contacts],
  )
  const groupItems = useMemo(() => Object.values(groups), [groups])
  const term = normalizeUsernameQuery(query)

  function openChat(peerId: string) {
    Keyboard.dismiss()
    router.push({ pathname: '/chat/[userId]', params: { userId: peerId } })
  }

  function confirmDeleteChat(item: { peerId: string; peerUsername: string | null; peerFingerprint: string }) {
    const name = item.peerUsername ? `@${item.peerUsername}` : item.peerFingerprint
    Alert.alert(
      'Удалить чат?',
      `Переписка с ${name} удалится только на этом устройстве. У собеседника она останется.`,
      [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Удалить', style: 'destructive', onPress: () => useChatStore.getState().deleteChat(item.peerId) },
      ],
    )
  }

  function openGroup(groupId: string) {
    Keyboard.dismiss()
    router.push({ pathname: '/group/[groupId]', params: { groupId } })
  }

  function openNewGroup() {
    Keyboard.dismiss()
    router.push({ pathname: '/group/new' })
  }

  function openFoundUser(user: FoundUser) {
    Keyboard.dismiss()
    setQuery('')
    router.push({
      pathname: '/chat/[userId]',
      params: {
        userId: user.peerId,
        peerFingerprint: user.fingerprint,
        peerPublicKeyBase64: user.publicKeyBase64,
        peerUsername: user.username,
      },
    })
  }

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Text style={s.title}>Чаты</Text>
        <Pressable onPress={() => setQrVisible(true)} hitSlop={8} accessibilityLabel="Мой QR-код и сканер" style={{ marginRight: 20 }}>
          <Ionicons name="qr-code-outline" size={23} color="#2f7bff" />
        </Pressable>
        <Pressable onPress={openNewGroup} hitSlop={8}>
          <Ionicons name="people-circle-outline" size={26} color="#2f7bff" />
        </Pressable>
      </View>

      <QrCodeModal visible={qrVisible} onClose={() => setQrVisible(false)} />
      <View style={s.searchRow}>
        <Ionicons name="at" size={18} color="#52525b" />
        <TextInput
          style={s.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="@имя или ссылка SpiritChat"
          onSubmitEditing={inspectContact}
          placeholderTextColor="#52525b"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
        {query.length > 0 ? (
          <Pressable onPress={() => setQuery('')} hitSlop={8}>
            <Ionicons name="close-circle" size={18} color="#52525b" />
          </Pressable>
        ) : null}
      </View>

      {active && multipleAccounts ? (
        <Text style={s.account}>Активный аккаунт · {myFingerprint}</Text>
      ) : null}
      {active ? (
        isContactLink ? (
          <View style={s.hint}>
            <Ionicons name="link" size={38} color="#a1a1aa" />
            {key ? (
              <Pressable onPress={inspectContact} hitSlop={12}>
                <Text style={s.linkText}>Посмотреть контакт</Text>
              </Pressable>
            ) : <Text style={s.errorText}>Нужна полная ссылка из новой версии SpiritChat</Text>}
          </View>
        ) : term.length < 5 ? (
          <View style={s.hint}>
            <Ionicons name="at" size={40} color="#27272a" />
            <Text style={s.hintText}>Введите имя пользователя для поиска</Text>
            <Text style={s.hintSubtext}>
              Поиск работает только по точному имени — это открытая P2P-сеть без сервера, а не каталог всех пользователей.
            </Text>
          </View>
        ) : searching ? (
          <View style={s.hint}>
            <ActivityIndicator color="#52525b" />
          </View>
        ) : error ? (
          <View style={s.hint}>
            <Text style={s.errorText}>{error}</Text>
          </View>
        ) : isSelf ? (
          <View style={s.hint}>
            <Ionicons name="person-circle-outline" size={40} color="#a1a1aa" />
            <Text style={s.hintText}>@{term} принадлежит вашему активному аккаунту</Text>
            {multipleAccounts ? (
              <Pressable onPress={() => router.push('/settings/accounts')} hitSlop={12}>
                <Text style={s.linkText}>Переключить аккаунт</Text>
              </Pressable>
            ) : null}
          </View>
        ) : rawResults.length === 0 ? (
          <View style={s.hint}>
            <Ionicons name="search" size={40} color="#27272a" />
            <Text style={s.hintText}>В локальном реестре пока нет @{term}</Text>
            <Text style={s.hintSubtext}>
              {hasSynced ? 'Проверьте написание имени или попросите ссылку на контакт.' : 'Синхронизация с узлом SpiritChat ещё не подтверждена.'}
            </Text>
            <InternetLookup key={myPeerId + ':' + term} peerId={myPeerId} term={term} />
            <Pressable onPress={() => router.push('/settings/network')} hitSlop={12}>
              <Text style={s.linkText}>Проверить синхронизацию</Text>
            </Pressable>
          </View>
        ) : (
          <FlatList
            data={rawResults}
            keyExtractor={u => u.peerId}
            renderItem={({ item }) => <UserListItem user={item} onPress={openFoundUser} />}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            ListHeaderComponent={<Text style={s.sectionHeader}>Пользователи</Text>}
            contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
          />
        )
      ) : (
        <FlatList
          style={s.list}
          data={items}
          keyExtractor={c => c.peerId}
          renderItem={({ item }) => <ConversationRow item={item} onPress={openChat} onLongPress={confirmDeleteChat} />}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
          ListHeaderComponent={
            <View>
              {requests.length > 0 ? (
                <Pressable
                  style={({ pressed }) => [s.groupRow, pressed && s.groupRowPressed]}
                  onPress={() => router.push('/requests')}
                >
                  <View style={s.groupIcon}>
                    <Ionicons name="mail-unread-outline" size={22} color="#71717a" />
                  </View>
                  <Text style={s.groupTitle} numberOfLines={1}>Запросы</Text>
                  <View style={s.requestBadge}>
                    <Text style={s.requestBadgeText}>{requests.length}</Text>
                  </View>
                </Pressable>
              ) : null}
              {groupItems.length > 0 ? (
                <View>
                  <Text style={s.sectionHeader}>Группы</Text>
                {groupItems.map(group => (
                  <Pressable
                    key={group.groupId}
                    style={({ pressed }) => [s.groupRow, pressed && s.groupRowPressed]}
                    onPress={() => openGroup(group.groupId)}
                  >
                    <View style={s.groupIcon}>
                      <Ionicons name="people" size={22} color="#71717a" />
                    </View>
                    <Text style={s.groupTitle} numberOfLines={1}>{group.name}</Text>
                  </Pressable>
                ))}
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={
            <View style={s.empty}>
              <Ionicons name="chatbubbles-outline" size={56} color="#27272a" />
              <Text style={s.emptyText}>Здесь появятся ваши чаты</Text>
            </View>
          }
        />
      )}
    </View>
  )
}

const s = StyleSheet.create({
  root:   { flex: 1, backgroundColor: '#000' },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 14,
  },
  title:  { flex: 1, color: '#fff', fontSize: 22, fontWeight: '700' },
  list:   { flex: 1 },

  groupRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingVertical: 8,
  },
  groupRowPressed: { backgroundColor: '#1a1a1e' },
  groupIcon: {
    width: 54, height: 54, borderRadius: 27, backgroundColor: '#1c1c1e',
    alignItems: 'center', justifyContent: 'center',
  },
  requestBadge: {
    minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6,
    backgroundColor: '#2f7bff', alignItems: 'center', justifyContent: 'center',
  },
  requestBadgeText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  groupTitle: { flex: 1, color: '#fff', fontSize: 16, fontWeight: '600' },

  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 12, height: 44,
    backgroundColor: '#1c1c1e', borderRadius: 12,
  },
  searchInput: { flex: 1, color: '#fff', fontSize: 16, height: '100%', padding: 0 },
  account: { color: '#a1a1aa', fontSize: 13, fontVariant: ['tabular-nums'], marginHorizontal: 18, marginBottom: 8 },

  empty:     { alignItems: 'center', justifyContent: 'center', gap: 12, paddingTop: 80 },
  emptyText: { color: '#52525b', fontSize: 16 },

  sectionHeader: {
    color: '#52525b', fontSize: 13, fontWeight: '600',
    paddingHorizontal: 16, paddingTop: 4, paddingBottom: 6,
    textTransform: 'uppercase',
  },

  hint:         { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingTop: 60, paddingHorizontal: 32 },
  hintText:     { color: '#d4d4d8', fontSize: 15, textAlign: 'center' },
  hintSubtext:  { color: '#a1a1aa', fontSize: 13, textAlign: 'center', lineHeight: 18 },
  linkText:     { color: '#549bff', fontSize: 17, fontWeight: '600' },
  errorText:    { color: '#f87171', fontSize: 15 },
})
