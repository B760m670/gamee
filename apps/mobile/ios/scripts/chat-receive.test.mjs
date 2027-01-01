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
    multiGet: async keys => keys.map(k => [k, values.get(k) ?? null]),
    getItem: async k => values.get(k) ?? null,
    setItem: async (k, v) => values.set(k, v),
    removeItem: async k => values.delete(k),
  }
  const removed = []
  const archive = () => ({ localId: 'sent-id', localPath: 'file:///chat/archive.jpg', totalSize: 42 })
  const modules = {
    './contacts': { useContactsStore: { getState: () => ({ contacts: {} }) } },
    '@react-native-async-storage/async-storage': { default: storage },
    '../modules/spiritchat-crypto-core': { chatSendMessage: () => 'out1', chatSendMedia: archive,
      chatSendGroupMedia: archive, chatRemoveMedia: path => removed.push(path) },
  }
  const out = {}
  new Function('require', 'exports', js)(k => modules[k] ?? require(k), out)
  const state = out.useChatStore.getState
  await state().loadForFingerprint('bob')
  const groups = {}
  const source = ts.transpileModule(readFileSync(new URL('../store/groups.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  new Function('require', 'exports', source)(k => k === './chat' ? out : modules[k] ?? require(k), groups)
  return { state, storage, values, removed, group: groups.useGroupStore.getState }
}

test('first message appears under requests without scanning a code. Replies preserve acceptance', async () => {
  const { state } = await chat()
  state().handleChatEvent(receive(1, 'one'))
  assert.ok(state().conversations.alice)
  assert.notEqual(state().conversations.alice.accepted, true)
  await state().acceptRequest('alice')
  state().handleChatEvent(receive(2, 'two'))
  assert.equal(state().conversations.alice.accepted, true)
  state().handleChatEvent({ ...receive(3, ''), type: 'mediaReceived', localPath: 'file:///chat/a.png', mime: 'image/png' })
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

test('preview is read-only, consent survives an old index, inactive delivery and restart, delete revokes it', async () => {
  const { state, values } = await chat()
  state().handleChatEvent(receive(1, 'one'))
  await state().openConversation(peer)
  await state().sendMessage('alice', 'not allowed')
  await state().sendMedia('alice', 'file://local', 'image/png', null, null)
  assert.equal(state().messages.alice.length, 1)
  assert.notEqual(state().conversations.alice.accepted, true)
  const old = values.get('chat.bob.conversations')
  await state().acceptRequest('alice')
  await state().loadForFingerprint('other')
  values.set('chat.bob.conversations', old)
  state().handleChatEvent({ ...receive(2, 'other'), selfFingerprint: 'other' })
  assert.notEqual(state().conversations.alice.accepted, true)
  state().handleChatEvent(receive(2, 'two'))
  state().reset()
  await state().loadForFingerprint('bob')
  await state().openConversation(peer)
  assert.equal(state().conversations.alice.accepted, true)
  assert.deepEqual(state().messages.alice.map(m => m.text), ['one', 'two'])
  await state().deleteChat('alice')
  state().handleChatEvent(receive(3, 'three'))
  state().reset()
  await state().loadForFingerprint('bob')
  assert.notEqual(state().conversations.alice.accepted, true)
})

function loadStore(name, native, mocks = {}) {
  const code = ts.transpileModule(readFileSync(new URL('../store/' + name + '.ts', import.meta.url), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const out = {}
  const modules = { '../modules/spiritchat-crypto-core': native, ...mocks }
  new Function('require', 'exports', code)(k => modules[k] ?? require(k), out)
  return out
}

test('avatar retries on connection and keeps two simultaneous pointers separate', () => {
  const fetches = []
  const { requestPeerAvatar, handlePeerAvatarEvent: emit, usePeerAvatarStore } = loadStore('peerAvatars', {
    p2pFetchBlob: (...args) => fetches.push(args),
    p2pResolveAvatarPointer() {},
  })
  const a = requestPeerAvatar('a')
  const b = requestPeerAvatar('b')
  try {
    const id = fetches[0][1]
    emit({ type: 'blobFetchFailed', peerId: 'a', id })
    emit({ type: 'peerConnected', peerId: 'a' })
    assert.deepEqual(fetches[2], ['a', id])
    emit({ type: 'blobFetched', peerId: 'a', id, avatarPointer: '../bad' })
    assert.equal(fetches.length, 3)
    for (const peerId of ['a', 'b']) {
      emit({ type: 'blobFetched', peerId, id, avatarPointer: peerId.repeat(64) })
      assert.deepEqual(fetches.at(-1), [peerId, peerId.repeat(64)])
    }
    emit({ type: 'blobFetched', peerId: 'a', id: 'b'.repeat(64), localPath: 'wrong' })
    assert.deepEqual(usePeerAvatarStore.getState().localPaths, {})
    for (const peerId of ['b', 'a']) {
      emit({ type: 'blobFetched', peerId, id: peerId.repeat(64), localPath: peerId + '.jpg' })
    }
    assert.deepEqual(usePeerAvatarStore.getState().localPaths, { a: 'a.jpg', b: 'b.jpg' })
  } finally { a(); b() }
  emit({ type: 'peerConnected', peerId: 'b' })
  assert.equal(fetches.length, 5)
})

test('queued names survive restart, stay account scoped and require an owner and actual confirmations', async () => {
  const values = new Map()
  const profile = {
    fingerprint: 'bob', publicKey: 'key', username: null,
    persistUsername: async name => { profile.username = name },
  }
  let emit, owner, height = 0, submissions = 0, reads = 0
  const flush = () => new Promise(resolve => setImmediate(resolve))
  const tip = () => ({ type: 'chainTipChanged', hash: String(height), height })
  const claim = loadStore('usernameClaim', {
    LEDGER_CONFIRMATION_DEPTH: 6,
    fingerprint: () => profile.fingerprint,
    hasIdentity: () => true,
    addP2pEventListener: fn => { emit = fn; return () => { emit = null } },
    submitLedgerUsernameClaim: async () => { submissions++ },
    queryLedgerUsernameOwner: async () => {
      if (++reads > 20) throw new Error('recursive query')
      return owner ?? { status: 'not_found' }
    },
    queryLedgerChainTip: async () => { emit(tip()); return tip() },
  }, {
    './profile': { useProfileStore: { getState: () => profile } },
    '../utils/username': { validateUsername: () => null },
    '@react-native-async-storage/async-storage': { default: {
      getItem: async k => values.get(k) ?? null,
      setItem: async (k, v) => values.set(k, v),
      removeItem: async k => values.delete(k),
    } },
  })
  const status = () => claim.useUsernameClaim.getState().status
  let stop = claim.watchUsername('bob')
  try {
    await flush()
    await claim.beginClaim('android')
    await flush()
    assert.equal(status().kind, 'pending')
    assert.equal(profile.username, null)
    stop()
    stop = claim.watchUsername(profile.fingerprint = 'other')
    await flush()
    assert.equal(status().kind, 'idle')
    stop()
    stop = claim.watchUsername(profile.fingerprint = 'bob')
    await flush()
    assert.equal(submissions, 2)
    assert.equal(status().kind, 'pending')
    owner = { status: 'found', ownerPublicKeyBase64: 'key', claimedAtHeight: 1 }
    height = 1
    emit(tip())
    await flush()
    assert.equal(profile.username, 'android')
    assert.deepEqual(status(), { kind: 'confirming', depth: 1 })
    height = 6
    emit(tip())
    await flush()
    assert.equal(status().kind, 'confirmed')
    assert.equal(values.size, 0)
    assert.ok(reads < 8)
  } finally { stop() }
})

const attachment = (name, groupId = null) => ({
  ...receive(21, ''), type: 'mediaReceived', localPath: 'file:///chat/' + name,
  mime: 'video/mp4', totalSize: 42, durationMs: 1200, filename: null, groupId,
})

test('sent media uses the durable copy and deletion only removes that copy', async () => {
  const { state, removed } = await chat()
  await state().openConversation(peer)
  await state().sendMedia('alice', 'file:///cache/input.jpg', 'image/jpeg', null, null)
  state().reset()
  await state().loadForFingerprint('bob')
  await state().openConversation(peer)
  const [message] = state().messages.alice
  assert.equal(message.media.localPath, 'file:///chat/archive.jpg')
  assert.equal(message.media.totalSize, 42)
  await state().deleteMessage('alice', message.localId)
  assert.deepEqual(removed, ['file:///chat/archive.jpg'])
})

test('media received by another account survives switching without leaking into direct chats', async () => {
  const { state, group } = await chat()
  await state().loadForFingerprint('other')
  await group().loadForFingerprint('other', 'other-peer')
  for (const event of [attachment('1.mp4'), attachment('2.mp4'), attachment('3.mp4', 'team')]) {
    state().handleChatEvent(event)
    group().handleChatEvent(event)
  }
  assert.deepEqual(state().conversations, {})
  assert.deepEqual(group().messages, {})
  await state().loadForFingerprint('bob')
  await state().openConversation(peer)
  const list = state().messages.alice
  assert.deepEqual(list.map(m => m.media.localPath), ['file:///chat/1.mp4', 'file:///chat/2.mp4'])
  assert.notEqual(list[0].localId, list[1].localId)
  await group().loadForFingerprint('bob', 'bob-peer')
  assert.equal((await group().openGroup('team'))[0].media.localPath, 'file:///chat/3.mp4')
})

test('an unopened group retains earlier sent media when a new attachment arrives', async () => {
  const { group } = await chat()
  await group().loadForFingerprint('bob', 'bob-peer')
  await group().openGroup('team')
  group().sendMedia('team', 'file:///cache/picked.jpg', 'image/jpeg', null, null)
  group().reset()
  await group().loadForFingerprint('bob', 'bob-peer')
  group().handleChatEvent(attachment('new.mp4', 'team'))
  await group().openGroup('team')
  group().reset()
  await group().loadForFingerprint('bob', 'bob-peer')
  const history = await group().openGroup('team')
  assert.deepEqual(history.map(m => m.media.localPath), ['file:///chat/archive.jpg', 'file:///chat/new.mp4'])
})


test('only the changed outgoing row is replaced, repeated and missing receipts keep the snapshot', async () => {
  const { state } = await chat()
  await state().openConversation(peer)
  await state().sendMessage('alice', 'message')
  state().handleChatEvent(receive(2, 'reply'))
  const history = () => state().messages.alice
  const before = history()
  const ack = { type: 'messageSent', selfFingerprint: 'bob', peerId: 'alice', localId: 'out1', transport: 'direct' }
  state().handleChatEvent(ack)
  const delivered = history()
  assert.notEqual(delivered, before)
  assert.equal(delivered[0].status, 'peerAccepted')
  assert.equal(delivered[1], before[1])
  state().handleChatEvent(ack)
  state().handleChatEvent({ ...ack, localId: 'deleted' })
  state().handleChatEvent({ ...ack, localId: delivered[1].localId })
  assert.equal(history(), delivered)
})

const timeline = {}
const timelineSource = ts.transpileModule(readFileSync(new URL('../utils/timeline.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
new Function('exports', timelineSource)(timeline)

test('inverted timeline reads only the requested rows and retains their identity', () => {
  const data = Array.from({ length: 50000 }, (_, i) => ({ localId: String(i) }))
  let reads = 0
  const history = new Proxy(data, { get(target, key) {
    if (key !== 'length') reads++
    return target[key]
  } })
  assert.equal(timeline.messageCount(history), 50000)
  assert.equal(timeline.newestFirst(history, 0), data[49999])
  assert.equal(timeline.newestFirst(history, 123), data[49876])
  assert.equal(timeline.newestFirst(history, 49999), data[0])
  assert.equal(reads, 3)
})

test('only live appends trigger motion, not hydration, status, deletion or a replaced history', () => {
  const a = { localId: 'a' }, b = { localId: 'b' }
  const empty = { count: 0, ready: true }
  const seen = { count: 1, ready: true, lastId: 'a' }
  assert.equal(timeline.appendedTo(empty, [a], true), true)
  assert.equal(timeline.appendedTo({ ...empty, ready: false }, [a], true), false)
  assert.equal(timeline.appendedTo(empty, [a], false), false)
  assert.equal(timeline.appendedTo(seen, [a, b], true), true)
  assert.equal(timeline.appendedTo(seen, [{ ...a, status: 'peerAccepted' }], true), false)
  assert.equal(timeline.appendedTo(seen, [], true), false)
  assert.equal(timeline.appendedTo(seen, [b, a], true), false)
})
