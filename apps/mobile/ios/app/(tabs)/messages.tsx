import { entryProblem, entryAdvice, searchRecovery } from '../../utils/connectivity'
import { themedStyles } from '../../store/appearance'
import { NativeHome, hasNativeHome, hasNativeDirectory } from '../../components/NativeHome'
import { inboxRows, searchRows, type HomeRow } from '../../utils/homeRows'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  View, Text, TextInput, FlatList, Pressable,
  ActivityIndicator, AppState, Keyboard, Alert, StyleSheet,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useRouter, useFocusEffect } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { validateUsername } from '../../utils/username'
import { linkKey, linkRoute } from '../../utils/contactLink'
import { confirmDiscovery } from '../../utils/discoveryConsent'
import { configureInternet, setLinkEnabled, findInternetUsername } from '../../modules/spiritchat-crypto-core'
import { useAccountNetwork, useNetworkStore } from '../../store/network'
import { QrCodeModal } from '../../components/QrCodeModal'
import { UserListItem } from '../../components/UserListItem'
import { ConversationRow } from '../../components/ConversationRow'
import { useUsernameSearch, normalizeUsernameQuery, type FoundUser } from '../../hooks/useUsernameSearch'
import { useChatStore } from '../../store/chat'
import { useGroupStore } from '../../store/groups'
import { useProfileStore } from '../../store/profile'
import { useContactsStore } from '../../store/contacts'

const searchStages: Record<string, string> = {
  waiting: 'Ждём подключения…',
  looking: 'Идёт поиск…',
  retrying: 'Повторяем поиск…',
  connecting: 'Подключаемся…',
  syncing: 'Проверяем имя…',
  resolved: 'Проверяем результат…',
  offline: 'Нет связи с сетью. Попробуйте позже.',
  missing: 'Уточните имя или попросите QR-код.',
  unreachable: 'Устройство не отвечает. Попробуйте позже или попросите новый QR-код.',
  unconfirmed: 'Имя пока не подтверждено. Можно начать чат по QR-коду.',
}

// Deliberately a plain, always-in-flow search field — not a hidden,
// pull-to-reveal trigger that opens a separate absolutely-positioned
// overlay screen (the previous version of this screen did that, and a
// broken position style on the overlay made it render as a normal in-flow
// block shoved to the bottom of the screen, under the tab bar, instead of
// covering it — see the bug report this replaced). A search field that's
// simply always there has no equivalent failure mode.
export default function ChatsScreen() {
  const { s, colors } = useStyles()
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
  const [resetToken, resetSearch] = useState(0)
  function clearSearch() {
    setQuery('')
    resetSearch(value => value + 1)
  }
  useEffect(() => { clearSearch() }, [myFingerprint])
  const [qrVisible, setQrVisible] = useState(false)
  const active = query.length > 0
  const isContactLink = query.trim().startsWith('spiritchat://')
  const key = linkKey(query)
  function inspectContact() {
    if (!key) return
    const via = linkRoute(query)
    Keyboard.dismiss()
    clearSearch()
    router.push({ pathname: '/contact/v1/[key]', params: { key, ...(via ? { via } : {}) } })
  }

  const { results: rawResults, loading: searching, error, hasSynced, retry } = useUsernameSearch(isContactLink ? '' : query)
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
  const chatsReady = useChatStore(s => s.myFingerprint === myFingerprint)
  const contactsReady = useContactsStore(s => s.myFingerprint === myFingerprint)
  const groupsReady = useGroupStore(s => s.myFingerprint === myFingerprint)
  const inbox = useMemo(() => hasNativeHome && chatsReady && contactsReady && groupsReady
    ? inboxRows(items, groupItems, requests.length) : [],
  [items, groupItems, requests.length, chatsReady, contactsReady, groupsReady])
  const term = normalizeUsernameQuery(query)

  const discoverable = useAccountNetwork(s => s.internetEnabled)
  const entry = useAccountNetwork(entryProblem)
  const connected = useAccountNetwork(s => s.connectedPeers.length > 0)
  const search = useAccountNetwork(s => s.search)
  const stage = discoverable && search?.username === term ? search.stage : ''
  const checking = discoverable && ['waiting', 'looking', 'retrying', 'connecting', 'syncing'].includes(stage)
  const showEntry = !!entry && !checking && !isContactLink && !validateUsername(term)
  const nativeSearch = hasNativeDirectory && active
  const ready = chatsReady && contactsReady && groupsReady
  const directory = useMemo<HomeRow[]>(() => {
    if (!nativeSearch) return []
    if (!ready) return [{ kind: 'note', id: 'loading', title: 'Загружаем…', busy: true }]
    return searchRows({
      term, account: multipleAccounts ? myFingerprint : '',
      link: isContactLink ? (key ? 'valid' : 'invalid') : null,
      matches: rawResults, self: isSelf, loading: searching, error, invalid: !!validateUsername(term),
      checking, discoverable, entry: showEntry ? { title: entry, hint: entryAdvice } : undefined, synced: hasSynced, canSearch: !!myPeerId, stage, progress: searchStages[stage],
    }, items, contacts, groupItems)
  }, [nativeSearch, ready, term, multipleAccounts, myFingerprint, isContactLink, key, rawResults,
    isSelf, searching, error, checking, discoverable, hasSynced, showEntry, entry, myPeerId, stage, items, contacts, groupItems])
  const latestTerm = useRef(term)
  latestTerm.current = term

  const recovery = useRef<ReturnType<typeof searchRecovery> | null>(null)
  const focused = useRef(false)
  useFocusEffect(useCallback(() => {
    focused.current = true
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') recovery.current = null
    })
    return () => { focused.current = false; recovery.current = null; sub.remove() }
  }, []))
  useEffect(() => {
    const retrySearch = recovery.current
    if (!retrySearch || !focused.current || AppState.currentState !== 'active') return
    if (!retrySearch({ account: myFingerprint, peer: myPeerId, term, connected, enabled: discoverable,
      found: rawResults.length > 0, stage }, Date.now())) return
    recovery.current = null
    if (useProfileStore.getState().fingerprint !== myFingerprint) return
    try { findInternetUsername(myPeerId, term) }
    catch { Alert.alert('Не удалось повторить поиск', 'Проверьте подключение в разделе «Сеть».') }
  }, [myFingerprint, myPeerId, term, connected, discoverable, rawResults.length, stage])

  function beginSearch() {
    findInternetUsername(myPeerId, term)
    recovery.current = searchRecovery(myFingerprint, myPeerId, term, Date.now())
  }

  function submitSearch() {
    Keyboard.dismiss()
    if (isContactLink) return inspectContact()
    if (!myPeerId || checking || validateUsername(term) || rawResults.length) return
    if (!discoverable) {
      confirmDiscovery(link => {
        const profile = useProfileStore.getState()
        if (!focused.current || latestTerm.current !== term || profile.peerId !== myPeerId || !myFingerprint || profile.fingerprint !== myFingerprint) return
        try {
          configureInternet(myPeerId, true, profile.username)
          setLinkEnabled(myPeerId, link)
          useNetworkStore.getState().setInternet(myFingerprint, true, link)
          beginSearch()
        } catch { Alert.alert('Подключаемся к сети', 'Повторите поиск чуть позже.') }
      })
      return
    }
    try { beginSearch() }
    catch { Alert.alert('Не удалось начать поиск', 'Проверьте подключение в разделе «Сеть».') }
  }

  const openChat = useCallback((peerId: string) => {
    Keyboard.dismiss()
    router.push({ pathname: '/chat/[userId]', params: { userId: peerId } })
  }, [router])

  const confirmDeleteChat = useCallback((item: { peerId: string; peerUsername: string | null; peerFingerprint: string }) => {
    const name = item.peerUsername ? `@${item.peerUsername}` : item.peerFingerprint
    Alert.alert(
      'Удалить чат?',
      `Переписка с ${name} удалится только на этом устройстве. У собеседника она останется.`,
      [
        { text: 'Отмена', style: 'cancel' },
        { text: 'Удалить', style: 'destructive', onPress: () => {
          const chat = useChatStore.getState()
          if (chat.myFingerprint === myFingerprint && useProfileStore.getState().fingerprint === myFingerprint) {
            void chat.deleteChat(item.peerId)
          }
        } },
      ],
    )
  }, [myFingerprint])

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
    clearSearch()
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
      <QrCodeModal visible={qrVisible} onClose={() => setQrVisible(false)} />
      {hasNativeHome ? (
        <NativeHome page="messages" rows={nativeSearch ? directory : inbox}
          {...(hasNativeDirectory ? { directoryQuery: query } : {})}
          searching={active && !hasNativeDirectory} resetToken={resetToken}
          onAction={(action, id) => {
            if (['button', 'found', 'saved', 'room'].includes(action) &&
              !directory.some(row => row.kind === action && row.id === id)) return
            switch (action) {
              case 'button':
                if (id === 'inspect') inspectContact()
                else if (id === 'internet') submitSearch()
                else if (id === 'accounts') router.push('/settings/accounts')
                else if (id === 'network') router.push('/settings/network')
                else if (id === 'qr') { Keyboard.dismiss(); setQrVisible(true) }
                else if (id === 'retry') retry()
                break
              case 'found': {
                const user = rawResults.find(r => r.peerId === id)
                if (user && !isSelf) openFoundUser(user)
                break
              }
              case 'saved': {
                const c = contacts[id]
                if (items.some(item => item.peerId === id)) {
                  clearSearch()
                  openChat(id)
                } else if (c) {
                  openFoundUser({ peerId: id, username: c.peerUsername ?? '',
                    fingerprint: c.peerFingerprint, publicKeyBase64: c.peerPublicKeyBase64 })
                }
                break
              }
              case 'room':
                if (groups[id]) { clearSearch(); openGroup(id) }
                break
              case 'query': setQuery(id); break
              case 'submit': if (id === query) submitSearch(); break
              case 'qr': setQrVisible(true); break
              case 'newGroup': openNewGroup(); break
              case 'requests': if (requests.length) router.push('/requests'); break
              case 'group': if (groups[id]) openGroup(id); break
              case 'chat': if (items.some(c => c.peerId === id)) openChat(id); break
              case 'remove': {
                const chat = items.find(c => c.peerId === id)
                if (chat) confirmDeleteChat(chat)
                break
              }
            }
          }}
        />
      ) : <>
      <View style={s.header}>
        <Text style={s.title}>Чаты</Text>
        <Pressable onPress={() => setQrVisible(true)} hitSlop={8} accessibilityLabel="Мой QR-код и сканер" style={{ marginRight: 20 }}>
          <Ionicons name="qr-code-outline" size={23} color={colors.accent} />
        </Pressable>
        <Pressable onPress={openNewGroup} accessibilityRole="button" accessibilityLabel="Создать группу" hitSlop={8}>
          <Ionicons name="people-circle-outline" size={26} color={colors.accent} />
        </Pressable>
      </View>

      <View style={s.searchRow}>
        <Ionicons name="search" size={19} color={colors.muted} />
        <TextInput
          style={s.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="@имя или ссылка SpiritChat"
          onSubmitEditing={submitSearch}
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
        {query.length > 0 ? (
          <Pressable onPress={() => setQuery('')} accessibilityLabel="Очистить поиск" hitSlop={8}>
            <Ionicons name="close-circle" size={18} color={colors.muted} />
          </Pressable>
        ) : null}
      </View>

      </>}
      {!hasNativeHome && !active && requests.length > 0 && (
        <Pressable
          style={({ pressed }) => [s.groupRow, pressed && s.groupRowPressed]}
          onPress={() => { Keyboard.dismiss(); setQuery(''); router.push('/requests') }}
          accessibilityRole="button"
        >
          <Ionicons name="mail-unread-outline" size={24} color={colors.accent} />
          <View style={{ flex: 1 }}>
            <Text style={s.requestTitle}>Запросы на переписку</Text>
          </View>
          <View style={s.requestBadge}><Text style={s.requestBadgeText}>{requests.length}</Text></View>
          <Ionicons name="chevron-forward" size={16} color={colors.secondary} />
        </Pressable>
      )}
      {active && !hasNativeDirectory && multipleAccounts ? (
        <Text style={s.account}>Поиск от имени {myFingerprint}</Text>
      ) : null}
      {active && !hasNativeDirectory ? (
        isContactLink ? (
          <View style={s.hint}>
            <Ionicons name="link" size={38} color={colors.secondary} />
            {key ? (
              <Pressable onPress={inspectContact} hitSlop={12}>
                <Text style={s.linkText}>Посмотреть контакт</Text>
              </Pressable>
            ) : <Text style={s.errorText}>Нужна полная ссылка из новой версии SpiritChat</Text>}
          </View>
        ) : term.length < 5 ? (
          <View style={s.hint}>
            <Ionicons name="at" size={40} color={colors.field} />
            <Text style={s.hintText}>Введите точное имя пользователя</Text>
            <Text style={s.hintSubtext}>Минимум 5 символов</Text>
          </View>
        ) : searching ? (
          <View style={s.hint}>
            <ActivityIndicator color={colors.muted} />
          </View>
        ) : error ? (
          <View style={s.hint}>
            <Text style={s.errorText}>{error}</Text>
          </View>
        ) : isSelf ? (
          <View style={s.hint}>
            <Ionicons name="person-circle-outline" size={40} color={colors.secondary} />
            <Text style={s.hintText}>@{term} — это вы</Text>
            {multipleAccounts ? (
              <Pressable onPress={() => router.push('/settings/accounts')} hitSlop={12}>
                <Text style={s.linkText}>Переключить аккаунт</Text>
              </Pressable>
            ) : null}
          </View>
        ) : rawResults.length === 0 ? (
          <View style={s.hint}>
            {checking ? <ActivityIndicator color={colors.accent} /> : <Ionicons name="search" size={36} color={colors.muted} />}
            <Text style={s.hintText} accessibilityLiveRegion="polite">
              {checking ? searchStages[stage] : showEntry ? entry : `@${term} пока не найден`}
            </Text>
            {!checking && <>
              <Text style={s.hintSubtext}>
                {showEntry ? entryAdvice : discoverable ? searchStages[stage] ?? 'При поиске через интернет другие участники могут узнать, кого вы ищете.'
                  : 'Проверьте имя или попробуйте поиск через интернет.'}
              </Text>
              <Pressable onPress={submitSearch} disabled={!myPeerId} hitSlop={6} accessibilityRole="button">
                <Text style={s.linkText}>{discoverable ? 'Искать через интернет' : 'Включить поиск через интернет'}</Text>
              </Pressable>
              {(showEntry || stage === 'offline' || stage === 'unreachable') && <Pressable onPress={() => router.push('/settings/network')} hitSlop={8}>
                <Text style={s.linkText}>Проверить подключение</Text>
              </Pressable>}
            </>}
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
      ) : hasNativeHome ? null : (
        <FlatList
          style={s.list}
          data={items}
          keyExtractor={c => c.peerId}
          renderItem={({ item }) => <ConversationRow item={item} onPress={openChat} onLongPress={confirmDeleteChat} />}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
          ListHeaderComponent={
            <View>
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
                      <Ionicons name="people" size={22} color={colors.muted} />
                    </View>
                    <Text style={s.groupTitle} numberOfLines={1}>{group.name}</Text>
                  </Pressable>
                ))}
                </View>
              ) : null}
            </View>
          }
          ListEmptyComponent={requests.length || groupItems.length ? null :
            <View style={s.empty}>
              <Ionicons name="chatbubbles-outline" size={48} color={colors.muted} />
              <Text style={s.emptyText}>Начните переписку</Text>
              <Text style={s.hintSubtext}>Найдите собеседника по имени или ссылке</Text>
              <Pressable onPress={() => setQrVisible(true)} accessibilityRole="button" style={s.qrAction}>
                <Ionicons name="qr-code-outline" size={19} color={colors.accent} />
                <Text style={s.linkText}>Открыть QR-код</Text>
              </Pressable>
            </View>
          }
        />
      )}
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root:   { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 14,
  },
  title:  { flex: 1, color: colors.text, fontSize: 28, fontWeight: '700' },
  list:   { flex: 1 },

  groupRow: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    paddingHorizontal: 16, paddingVertical: 8,
  },
  groupRowPressed: { backgroundColor: colors.card },
  groupIcon: {
    width: 54, height: 54, borderRadius: 27, backgroundColor: colors.card,
    alignItems: 'center', justifyContent: 'center',
  },
  requestTitle: { color: colors.text, fontSize: 16, fontWeight: '600' },
  requestBadge: {
    minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6,
    backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center',
  },
  requestBadgeText: { color: colors.onAccent, fontSize: 12, fontWeight: '700' },
  groupTitle: { flex: 1, color: colors.text, fontSize: 16, fontWeight: '600' },

  searchRow: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 12, height: 44,
    backgroundColor: colors.card, borderRadius: 12,
  },
  searchInput: { flex: 1, color: colors.text, fontSize: 16, height: '100%', padding: 0 },
  account: { color: colors.secondary, fontSize: 13, fontVariant: ['tabular-nums'], marginHorizontal: 18, marginBottom: 8 },

  empty:     { alignItems: 'center', justifyContent: 'center', gap: 12, paddingTop: 80 },
  emptyText: { color: colors.text, fontSize: 20, fontWeight: '600' },
  qrAction: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44 },

  sectionHeader: {
    color: colors.secondary, fontSize: 13, fontWeight: '600',
    paddingHorizontal: 16, paddingTop: 4, paddingBottom: 6,
    textTransform: 'uppercase',
  },

  hint:         { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 10, paddingHorizontal: 24 },
  hintText:     { color: colors.text, fontSize: 15, textAlign: 'center' },
  hintSubtext:  { color: colors.secondary, fontSize: 13, textAlign: 'center', lineHeight: 18 },
  linkText:     { textAlign: 'center', color: colors.accent, fontSize: 17, fontWeight: '600' },
  errorText:    { color: colors.danger, fontSize: 15 },
}))
