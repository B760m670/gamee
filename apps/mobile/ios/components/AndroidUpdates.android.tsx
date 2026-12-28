import { useEffect, useRef, useState } from 'react'
import { AppState, DeviceEventEmitter, Modal, Pressable, StyleSheet, Switch, Text, View } from 'react-native'
import { requireNativeModule } from 'expo-modules-core'
import { Ionicons } from '@expo/vector-icons'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { SettingsRow } from './SettingsRow'

type Build = { code: number; name: string; size: number }
type Phase = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'installing' | 'permission' | 'current' | 'error'
const native = requireNativeModule<{
  version(): string
  check(): Promise<Build | null>
  download(code: number): Promise<boolean>
  progress(): number
  cancel(): void
  install(code: number): Promise<'permission' | 'installer'>
}>('SpiritUpdates')
const OPEN = 'spirit.openUpdates'
const AUTO = 'spirit.android.autoUpdates'
const version = native.version()

export function UpdatesRow() {
  return (
    <SettingsRow onPress={() => DeviceEventEmitter.emit(OPEN)}>
      <View style={s.icon}><Ionicons name="cloud-download-outline" size={18} color="white" /></View>
      <Text style={s.label}>Обновления</Text>
      <Ionicons name="chevron-forward" size={16} color="#79797f" />
    </SettingsRow>
  )
}

export function AndroidUpdates() {
  const [visible, show] = useState(false)
  const [auto, setAuto] = useState(true)
  const [phase, setPhase] = useState<Phase>('idle')
  const [build, setBuild] = useState<Build | null>(null)
  const [percent, setPercent] = useState(0)
  const [error, setError] = useState('')
  const busy = useRef(false)
  const last = useRef(0)
  const enabled = useRef(true)
  const opened = useRef(false)
  const dismissed = useRef(0)
  const pending = useRef(false)

  function open() {
    opened.current = true
    show(true)
  }
  function close() {
    if (phase === 'installing') return
    if (phase === 'downloading') native.cancel()
    dismissed.current = build?.code ?? 0
    opened.current = false
    show(false)
  }
  function fail(message: string) {
    setError(message)
    setPhase('error')
  }

  async function check(manual: boolean) {
    if (busy.current) return
    if (!manual && (!enabled.current || opened.current || Date.now() - last.current < 6 * 3600000)) return
    busy.current = true
    last.current = Date.now()
    setPhase('checking')
    try {
      const result = await native.check()
      setBuild(result)
      setPhase(result ? 'available' : 'current')
      if (!manual && result && enabled.current && result.code !== dismissed.current) {
        if (AppState.currentState === 'active') open()
        else pending.current = true
      }
    } catch {
      fail('Не удалось проверить обновления. Проверьте доступ к GitHub и повторите попытку.')
    } finally { busy.current = false }
  }

  useEffect(() => {
    let alive = true
    AsyncStorage.getItem(AUTO).then(value => {
      if (!alive) return
      enabled.current = value !== 'off'
      setAuto(enabled.current)
      void check(false)
    }).catch(() => {})
    const manual = DeviceEventEmitter.addListener(OPEN, () => {
      open()
      void check(true)
    })
    const listener = AppState.addEventListener('change', state => {
      if (state !== 'active') return
      if (pending.current && enabled.current) {
        pending.current = false
        open()
      } else void check(false)
    })
    return () => { alive = false; manual.remove(); listener.remove() }
  }, [])

  async function download() {
    if (!build || busy.current) return
    busy.current = true
    setPercent(0)
    setPhase('downloading')
    const timer = setInterval(() => setPercent(native.progress()), 300)
    try {
      setPhase(await native.download(build.code) ? 'ready' : 'available')
    } catch {
      fail('Загрузка или проверка файла не удалась. Проверьте подключение, свободное место и подпись установленной версии.')
    } finally {
      clearInterval(timer)
      busy.current = false
    }
  }

  async function install() {
    if (!build || busy.current) return
    busy.current = true
    setPhase('installing')
    try {
      const step = await native.install(build.code)
      setPhase(step === 'permission' ? 'permission' : 'ready')
    } catch {
      fail('Не удалось запустить установку. Проверьте разрешение на установку приложений из SpiritChat.')
    } finally { busy.current = false }
  }

  const downloading = phase === 'downloading'
  const ready = phase === 'ready' || phase === 'permission'
  const text: Record<Phase, string> = {
    idle: '', checking: 'Проверяем обновления…',
    available: build ? 'Доступна версия ' + build.name + ' · ' + Math.ceil(build.size / 1048576) + ' МБ' : '',
    downloading: percent < 100 ? 'Загрузка · ' + percent + '%' : 'Проверяем файл…',
    ready: 'Файл проверен. Если Android запросит разрешение на установку из SpiritChat, включите его и вернитесь сюда.',
    permission: 'После выдачи разрешения нажмите «Установить» ещё раз.',
    installing: 'Подготовка к установке…', current: 'Установлена последняя версия.', error,
  }
  const action = ready ? 'Установить' : phase === 'available' ? 'Скачать обновление' : 'Проверить ещё раз'
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={close}>
      <View style={s.shade}>
        <View style={s.card}>
          <Text style={s.title}>Обновления SpiritChat</Text>
          <Text style={s.note}>Версия на устройстве · {version}</Text>
          <Text accessibilityLiveRegion="polite" style={s.body}>{text[phase]}</Text>
          {downloading && <View style={s.track}><View style={[s.bar, { width: `${percent}%` }]} /></View>}
          <View style={s.line}>
            <Text style={s.label}>Автопроверка</Text>
            <Switch accessibilityLabel="Автопроверка обновлений" value={auto} onValueChange={value => {
              enabled.current = value
              setAuto(value)
              AsyncStorage.setItem(AUTO, value ? 'on' : 'off').catch(() => {})
            }} />
          </View>
          <Text style={s.note}>При проверке GitHub видит ваш IP-адрес. Файл загружается только по вашему запросу.</Text>
          {!downloading && phase !== 'checking' && phase !== 'installing' && (
            <Pressable accessibilityRole="button" onPress={() => ready ? install() : phase === 'available' ? download() : check(true)} style={s.button}>
              <Text style={s.cta}>{action}</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" onPress={close} disabled={phase === 'installing'} style={s.close}>
            <Text style={s.link}>{downloading ? 'Отменить загрузку' : 'Закрыть'}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  )
}

const s = StyleSheet.create({
  icon: { backgroundColor: '#278358', borderRadius: 8, width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, color: '#fff', fontSize: 17 },
  shade: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#000a', padding: 20 },
  card: { width: '100%', maxWidth: 440, backgroundColor: '#1c1c1e', borderRadius: 24, padding: 22 },
  title: { color: '#fff', fontSize: 21, fontWeight: '700' },
  body: { color: '#fff', fontSize: 16, marginVertical: 18, lineHeight: 23 },
  line: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  note: { color: '#b0b0b8', fontSize: 14, marginTop: 8, lineHeight: 20 },
  button: { marginTop: 20, backgroundColor: '#2167dc', padding: 15, borderRadius: 14 },
  cta: { textAlign: 'center', color: '#fff', fontSize: 16, fontWeight: '600' },
  close: { paddingTop: 17, paddingBottom: 4 },
  link: { color: '#77adff', textAlign: 'center', fontSize: 16 },
  track: { height: 5, borderRadius: 3, backgroundColor: '#444450', overflow: 'hidden' },
  bar: { height: 5, backgroundColor: '#438cff' },
})
