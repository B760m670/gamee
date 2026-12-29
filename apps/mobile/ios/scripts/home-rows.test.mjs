import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inboxRows, contactRows } from '../utils/homeRows.ts'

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
