import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inboxRows, contactRows, requestRows, searchRows } from '../utils/homeRows.ts'

const peer = { peerId: 'target', peerFingerprint: '1234', peerPublicKeyBase64: 'not-for-ui', peerUsername: 'friend' }

test('a pending request supplies a count, not a row with an untrusted message', () => {
  assert.deepEqual(inboxRows([], [], 2), [
    { kind: 'requests', id: 'inbox', title: 'Запросы на переписку', time: '2' }
  ])
})

test('inbox keeps group and peer actions distinct, with bounded preview and no key material', () => {
  const rows = inboxRows([{ ...peer, lastMessageText: 'x'.repeat(10000), lastMessageAt: 0, accepted: true }],
    [{ groupId: 'target', name: 'Friends', members: ['not-for-ui'] }], 0)
  assert.deepEqual(rows.map(row => row.kind), ['group', 'chat'])
  assert.equal(rows[1].subtitle.length, 256)
  assert.equal(rows[1].title, '@friend')
  assert.equal(JSON.stringify(rows).includes('not-for-ui'), false)
})

test('contact projection keeps only the identifier and display fields', () => {
  const rows = contactRows([peer, { ...peer, peerUsername: null, peerId: 'other' }])
  assert.equal(rows[0].subtitle, peer.peerFingerprint)
  assert.equal(rows[1].title, peer.peerFingerprint)
  assert.equal(rows[1].subtitle, '')
  assert.equal(JSON.stringify(rows).includes('not-for-ui'), false)
})

const query = { term: 'friend', account: '', matches: [], self: false, link: null, loading: false,
  error: null, invalid: false, checking: false, discoverable: false, synced: false, canSearch: true, stage: '' }
const pending = { ...peer, lastMessageText: 'private'.repeat(1000), lastMessageAt: 0, accepted: false }

test('directory searches local names, groups and spaced digits, never pending messages or keys', () => {
  const conversations = [{ ...pending, peerId: 'unknown' }, { ...pending, accepted: true }]
  const rows = searchRows({ ...query, term: 'fri', invalid: true }, conversations, { target: peer },
    [{ groupId: 'target', name: 'Friends', members: ['not-for-ui'] }])
  assert.deepEqual(rows.map(r => r.kind), ['section', 'saved', 'room'])
  assert.doesNotMatch(JSON.stringify(rows), /unknown|private|not-for-ui/)
  assert.equal(searchRows({ ...query, term: '12 34', invalid: true }, conversations, {}, [])[1].id, 'target')
  assert.equal(searchRows({ ...query, term: 'private' }, conversations, {}, []).some(r => r.kind === 'saved'), false)
})

test('verified result and cached names stay distinct even if two people used the same handle', () => {
  const found = { peerId: 'other', fingerprint: '4321', username: 'friend', publicKeyBase64: 'not-for-ui' }
  const q = { ...query, matches: [found] }
  const rows = searchRows(q, [], { target: peer, other: { ...peer, peerId: 'other' } }, [])
  assert.deepEqual(rows.map(r => r.id), ['exact', 'other', 'local', 'target'])
  assert.doesNotMatch(JSON.stringify(rows), /not-for-ui/)
  assert.deepEqual(searchRows({ ...q, self: true, account: 'me' }, [], {}, []).map(r => r.id),
    ['account', 'status', 'accounts'])
})

test('search offers retry, offline help, opt-in and link preview without forwarding link content in rows', () => {
  const rows = patch => searchRows({ ...query, ...patch }, [], {}, [])
  assert.match(rows({})[0].title, /не проверено/)
  assert.equal(rows({ loading: true })[0].busy, true)
  assert.equal(rows({ error: 'Ошибка' })[1].id, 'retry')
  assert.equal(rows({})[1].id, 'internet')
  assert.deepEqual(rows({ discoverable: true, stage: 'offline' }).map(r => r.id),
    ['status', 'privacy', 'internet', 'network', 'qr'])
  const linkRows = rows({ link: 'valid', term: 'spiritchat://private-link' })
  assert.doesNotMatch(JSON.stringify(linkRows), /private-link/)
  assert.deepEqual(linkRows.map(r => r.id), ['inspect', 'qr'])
  assert.deepEqual(rows({ link: 'invalid' }).map(r => r.id), ['status', 'qr'])
})

test('only the requests screen gets bounded pending previews with a busy flag', () => {
  assert.deepEqual(requestRows([], null), [])
  const rows = requestRows([pending, { ...pending, peerId: 'next' }], 'target')
  assert.equal(rows[1].subtitle.length, 256)
  assert.deepEqual(rows.map(r => r.busy), [undefined, true, false])
  assert.doesNotMatch(JSON.stringify(rows), /not-for-ui/)
})
