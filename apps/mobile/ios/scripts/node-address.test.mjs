import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendNodeQr, entryPointStatus, volunteerAddresses } from '../utils/nodeAddress.ts'

const me = '12D3KooW' + 'a'.repeat(44)
const other = '12D3KooW' + 'b'.repeat(44)
const lan = '/ip4/192.168.11.4/tcp/41417/p2p/' + other
const quic = '/ip6/fd00::1/udp/41417/quic-v1/p2p/' + other

const wss = '/ip4/8.8.8.8/tcp/443/wss/p2p/' + other

test('node QR only edits the address draft and accepts each supported transport', () => {
  assert.equal(appendNodeQr('', wss, me), wss)
  assert.equal(appendNodeQr('', lan, me), lan)
  assert.equal(appendNodeQr(lan, quic, me), lan + '\n' + quic)
  assert.equal(appendNodeQr('', quic.replace('fd00', '2001'), me), quic.replace('fd00', '2001'))
})

test('node scan rejects contact links, multiple endpoints, self, duplicate and invalid hosts', () => {
  for (const input of [
    null, '', 4, [lan], lan + '\n', lan + '\n' + quic, 'spiritchat://contact/v1/' + other, 'https://test' + lan,
    lan + '/p2p-circuit', lan.replace(other, me), lan.replace(other, 'x'.repeat(600)),
    ...['0.0.0.0', '127.0.0.1', '169.254.12.1', '256.1.1.1', '10.1.2.03', '224.0.0.1'].map(ip => lan.replace('192.168.11.4', ip)),
    ...['::1', 'fd00:::1', 'fd00:12', 'fe80::1', 'ff01::1', '2001::2::1'].map(ip => quic.replace('fd00::1', ip)),
    lan.replace('41417', '0'), lan.replace('41417', '65536'), lan.replace('/tcp/', '/udp/'),
    quic.replace('/udp/', '/tcp/'), wss.replace('/tcp/', '/udp/'), wss.replace('wss', 'ws'),
  ]) assert.throws(() => appendNodeQr('', input, me))
  assert.throws(() => appendNodeQr(lan, lan, me), /уже/)
  assert.throws(() => appendNodeQr(Array(32).fill(quic).join('\n'), lan, me), /32/)
})

test('a volunteer can share only validated direct listeners with its own Peer ID', () => {
  const raw = lan.split('/p2p/')[0]
  const listeners = [raw, raw, '/ip4/127.0.0.1/tcp/1234', '/ip4/0.0.0.0/tcp/1',
    '/ip6/::1/tcp/2345', quic.split('/p2p/')[0], wss + '/p2p-circuit', lan]
  const routes = volunteerAddresses(listeners, other)
  assert.deepEqual(routes, [lan, quic])
  assert.deepEqual(volunteerAddresses(listeners, ''), [])
  for (const route of routes) assert.equal(appendNodeQr('', route, me), route)
})

test('entry point status counts distinct connected saved peers and ignores stale capabilities', () => {
  assert.deepEqual(entryPointStatus([lan, quic], [me, other], [other]), { total: 1, connected: 1, compatible: 1 })
  assert.deepEqual(entryPointStatus([lan], [me], [other]), { total: 1, connected: 0, compatible: 0 })
  assert.deepEqual(entryPointStatus([lan], [other], [me]), { total: 1, connected: 1, compatible: 0 })
})
