import { entryAdvice, entryProblem } from '../../utils/connectivity'
import { themedStyles } from '../../store/appearance'
import { confirmDiscovery, confirmLink } from '../../utils/discoveryConsent'
import { useEffect, useState } from 'react'
import { Alert, Platform, Share, View, Text, TextInput, ScrollView, Pressable, StyleSheet } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import QRCode from 'react-native-qrcode-svg'
import { SettingsGroup, SettingsRow, SettingsSwitch } from '../../components/SettingsRow'
import { GlassView } from '../../components/GlassView'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import {
  p2pIsReady,
  volunteerStatus,
  setVolunteerRelay,
  type VolunteerStatus,
  p2pDial,
  bootstrapPeers,
  setBootstrapPeers,
  configureInternet, setLinkEnabled,
  p2pLocalPeerId,
  p2pLastStartupErrorDescription,
  p2pListenAddresses,
  queryLedgerChainTip,
  queryLedgerUsernameOwner,
  requestLedgerChainSync,
} from '../../modules/spiritchat-crypto-core'
import { useAccountNetwork, useNetworkStore } from '../../store/network'
import { useProfileStore } from '../../store/profile'
import { NodeScanner } from '../../components/NodeScanner'
import { appendNodeQr, entryPointStatus, volunteerAddresses } from '../../utils/nodeAddress'
import { invitationRoute } from '../../utils/contactLink'

/**
 * What the network layer is actually doing — the screen that makes a
 * failed message diagnosable instead of a guess.
 *
 * The distinction this exists to draw: "the other person is offline",
 * "this node never started", and "both devices are online but have no path
 * to each other" all look identical from a chat that isn't delivering, and
 * they need completely different fixes. The reachability line below is the
 * one that answers the third case, which is the one that actually bites
 * two phones on mobile networks.
 */

/** How this device can be reached from outside its own network, if at all. */
type Reachability =
  | { kind: 'ipv6'; addresses: string[] }
  | { kind: 'relayed'; addresses: string[] }
  | { kind: 'local-only'; addresses: string[] }
  | { kind: 'none' }

function classifyReachability(addresses: string[]): Reachability {
  // A /p2p-circuit address is a relay reservation: reachable, at the cost
  // of going through someone else.
  const relayed = addresses.filter(a => a.includes('/p2p-circuit'))
  if (relayed.length > 0) return { kind: 'relayed', addresses: relayed }

  // A global IPv6 address means no NAT at all — the one path on which two
  // phones on mobile networks connect directly. Link-local (fe80::) and
  // loopback don't count; they never leave this link.
  const ipv6 = addresses.filter(
    a => /^\/ip6\/[23][a-f0-9]{3}:/i.test(a),
  )
  if (ipv6.length > 0) return { kind: 'ipv6', addresses: ipv6 }

  const routable = addresses.filter(a => !a.startsWith('/ip4/127.') && !a.startsWith('/ip6/::1'))
  if (routable.length > 0) return { kind: 'local-only', addresses: routable }
  return { kind: 'none' }
}

const REACHABILITY_COPY: Record<Reachability['kind'], { label: string; detail: string; tone: 'good' | 'warn' | 'bad' }> = {
  ipv6: {
    label: 'Прямая связь (IPv6)',
    detail: 'У устройства есть глобальный IPv6-адрес. Оператор или сетевой экран может ограничивать входящие подключения.',
    tone: 'good',
  },
  relayed: {
    label: 'Через ретранслятор',
    detail: 'Узел зарезервировал канал для входящих соединений. Доступность канала извне ещё нужно проверить.',
    tone: 'good',
  },
  'local-only': {
    label: 'Внешний маршрут не подтверждён',
    detail: 'Телефон может подключаться к другим узлам. Для входящих соединений через LTE может понадобиться ретранслятор.',
    tone: 'warn',
  },
  none: {
    label: 'Недостижимо',
    detail: 'Нет ни одного адреса, по которому до этого устройства можно дозвониться.',
    tone: 'bad',
  },
}

const TONE_COLOR = { good: '#22c55e', warn: '#f59e0b', bad: '#ef4444' } as const

export default function NetworkScreen() {
  const { s, colors } = useStyles()
  const insets = useSafeAreaInsets()
  const router = useRouter()

  const network = useAccountNetwork(s => s)
  const { connectedPeers, ledgerPeers, knownMixRelays, locallyDiscovered, chainHeight, syncedAt,
    lastSyncFailure, lastDialFailure } = network
  const [diagnostics, setDiagnostics] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [relayAddress, setRelayAddress] = useState('')
  const [dialMessage, setDialMessage] = useState<string | null>(null)
  const [requestedPeer, setRequestedPeer] = useState<string | null>(null)
  const account = useProfileStore(s => s.fingerprint)
  const peerId = useProfileStore(s => s.peerId)
  const username = useProfileStore(s => s.username)
  const { internetEnabled, reservationError } = network
  const [nameStatus, setNameStatus] = useState('')
  useEffect(() => {
    let active = true
    if (!diagnostics || !internetEnabled || !username || !peerId) {
      setNameStatus('')
      return
    }
    queryLedgerUsernameOwner(username).then(owner => {
      if (!active) return
      setNameStatus(owner.status !== 'found'
        ? 'Имя отсутствует в текущей цепочке. Поиск по нему недоступен.'
        : owner.peerId !== peerId
          ? 'В текущей цепочке у имени другой владелец.'
          : network.link === 'ready' ? 'Имя подтверждено локально. Spirit Link доступен для поиска.'
          : 'Имя подтверждено локально. Для объявления нужен маршрут и связь с другими узлами Spirit.')
    }).catch(() => { if (active) setNameStatus('Не удалось проверить имя.') })
    return () => { active = false }
  }, [diagnostics, internetEnabled, username, peerId, network.chainHash, network.syncedAt, network.link])
  function setDiscovery(enabled: boolean, link = false) {
    try {
      configureInternet(peerId, enabled, username)
      if (enabled) setLinkEnabled(peerId, link)
      useNetworkStore.getState().setInternet(account, enabled, link)
    } catch {
      Alert.alert('Узел пока недоступен', 'Дождитесь запуска узла и попробуйте ещё раз.')
    }
  }
  function toggleDiscovery(enabled: boolean) {
    if (!enabled) return setDiscovery(false)
    confirmDiscovery(link => {
      if (peerId && peerId === useProfileStore.getState().peerId) setDiscovery(true, link)
    })
  }
  const [syncMessage, setSyncMessage] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const syncPeer = ledgerPeers.find(peerId => connectedPeers.includes(peerId))

  useEffect(() => {
    setChecking(false)
    setSyncMessage(null)
    // The node can have a persisted tip even if no blocks arrived this run.
    // Its response also updates the fingerprint-scoped network store.
    if (account) queryLedgerChainTip().catch(() => {})
  }, [account])

  async function checkLedger() {
    if (!syncPeer || checking) return
    setChecking(true)
    setSyncMessage(null)
    try {
      const height = await requestLedgerChainSync(syncPeer)
      if (account === useProfileStore.getState().fingerprint) {
        setSyncMessage(`Проверка завершена. Высота локальной цепочки — ${height}.`)
      }
    } catch {
      if (account === useProfileStore.getState().fingerprint) {
        setSyncMessage('Проверка не удалась. Попробуйте ещё раз после подключения к узлу SpiritChat.')
      }
    } finally {
      if (account === useProfileStore.getState().fingerprint) setChecking(false)
    }
  }

  function connectToRelay() {
    const address = relayAddress.trim()
    const peerId = address.match(/\/p2p\/([1-9A-HJ-NP-Za-km-z]+)$/)?.[1]
    if (!address.startsWith('/') || !peerId) {
      setRequestedPeer(null)
      setDialMessage('Укажите multiaddr, заканчивающийся на /p2p/PeerID.')
      return
    }
    try {
      p2pDial(peerId, [address])
      setRequestedPeer(peerId)
      setDialMessage(null)
    } catch (error) {
      setRequestedPeer(null)
      setDialMessage(error instanceof Error ? error.message : 'Не удалось начать подключение.')
    }
  }

  // Read through the bridge rather than mirrored into the store: these are
  // synchronous native reads with no event to drive them, and a stale
  // value on a diagnostics screen is worse than no value.
  const [snapshot, setSnapshot] = useState(() => readNativeSnapshot())
  useEffect(() => {
    const timer = setInterval(() => setSnapshot(readNativeSnapshot()), 2000)
    return () => clearInterval(timer)
  }, [])

  const reachability = classifyReachability(snapshot.listenAddresses)
  const copy = REACHABILITY_COPY[reachability.kind]
  const failed = !snapshot.ready && !!snapshot.startupError
  const problem = entryProblem(network)
  const state = failed ? 'Не удалось подключиться' : !snapshot.ready ? 'Подключаемся…'
    : problem ? problem : syncPeer ? 'Есть соединение' : connectedPeers.length ? 'Проверяем соединение…' : network.link === 'ready' ? 'Готовы к поиску' : 'Ищем устройства…'

  return (
    <View style={[s.root, { paddingTop: insets.top + 10 }]}>
      <View style={s.header}>
        <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Назад">
          <GlassView style={s.backBtn} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </GlassView>
        </Pressable>
        <Text style={s.title}>Сеть</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 40, paddingHorizontal: 16, gap: 22 }}>

        <View style={[s.row, s.status]}>
          <View style={[s.dot, { backgroundColor: failed ? TONE_COLOR.bad : syncPeer && snapshot.ready ? TONE_COLOR.good : TONE_COLOR.warn }]} />
          <Text accessibilityLiveRegion="polite" style={s.rowValue}>{state}</Text>
        </View>

        <View>
          <SettingsGroup>
            <SettingsSwitch title="Обнаружение через интернет" icon="globe-outline" color="#2588ed"
              value={internetEnabled} disabled={!peerId} onChange={toggleDiscovery} />
            {internetEnabled && <SettingsSwitch separator title="Spirit Link" icon="link" color="#377ce5"
              value={network.linkEnabled} disabled={!peerId} onChange={on => {
                const apply = () => {
                  if (!peerId || peerId !== useProfileStore.getState().peerId) return
                  try {
                    setLinkEnabled(peerId, on)
                    useNetworkStore.getState().setInternet(account, true, on)
                  } catch { Alert.alert('Не удалось изменить настройку') }
                }
                if (on) confirmLink(apply)
                else apply()
              }} />}
            {internetEnabled && <SettingsRow separator icon="at" color="#20a8df" title="Имя пользователя"
              value={username ? '@' + username : 'Задать'} onPress={() => router.push('/settings/username')} />}
            <SettingsRow separator title="Прямая доставка" icon="flash" color="#ed941b"
              onPress={() => router.push('/settings/privacy')} />
          </SettingsGroup>
          <Text style={[s.hint, s.caption]}>
            {failed ? 'Попробуем снова. Подробности в разделе «Диагностика».'
              : !internetEnabled ? 'Для поиска по имени в разных сетях включите обнаружение на обоих устройствах.'
              : network.link === 'manual' ? 'Spirit Link приостановлен, пока заданы адреса вручную.'
              : network.link === 'failed' ? 'Spirit Link временно недоступен. Повторим автоматически. Прямые подключения продолжают работать.'
              : network.link === 'ready' && !username ? 'Чтобы вас нашли по имени, задайте его и дождитесь подтверждения. Также можно использовать QR-код.'
              : network.link === 'ready' ? 'Spirit Link доступен. Для связи из разных сетей откройте приложение и включите эту настройку на обоих устройствах.'
              : problem ? entryAdvice
              : !username ? 'Задайте имя, чтобы вас могли найти. Можно также поделиться QR-кодом.'
              : !syncPeer ? 'Поиск по имени станет доступен после подключения.'
              : 'Для поиска укажите точное имя собеседника в разделе «Чаты».'}
          </Text>
        </View>

        <SettingsGroup>
          {peerId && snapshot.peerId === peerId && <VolunteerRelay key={peerId} peerId={peerId}
            listeners={snapshot.listenAddresses} />}
          <SettingsRow title="Ручная настройка" icon="options" color="#7b65dd" separator={!!peerId && snapshot.peerId === peerId}
            expanded={advanced} onPress={() => setAdvanced(v => !v)} />
          {advanced && <View style={s.details}>
            {peerId && <EntryPoints key={peerId} peerId={peerId} />}
            <Section title="Подключить известный узел">
              <Text style={s.hint}>Введите адрес ноды SpiritChat, если автоматическое обнаружение не сработало.</Text>
              <TextInput
                accessibilityLabel="Адрес ноды SpiritChat"
                style={s.addressInput}
                placeholder="/dns4/host/tcp/4001/p2p/PeerID"
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                autoCorrect={false}
                value={relayAddress}
                onChangeText={setRelayAddress}
                onSubmitEditing={connectToRelay}
              />
              <Pressable onPress={connectToRelay} accessibilityRole="button">
                <Text style={s.connectLabel}>Подключиться</Text>
              </Pressable>
              {dialMessage ? <Text style={s.hint}>{dialMessage}</Text> : null}
              {requestedPeer ? <Text style={s.hint}>{
                ledgerPeers.includes(requestedPeer) ? 'Узел SpiritChat подключён.'
                  : connectedPeers.includes(requestedPeer) ? 'Транспорт подключён. Проверяем протокол SpiritChat.'
                  : lastDialFailure?.peerId === requestedPeer ? lastDialFailure.reason
                  : 'Ожидаем соединения с узлом.'
              }</Text> : null}
            </Section>
          </View>}
          <SettingsRow title="Диагностика" icon="pulse" color="#62748a" separator
            expanded={diagnostics} onPress={() => setDiagnostics(v => !v)} />
          {diagnostics && <View style={s.details}>
            <Section title="Достижимость">
              <View style={s.row}>
                <View style={[s.dot, { backgroundColor: TONE_COLOR[copy.tone] }]} />
                <Text style={s.rowValue}>{copy.label}</Text>
              </View>
              <Text style={s.hint}>{copy.detail}</Text>
              {network.link === 'ready' && <Text style={s.hint}>Здесь указана доступность по сетевым адресам. Дополнительно работает Spirit Link через HTTPS.</Text>}
            </Section>
            <Section title="Подключение">
              {internetEnabled && network.directory !== 'idle' && <Text style={s.hint}>{
                network.directory === 'loading' ? 'Проверяем дополнительные адреса…' :
                network.directory === 'empty' ? 'В общем списке пока нет узлов. Поиск рядом и по сохранённым адресам продолжается.' :
                network.directory === 'ready' ? 'Получены дополнительные адреса. Доступность проверяется при подключении.' :
                'Общий список временно недоступен. Повторим автоматически.'
              }</Text>}
              {internetEnabled && reservationError && reachability.kind !== 'relayed' ? (
                <Text style={s.hint}>Узел не предоставил маршрут. Попробуем другой автоматически.</Text>
              ) : null}
              {internetEnabled && <Field label={username ? '@' + username : 'Поиск по имени'} value={
                username ? nameStatus || 'Проверяем имя…' : 'Имя не задано. Для знакомства используйте QR-код.'
              } />}
              <Text style={s.hint}>{!internetEnabled ? 'Обнаружение через интернет выключено.' :
                invitationRoute(snapshot.listenAddresses, peerId) ? 'Есть адрес для приглашения через интернет.' :
                'Адрес для приглашения через интернет пока не получен.'}</Text>
            </Section>
            <Section title="Узел">
              <Field label="Активный аккаунт" value={account} />
              <Field label="Состояние" value={snapshot.ready ? 'запущен' : 'не запущен'} />
              {snapshot.startupError ? (
                <Field label="Ошибка запуска" value={snapshot.startupError} mono />
              ) : null}
              <Field label="Peer ID" value={snapshot.peerId ?? '—'} mono />
              <Field
                label="Высота цепочки"
                value={chainHeight === null ? 'нет данных' : String(chainHeight)}
              />
              <Field label="Узлы SpiritChat" value={String(ledgerPeers.length)} />
              <Field label="Связь с mix-ретрансляторами" value={String(knownMixRelays.filter(id => connectedPeers.includes(id)).length)} />
              <Field label="Реестр имён" value={
                lastSyncFailure ? 'Последняя проверка не удалась' : syncedAt !== null ? 'Проверен по цепочке пира' : ledgerPeers.length ? 'Ожидает синхронизации' : 'Ожидает узел SpiritChat'
              } />
              {lastSyncFailure ? <Text style={s.hint}>Ошибка синхронизации — {lastSyncFailure}</Text> : null}
              {syncPeer ? (
                <Pressable onPress={checkLedger} accessibilityRole="button" disabled={checking}>
                  <Text style={s.connectLabel}>{checking ? 'Проверяем реестр…' : 'Синхронизировать реестр имён'}</Text>
                </Pressable>
              ) : null}
              {syncMessage ? <Text style={s.hint}>{syncMessage}</Text> : null}
            </Section>

            <Section title={`Соединения (${connectedPeers.length})`}>
              {connectedPeers.length === 0 ? (
                <Text style={s.hint}>
                  Нет активных соединений.
                </Text>
              ) : (
                connectedPeers.map(peerId => <Text key={peerId} style={s.mono}>{peerId}</Text>)
              )}
            </Section>

            <Section title={`Слушает (${snapshot.listenAddresses.length})`}>
              {snapshot.listenAddresses.length === 0 ? (
                <Text style={s.hint}>Нет адресов.</Text>
              ) : (
                snapshot.listenAddresses.map(addr => <Text key={addr} style={s.mono}>{addr}</Text>)
              )}
            </Section>

            {locallyDiscovered.length > 0 ? (
              <Section title={`Найдены в локальной сети (${locallyDiscovered.length})`}>
                {locallyDiscovered.map(peerId => <Text key={peerId} style={s.mono}>{peerId}</Text>)}
              </Section>
            ) : null}
            {lastDialFailure ? (
              <Section title="Последняя неудачная попытка">
                <Field label="Пир" value={lastDialFailure.peerId ?? 'неизвестен'} mono />
                <Field label="Причина" value={lastDialFailure.reason} mono />
              </Section>
            ) : null}
          </View>}
        </SettingsGroup>

      </ScrollView>
    </View>
  )
}

function readNativeSnapshot() {
  // Every one of these throws when there is no live session (app still
  // starting, or signed out), which is itself a state worth showing rather
  // than crashing the screen over.
  let ready = false
  try { ready = p2pIsReady() } catch {}

  let peerId: string | null = null
  try { peerId = p2pLocalPeerId() } catch {}

  let startupError: string | null = null
  try { startupError = p2pLastStartupErrorDescription() } catch {}

  let listenAddresses: string[] = []
  try { listenAddresses = p2pListenAddresses() } catch {}

  return { ready, peerId, startupError, listenAddresses }
}

function VolunteerRelay({ peerId, listeners }: { peerId: string; listeners: string[] }) {
  const { s, colors } = useStyles()
  const [status, setStatus] = useState<VolunteerStatus | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [address, setAddress] = useState('')
  const routes = volunteerAddresses(listeners, peerId)
  useEffect(() => {
    function refresh() {
      try { setStatus(volunteerStatus(peerId)) } catch { setStatus(null) }
    }
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [peerId])
  function update(enabled: boolean) {
    try {
      setVolunteerRelay(peerId, enabled)
      setStatus(volunteerStatus(peerId))
      setAddress('')
    } catch {
      Alert.alert('Настройка не сохранена', 'Проверьте активный аккаунт и свободное место на устройстве.')
    }
  }
  function toggle(on: boolean) {
    if (!on) return update(false)
    Alert.alert('Помогать другим участникам?',
      'Телефон сможет передавать чужие зашифрованные данные через Wi-Fi и мобильную сеть. Это расходует трафик и заряд. Участникам сети будут видны IP и Peer ID этого аккаунта. Настройка сохранится после перезапуска. Пока узел работает, он помогает сети даже после переключения на другой аккаунт. При включении и выключении связь может ненадолго прерваться.',
      [{ text: 'Отмена', style: 'cancel' }, { text: 'Включить', onPress: () => update(true) }])
  }
  const busy = status?.requested !== status?.enabled
  return <>
    <SettingsRow title="Помощь сети" icon="swap-horizontal" color="#28ae7a"
      value={!status ? '…' : status.requested ? 'Вкл.' : 'Выкл.'} expanded={expanded}
      onPress={() => { setAddress(''); setExpanded(v => !v) }} />
    {expanded && <>
      <SettingsSwitch title="Ретрансляция через этот телефон" icon="git-network" color="#239d87"
        value={status?.requested ?? false} disabled={!status || busy} onChange={toggle} separator />
      <View style={s.relayBody}>
        <Text style={s.hint}>Помогает связаться людям без прямого соединения. До двух каналов одновременно, по 128 КиБ и 90 секунд на канал. Передача расходует заряд и мобильный трафик. Этот режим работает независимо от поиска по имени.</Text>
        {!status ? <Text style={s.hint}>Ждём запуска узла…</Text> : busy ?
          <Text style={s.hint}>Обновляем подключения…</Text> : status.enabled && <>
          <Text style={s.rowValue}>Каналы сейчас {status.circuits} из 2 · Резервы {status.reservations} из 8</Text>
          <Text style={s.hint}>Открыто каналов за сеанс {status.accepted}. Доступность из интернета зависит от сети. В фоне система может приостановить работу.</Text>
          {routes.length > 0 && <Pressable onPress={() => setAddress(routes.includes(address) ? '' : routes[0])} accessibilityRole="button">
            <Text style={s.connectLabel}>{routes.includes(address) ? 'Скрыть адрес' : 'Показать QR-код узла'}</Text>
          </Pressable>}
          {routes.includes(address) && <>
            <Text style={s.hint}>Выберите адрес, доступный другому устройству. Передавайте его только тем, кому доверяете. Адрес может измениться при смене сети или перезапуске.</Text>
            {routes.map(route => <Pressable key={route} onPress={() => setAddress(route)} accessibilityRole="radio"
                accessibilityState={{ checked: address === route }}>
              <Text style={[s.mono, address === route && { color: colors.accent }]}>{route.split('/p2p/')[0]}</Text>
            </Pressable>)}
            <View style={{ alignSelf: 'center', padding: 14, backgroundColor: '#fff', borderRadius: 12 }}>
              <QRCode value={address} size={192} />
            </View>
            <Text selectable style={s.mono}>{address}</Text>
            <Pressable accessibilityRole="button" onPress={() => Share.share({ message: address }).catch(() => Alert.alert('Не удалось отправить адрес'))}>
              <Text style={s.connectLabel}>Поделиться адресом</Text>
            </Pressable>
          </>}
        </>}
      </View>
    </>}
  </>
}

function EntryPoints({ peerId }: { peerId: string }) {
  const { s, colors } = useStyles()
  const [draft, setDraft] = useState('')
  const [saved, setSaved] = useState<string[]>([])
  const [loaded, setLoaded] = useState(false)
  const [status, setStatus] = useState('')
  const connected = useAccountNetwork(s => s.connectedPeers)
  const compatible = useAccountNetwork(s => s.ledgerPeers)
  const stats = entryPointStatus(saved, connected, compatible)
  function scan(value: string) {
    try {
      setDraft(appendNodeQr(draft, value, peerId))
      setStatus('Адрес добавлен в черновик. Сверьте Peer ID и нажмите «Сохранить узлы».')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Не удалось распознать адрес.')
    }
  }
  function load() {
    try {
      const entries = bootstrapPeers(peerId)
      setSaved(entries)
      setDraft(entries.join('\n'))
      setLoaded(true)
      setStatus('')
    } catch { setStatus('Узел ещё не запущен.') }
  }
  useEffect(load, [peerId])
  function save() {
    if (!loaded) { load(); return }
    const addresses = draft.split(/\s+/).filter(Boolean)
    try {
      setBootstrapPeers(peerId, addresses)
      setSaved(addresses)
      setStatus(addresses.length ? 'Адреса сохранены.' : 'Список адресов очищен.')
    } catch {
      setStatus('Не удалось сохранить. Проверьте адреса, Peer ID и доступность узла.')
    }
  }
  return <Section title="Узлы входа">
    <Text style={s.hint}>Добавьте адреса независимых узлов по одному на строку. Каждый узел видит ваш IP и Peer ID. Если указаны свои узлы, дополнительный список с GitHub не запрашивается.</Text>
    <TextInput multiline autoCapitalize="none" autoCorrect={false} value={draft} editable={loaded}
      accessibilityLabel="Адреса узлов входа" placeholder="/ip4/…/tcp/…/p2p/…" placeholderTextColor={colors.muted}
      onChangeText={v => { setDraft(v); setStatus('') }} style={[s.addressInput, { minHeight: 68, fontSize: 14 }]} />
    {loaded && <NodeScanner onScan={scan} />}
    <Pressable onPress={save} accessibilityRole="button">
      <Text style={s.connectLabel}>{loaded ? 'Сохранить узлы' : 'Повторить загрузку'}</Text>
    </Pressable>
    {!!status && <Text accessibilityLiveRegion="polite" style={s.hint}>{status}</Text>}
    {stats.total > 0 && <Text style={s.hint}>
      Подключено сохранённых узлов {stats.connected} из {stats.total}. Поддерживают синхронизацию цепочки {stats.compatible}.
    </Text>}
  </Section>
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const { s } = useStyles()
  return (
    <View style={{ gap: 8 }}>
      <Text style={s.sectionTitle}>{title}</Text>
      <View style={s.card}>{children}</View>
    </View>
  )
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const { s } = useStyles()
  return (
    <View style={{ gap: 2 }}>
      <Text style={s.fieldLabel}>{label}</Text>
      <Text style={mono ? s.mono : s.rowValue} selectable>{value}</Text>
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root:    { flex: 1, backgroundColor: colors.background },
  header:  { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingBottom: 16 },
  backBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  title:   { flex: 1, color: colors.text, fontSize: 17, fontWeight: '600', textAlign: 'center' },
  status: { paddingHorizontal: 14, paddingTop: 6 },
  caption: { marginTop: 8, marginHorizontal: 14 },
  details: { gap: 18, padding: 12, paddingBottom: 18 },
  relayBody: { paddingHorizontal: 14, paddingBottom: 16, gap: 10 },

  sectionTitle: { color: colors.secondary, fontSize: 13, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 },
  card:    { backgroundColor: colors.panel, borderRadius: 14, padding: 14, gap: 12 },

  row:       { flexDirection: 'row', alignItems: 'center', gap: 10 },
  dot:       { width: 10, height: 10, borderRadius: 5 },
  rowValue:  { color: colors.text, fontSize: 16 },
  fieldLabel:{ color: colors.secondary, fontSize: 12 },
  mono:      { color: colors.text, fontSize: 12, fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }) },
  addressInput: { padding: 10, borderRadius: 8, backgroundColor: colors.field, color: colors.text, fontSize: 16 },
  connectLabel: { color: colors.accent, fontSize: 16, paddingVertical: 6 },
  hint:      { color: colors.secondary, fontSize: 13, lineHeight: 18 },
}))
