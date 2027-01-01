import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

// Exercise the actual Expo callbacks with a delayed permission answer,
// a fake recorder and synchronous focus/blur. No camera, keys or transport.
function mount() {
  const events = []
  let permission, blur, onState
  const profile = { fingerprint: 'one' }
  const store = select => select(profile)
  store.getState = () => profile
  const jsx = (type, props) => typeof type === 'function' ? type(props) : props
  const modules = {
    'react/jsx-runtime': { jsx },
    react: { useRef: current => ({ current }), useState: v => [v, () => {}], useCallback: f => f },
    'react-native': { AppState: { addEventListener: (_, f) => { onState = f; return { remove() {} } } } },
    expo: { requireNativeView: name => name, requireOptionalNativeModule: () => true },
    'expo-router': { useFocusEffect: f => { blur = f() }, useLocalSearchParams: () => ({ userId: 'peer' }) },
    '../store/profile': { useProfileStore: store },
    '../modules/spiritchat-crypto-core': {
      hasMicrophonePermission: () => false,
      requestMicrophonePermission: () => new Promise(resolve => { permission = resolve }),
      voiceRecordingStart: () => events.push('record'),
      voiceRecordingStop: () => events.push('stop'),
      voiceRecordingCancel: () => events.push('cancel'),
    },
  }
  const code = ts.transpileModule(readFileSync(new URL('../components/ChatInputBar.ios.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const out = {}
  new Function('require', 'exports', code)(name => modules[name], out)
  const bar = out.ChatInputBar({ onSend: text => events.push(text), onAttach: () => events.push('attach'),
    onSendVoice: () => events.push('voice') })
  return { events, profile, blur, onState, allow: () => permission(true),
    act: (key, value = '') => bar.onComposerAction({ nativeEvent: { key, value } }) }
}

test('permission arriving after release or blur cannot start the recorder', async () => {
  for (const end of [h => h.act('stop'), h => h.blur(), h => h.onState('background')]) {
    const h = mount()
    const result = h.act('start')
    end(h)
    h.allow()
    await result
    assert.deepEqual(h.events, [])
  }
})

test('dragging to cancel, losing focus and accidental taps never send voice', async () => {
  for (const end of [h => h.act('cancel'), h => h.blur(), h => h.act('stop')]) {
    const h = mount()
    const result = h.act('start')
    h.allow()
    await result
    end(h)
    await h.act('stop')
    assert.deepEqual(h.events, ['record', 'cancel'])
  }
})

test('account changes invalidate old send, microphone and attachment events', async () => {
  const h = mount()
  await h.act('send', ' ')
  await h.act('send', 'Привет!')
  await h.act('attach')
  const result = h.act('start')
  h.profile.fingerprint = 'two'
  h.allow()
  await result
  await h.act('send', 'old')
  await h.act('attach')
  assert.deepEqual(h.events, ['Привет!', 'attach'])
})
