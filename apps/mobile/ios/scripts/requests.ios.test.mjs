import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { requestRows } from '../utils/homeRows.ts'

const code = ts.transpileModule(readFileSync(new URL('../app/requests.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

// Run the actual screen callbacks with delayed persistence and a switchable account.
function mount(blockOK = true) {
  const events = []
  let dialog, finish, blur
  const account = { fingerprint: 'one', native: 'one' }
  const request = { peerId: 'p', peerFingerprint: '1234', lastMessageText: 'hello', lastMessageAt: 0 }
  const chat = { myFingerprint: 'one', conversations: { p: request },
    acceptRequest: () => new Promise(resolve => {
      events.push('accept')
      finish = () => { request.accepted = true; resolve() }
    }),
    deleteChat: () => events.push('delete') }
  const contacts = { myFingerprint: 'one', contacts: {} }
  const store = state => Object.assign(select => select(state), { getState: () => state })
  const jsx = (_, props) => props
  const modules = {
    react: { useRef: current => ({ current }), useState: v => [v, () => {}], useCallback: f => f, useMemo: f => f() },
    'react/jsx-runtime': { jsx },
    'react-native': { StyleSheet: { create: s => s }, Alert: { alert: (title, _, buttons) => {
      if (buttons) dialog = buttons
      else events.push(title)
    } } },
    'expo-router': { useRouter: () => ({ push: route => events.push('preview-' + route.params.userId),
      replace: route => events.push('open-' + route.params.userId) }), useFocusEffect: f => { blur = f() } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0 }) },
    '../store/appearance': { themedStyles: create => () => ({ s: create({}), colors: {} }) },
    '../components/NativeHome': { hasNativeDirectory: true }, '../utils/homeRows': { requestRows },
    '../modules/spiritchat-crypto-core': { fingerprint: () => account.native },
    '../store/profile': { useProfileStore: store(account) }, '../store/chat': { useChatStore: store(chat) },
    '../store/contacts': { useContactsStore: store(contacts) },
    '../store/consent': { useConsentStore: store({ apply: () => { events.push('block'); return blockOK } }) },
  }
  const out = {}
  new Function('require', 'exports', code)(name => modules[name], out)
  const { onAction } = out.default().children
  return { events, account, request, contacts, blur, act: action => onAction(action, 'p'),
    choose: index => dialog[index].onPress(), finish: () => finish() }
}

test('preview never accepts, double tap accepts exactly once and only navigates after persistence', async () => {
  const h = mount()
  h.act('pending')
  assert.deepEqual(h.events, ['preview-p'])
  h.act('accept')
  h.act('accept')
  h.act('pending')
  assert.deepEqual(h.events, ['preview-p', 'accept'])
  h.finish()
  await Promise.resolve()
  assert.deepEqual(h.events, ['preview-p', 'accept', 'open-p'])
})

test('a failed block cannot delete a request, delete alone never blocks', async () => {
  for (const [choice, success, expected] of [[2, false, ['block', 'Не удалось заблокировать отправителя']],
    [2, true, ['block', 'delete']], [1, true, ['delete']]]) {
    const h = mount(success)
    h.act('options')
    await h.choose(choice)
    assert.deepEqual(h.events, expected)
  }
})

test('stale dialogs and late acceptance cannot act across accounts, contacts or navigation', async () => {
  for (const change of [h => { h.account.native = 'two' }, h => { h.account.fingerprint = 'two' },
    h => { h.request.accepted = true }, h => { h.contacts.contacts.p = {} }, h => h.blur()]) {
    const h = mount()
    h.act('options')
    change(h)
    await h.choose(2)
    assert.deepEqual(h.events, [])
  }
  const h = mount()
  h.act('accept')
  h.blur()
  h.finish()
  await Promise.resolve()
  assert.deepEqual(h.events, ['accept'])
})
