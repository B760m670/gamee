import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const js = ts.transpileModule(readFileSync(new URL('../store/chat.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
const peer = { peerId: 'alice', peerFingerprint: '123', peerPublicKeyBase64: 'test', peerUsername: null }
const receive = (at, text) => ({ ...peer, type: 'messageReceived', selfFingerprint: 'bob', at, plaintext: text })

async function chat() {
  const values = new Map()
  const storage = {
    getItem: async k => values.get(k) ?? null,
    setItem: async (k, v) => values.set(k, v),
    removeItem: async k => values.delete(k),
  }
  const modules = {
    '@react-native-async-storage/async-storage': { default: storage },
    '../modules/spiritchat-crypto-core': { chatSendMessage: () => 'out1' },
  }
  const out = {}
  new Function('require', 'exports', js)(k => modules[k] ?? require(k), out)
  const state = out.useChatStore.getState
  await state().loadForFingerprint('bob')
  return { state, storage, values }
}

test('first message appears under requests without scanning a code. Replies preserve acceptance', async () => {
  const { state } = await chat()
  state().handleChatEvent(receive(1, 'one'))
  assert.ok(state().conversations.alice)
  assert.notEqual(state().conversations.alice.accepted, true)
  await state().acceptRequest('alice')
  state().handleChatEvent(receive(2, 'two'))
  assert.equal(state().conversations.alice.accepted, true)
  state().handleChatEvent({ ...receive(3, ''), type: 'mediaReceived', mime: 'image/png' })
  assert.equal(state().conversations.alice.accepted, true)
})

test('receiving before opening a chat after a restart retains history and consent', async () => {
  const { state } = await chat()
  await state().openConversation(peer)
  await state().sendMessage(peer.peerId, 'earlier')
  state().reset()
  await state().loadForFingerprint('bob')
  state().handleChatEvent(receive(2, 'next'))
  state().handleChatEvent(receive(3, 'latest'))
  await state().openConversation(peer)
  assert.deepEqual(state().messages.alice.map(m => m.text), ['earlier', 'next', 'latest'])
  assert.equal(state().conversations.alice.accepted, true)
})

test('a late read when opening a chat cannot erase an incoming message or cross accounts', async () => {
  const { state, storage } = await chat()
  const read = storage.getItem
  let release
  storage.getItem = () => new Promise(resolve => { release = resolve })
  const opened = state().openConversation(peer)
  storage.getItem = read
  state().handleChatEvent(receive(4, 'arrived'))
  release(null)
  await opened
  assert.equal(state().messages.alice?.[0]?.text, 'arrived')
  state().reset()
  await state().loadForFingerprint('bob')
  const opening = state().openConversation(peer)
  await state().loadForFingerprint('charlie')
  await opening
  assert.equal(state().messages.alice, undefined)
})

test('a delivery status received after relaunch is available before opening the chat', async () => {
  const { state } = await chat()
  await state().openConversation(peer)
  await state().sendMessage('alice', 'message')
  state().reset()
  await state().loadForFingerprint('bob')
  state().handleChatEvent({ type: 'messageSent', selfFingerprint: 'bob', peerId: 'alice', localId: 'out1', transport: 'direct' })
  await state().openConversation(peer)
  assert.equal(state().messages.alice[0].status, 'peerAccepted')
})
