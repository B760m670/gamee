import { themedStyles } from '../../store/appearance'
import { useEffect, useRef, useState } from 'react'
import {
  View, Text, TextInput, Pressable, ScrollView, StyleSheet, ActivityIndicator, KeyboardAvoidingView, Platform, Alert,
} from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { GlassView } from '../../components/GlassView'
import { useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useProfileStore } from '../../store/profile'
import { beginClaim, dismissClaim, stopTracking, useUsernameClaim, type ClaimStatus as SubmitStatus } from '../../store/usernameClaim'
import { validateUsername } from '../../utils/username'
import {
  queryLedgerUsernameOwner,
  LEDGER_CONFIRMATION_DEPTH,
} from '../../modules/spiritchat-crypto-core'

const BTN_H = 44

// Whether this exact @handle currently resolves to someone on the ledger —
// separate from `SubmitStatus` below, which only exists once the user has
// actually pressed "Готово" for a *new* name.
type CheckStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'available'; name: string }
  | { kind: 'mine'; name: string }
  | { kind: 'taken' }
  | { kind: 'invalid'; message: string }
  | { kind: 'error'; message: string }

export default function UsernameScreen() {
  const { s, colors } = useStyles()
  const router = useRouter()
  const insets = useSafeAreaInsets()
  const savedUsername = useProfileStore(s => s.username)
  const publicKey = useProfileStore(s => s.publicKey)
  const persistUsername = useProfileStore(s => s.persistUsername)
  const submit = useUsernameClaim(s => s.status)
  const claimName = useUsernameClaim(s => s.name)
  useEffect(() => () => dismissClaim(), [])

  const [text, setText]     = useState(savedUsername ?? '')
  const [check, setCheck]   = useState<CheckStatus>({ kind: 'idle' })
  const checkToken = useRef(0)

  const normalized = text.trim().toLowerCase().replace(/^@/, '')

  // Checks whether the typed name is available — paused once a submission
  // is in flight, since editing the input is hidden then anyway.
  useEffect(() => {
    if (submit.kind !== 'idle') return

    // A chain reorganisation can remove a previously confirmed local name.
    // Check the saved value too so the owner can explicitly re-submit it.
    const token = ++checkToken.current
    if (normalized.length === 0) {
      setCheck({ kind: 'idle' })
      return
    }
    const validationError = validateUsername(normalized)
    if (validationError) {
      setCheck({ kind: 'invalid', message: validationError })
      return
    }

    setCheck({ kind: 'checking' })
    const timer = setTimeout(async () => {
      try {
        const owner = await queryLedgerUsernameOwner(normalized)
        if (checkToken.current !== token) return
        if (owner.status === 'not_found') {
          setCheck({ kind: 'available', name: normalized })
        } else if (owner.ownerPublicKeyBase64 === publicKey) {
          setCheck({ kind: 'mine', name: normalized })
        } else {
          setCheck({ kind: 'taken' })
        }
      } catch {
        if (checkToken.current !== token) return
        setCheck({ kind: 'error', message: 'Не удалось проверить имя. Попробуйте позже.' })
      }
    }, 500)

    return () => clearTimeout(timer)
  }, [text, savedUsername, publicKey, submit.kind])

  const editing = submit.kind === 'idle'
  const resubmit = normalized === savedUsername && check.kind === 'available' && check.name === normalized
  const canSave = editing && (resubmit || (normalized !== (savedUsername ?? '') &&
    (normalized.length === 0 || ((check.kind === 'available' || check.kind === 'mine') && check.name === normalized))))

  async function handleSave() {
    if (!canSave) return

    if (normalized.length === 0) {
      await persistUsername('')
      router.back()
      return
    }
    if (check.kind === 'mine') {
      // Already confirmed and owned by this device — nothing to
      // (re)submit, just make sure the locally saved label matches.
      await persistUsername(normalized)
      router.back()
      return
    }

    await beginClaim(normalized)
  }

  return (
    <KeyboardAvoidingView style={s.root} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <View style={[s.btnOverlay, { top: insets.top + 10, left: 16 }]}>
        <Pressable onPress={() => router.back()}>
          <GlassView style={s.backBtn} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
            <Ionicons name="chevron-back" size={22} color={colors.text} />
          </GlassView>
        </Pressable>
      </View>

      {editing ? (
        <View style={[s.btnOverlay, { top: insets.top + 10, right: 16 }]}>
          <Pressable onPress={handleSave} disabled={!canSave}>
            <GlassView style={[s.saveBtn, !canSave && s.saveBtnDisabled]} glassEffectStyle="regular" isInteractive colorScheme={colors.mode}>
              <Text style={[s.saveText, !canSave && s.saveTextDisabled]}>{resubmit ? 'Повторить' : 'Готово'}</Text>
            </GlassView>
          </Pressable>
        </View>
      ) : null}

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingTop: insets.top + 70, paddingBottom: insets.bottom + 40, paddingHorizontal: 24 }}
        showsVerticalScrollIndicator={false}
      >
        <Text style={s.title}>Имя пользователя</Text>

        {editing ? (
          <>
            <Text style={s.subtitle}>
              Имя будет видно всем. Поиск обновляется не сразу. Перед первым сообщением сверьте идентификаторы с собеседником.
            </Text>

            <View style={s.inputRow}>
              <Text style={s.at}>@</Text>
              <TextInput
                style={s.input}
                value={text}
                onChangeText={(t) => setText(t.replace(/\s/g, '').replace(/^@/, ''))}
                placeholder="username"
                placeholderTextColor={colors.muted}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={32}
                returnKeyType="done"
                onSubmitEditing={handleSave}
              />
              {check.kind === 'checking' && <ActivityIndicator size="small" color={colors.muted} />}
            </View>

            {resubmit ? (
              <Text style={s.statusHint}>Это имя пока не подтверждено. Нажмите «Повторить», чтобы отправить заявку снова.</Text>
            ) : <CheckStatusLine status={check} />}

            {savedUsername ? (
              <Pressable
                style={({ pressed }) => [s.clearBtn, pressed && s.clearBtnPressed]}
                onPress={() => setText('')}
              >
                <Text style={s.clearText}>Убрать имя пользователя</Text>
              </Pressable>
            ) : null}
          </>
        ) : (
          <SubmitProgress username={claimName} status={submit} onRetry={() => { setText(claimName); dismissClaim() }} onDone={() => router.back()} />
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

function CheckStatusLine({ status }: { status: CheckStatus }) {
  const { s } = useStyles()
  switch (status.kind) {
    case 'checking':
      return <Text style={s.statusHint}>Проверяем имя…</Text>
    case 'available':
      return <Text style={s.statusOk}>Похоже, имя свободно</Text>
    case 'mine':
      return <Text style={s.statusOk}>Это ваше имя</Text>
    case 'taken':
      return <Text style={s.statusErr}>Занято другим аккаунтом</Text>
    case 'invalid':
      return <Text style={s.statusErr}>{status.message}</Text>
    case 'error':
      return <Text style={s.statusErr}>{status.message}</Text>
    default:
      return null
  }
}

function SubmitProgress({
  username, status, onRetry, onDone,
}: {
  username: string
  status: Exclude<SubmitStatus, { kind: 'idle' }>
  onRetry: () => void
  onDone: () => void
}) {
  const { s, colors } = useStyles()
  return (
    <View style={s.progress}>
      <Text style={s.progressHandle}>{`@${username}`}</Text>

      {status.kind === 'submitting' ? (
        <>
          <ActivityIndicator color={colors.muted} style={s.progressSpinner} />
          <Text style={s.progressHint}>Отправляем заявку…</Text>
        </>
      ) : status.kind === 'pending' ? (
        <>
          <ActivityIndicator color={colors.muted} style={s.progressSpinner} />
          <Text style={s.progressHint}>Заявка сохранена. Экран можно закрыть. Для подтверждения оставьте приложение открытым на зарядке.</Text>
        </>
      ) : status.kind === 'confirming' ? (
        <>
          <ActivityIndicator color={colors.muted} style={s.progressSpinner} />
          <Text style={s.progressHint}>{`Получено подтверждений ${status.depth} из ${LEDGER_CONFIRMATION_DEPTH}. Можно закрыть этот экран.`}</Text>
        </>
      ) : status.kind === 'confirmed' ? (
        <>
          <Ionicons name="checkmark-circle" size={40} color={colors.success} style={s.progressSpinner} />
          <Text style={s.progressOk}>Имя подтверждено на этом устройстве. У других оно может появиться позже.</Text>
          <Pressable style={({ pressed }) => [s.doneBtn, pressed && s.doneBtnPressed]} onPress={onDone}>
            <Text style={s.doneText}>Готово</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Ionicons name="close-circle" size={40} color={colors.danger} style={s.progressSpinner} />
          <Text style={s.progressErr}>{status.reason}</Text>
          <Pressable style={({ pressed }) => [s.doneBtn, pressed && s.doneBtnPressed]} onPress={onRetry}>
            <Text style={s.doneText}>Попробовать снова</Text>
          </Pressable>
        </>
      )}
      {status.kind === 'pending' && (
        <Pressable onPress={() => Alert.alert('Выбрать другое имя?', 'Перестанем отслеживать эту заявку. Уже отправленная заявка всё ещё может попасть в реестр.', [
          { text: 'Отмена', style: 'cancel' },
          { text: 'Выбрать другое', onPress: () => stopTracking().catch(() => Alert.alert('Не удалось сохранить решение')) },
        ])}>
          <Text style={s.clearText}>Выбрать другое имя</Text>
        </Pressable>
      )}
      {(status.kind === 'pending' || status.kind === 'confirming') && (
        <Pressable style={s.doneBtn} onPress={onDone}>
          <Text style={s.doneText}>Закрыть</Text>
        </Pressable>
      )}
    </View>
  )
}

const useStyles = themedStyles(colors => StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },

  title:    { color: colors.text, fontSize: 26, fontWeight: '700', marginBottom: 10 },
  subtitle: { color: colors.muted, fontSize: 14, lineHeight: 20, marginBottom: 24 },

  inputRow: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.separator,
    borderRadius: 14, paddingHorizontal: 16, paddingVertical: 14,
  },
  at:    { color: colors.muted, fontSize: 17, fontWeight: '600' },
  input: { flex: 1, color: colors.text, fontSize: 17, paddingVertical: 0 },

  statusOk:   { color: colors.success, fontSize: 13, marginTop: 10, marginHorizontal: 4 },
  statusHint: { color: colors.secondary, fontSize: 13, marginTop: 10, marginHorizontal: 4 },
  statusErr: { color: colors.danger, fontSize: 13, marginTop: 10, marginHorizontal: 4 },

  clearBtn:        { marginTop: 28, alignItems: 'center', paddingVertical: 12 },
  clearBtnPressed: { opacity: 0.7 },
  clearText:       { color: colors.danger, fontSize: 15, fontWeight: '500' },

  progress: { alignItems: 'center', paddingTop: 40, gap: 4 },
  progressHandle: { color: colors.text, fontSize: 22, fontWeight: '700', marginBottom: 16 },
  progressSpinner: { marginBottom: 12 },
  progressHint: { color: colors.secondary, fontSize: 14, textAlign: 'center', lineHeight: 20 },
  progressOk:   { color: colors.success, fontSize: 15, textAlign: 'center', lineHeight: 20 },
  progressErr:  { color: colors.danger, fontSize: 15, textAlign: 'center', lineHeight: 20 },

  doneBtn: {
    marginTop: 24, backgroundColor: colors.primary, borderRadius: 12,
    paddingVertical: 12, paddingHorizontal: 24,
  },
  doneBtnPressed: { opacity: 0.8 },
  doneText:       { color: colors.onAccent, fontSize: 15, fontWeight: '600' },

  btnOverlay: { position: 'absolute', zIndex: 10 },
  backBtn: {
    width: BTN_H, height: BTN_H, borderRadius: BTN_H / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  saveBtn: {
    height: BTN_H, paddingHorizontal: 14, borderRadius: BTN_H / 2,
    alignItems: 'center', justifyContent: 'center',
  },
  saveBtnDisabled: { opacity: 0.4 },
  saveText:        { color: colors.text, fontSize: 17, fontWeight: '600' },
  saveTextDisabled: { color: colors.secondary },
}))
