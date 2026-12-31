import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatPage, pageSize, receipts } from '../utils/chatRows.ios.ts'

const today = new Date(2026, 0, 1, 0, 1)
const message = { text: 'Привет', localId: 'item', at: today.getTime(), outgoing: true, status: 'peerAccepted' }

test('a long chat starts at its tail and pages backwards without dropping the anchor', () => {
  const data = Array(50000).fill(message)
  const first = chatPage(data, null, () => '', today)
  assert.equal(first.rows.length, pageSize)
  assert.equal(first.offset, data.length - pageSize)
  assert.equal(first.byId.size, pageSize)
  const second = chatPage([...data, { ...message, localId: 'new' }], first.offset - pageSize, () => '', today)
  assert.equal(second.rows[pageSize].id, first.rows[0].id)
  assert.ok(second.newer)
  assert.equal(second.rows.length, 2 * pageSize)
  const latest = chatPage([...data, { ...message, localId: 'new' }], second.next, () => '', today)
  assert.equal(latest.rows.at(-1).id, '50000/new')
  assert.equal(latest.newer, false)
  assert.equal(chatPage([], 4700, () => '', today).offset, 0)
})

test('localized date separators respect midnight and year rollover', () => {
  const times = [new Date(2025, 0, 2), new Date(2025, 11, 31, 23, 58), today, today]
  const page = chatPage(times.map(d => ({ ...message, at: d.getTime() })), null, () => '', today)
  assert.deepEqual(page.rows.map(r => r.day), ['2 января 2025', 'Вчера', 'Сегодня', ''])
  assert.deepEqual(page.rows.map(r => r.time), ['00:00', '23:58', '00:01', '00:01'])
})

test('no account keys, queue reasons, sender names or original paths in display rows', () => {
  const history = ['image/jpeg', 'video/mp4', 'audio/mp4', 'application/pdf', 'missing'].map(mime => ({
    ...message, senderPeerId: 'private-sender', peerPublicKeyBase64: 'private-key', queueReason: 'private-reason',
    media: { mime, localPath: 'private-original', filename: 'private-path', durationMs: 125000 },
  }))
  const { rows } = chatPage(history, null, m => m.mime === 'missing' ? '' : 'file:///resolved', today)
  assert.deepEqual(rows.map(r => r.kind), ['photo', 'video', 'voice', 'file', 'missing'])
  assert.deepEqual(rows.map(r => r.preview), ['file:///resolved', 'file:///resolved', '', '', ''])
  assert.equal(rows[2].duration, '2:05')
  assert.equal(JSON.stringify(rows).includes('private-'), false)
})

test('only outgoing messages expose delivery status, never a read receipt', () => {
  const { rows } = chatPage([message, { ...message, outgoing: false }], null, () => '', today)
  assert.equal(rows[0].detail, 'Получено устройством')
  assert.match(receipts.peerAccepted[1], /прочтения неизвестен/)
  assert.equal(rows[1].detail, '')
  assert.equal(rows[1].status, '')
})

test('paging through 50,000 rows is bounded, reversible and does not skip messages', () => {
  const data = Array(50000).fill(message)
  const page = start => chatPage(data, start, () => '', today)
  let current = page(null)
  const found = new Set(current.byId.keys())
  while (current.offset > 0) {
    const previous = page(current.offset - pageSize)
    assert.equal(previous.rows[pageSize].id, current.rows[0].id)
    assert.ok(previous.rows.length <= pageSize * 2)
    for (const id of previous.byId.keys()) found.add(id)
    current = previous
  }
  assert.equal(found.size, data.length)
  while (current.newer) {
    const next = page(current.next)
    assert.equal(current.rows[pageSize].id, next.rows[0].id)
    current = next
  }
  assert.equal(current.rows.at(-1).id, '49999/item')
})
