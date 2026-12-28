import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { contactLink, invitationRoute, linkKey, linkRoute, publicKeyFromPath, relayAddress } from '../utils/contactLink.ts'

test('QR and pasted links preserve exactly the 32 public bytes', () => {
  for (let i = 0; i < 32; i++) {
    const { publicKey } = generateKeyPairSync('ed25519')
    const key = publicKey.export({ format: 'jwk' }).x
    const base64 = Buffer.from(key, 'base64url').toString('base64')
    const link = contactLink(base64)
    assert.equal(link, 'spiritchat://contact/v1/' + key)
    assert.equal(linkKey('  ' + link + '\n'), key)
    assert.equal(publicKeyFromPath(linkKey(link)), base64)
  }
})

test('old fingerprints, noncanonical keys and untrusted fields are rejected', () => {
  const link = contactLink(Buffer.alloc(32, 255).toString('base64'))
  for (const bad of [
    '', 'spiritchat://id/123456789012', 'https://example.org/' + link,
    link.replace('/v1/', '/v2/'), link.slice(0, -1), link.slice(0, -1) + 'x',
    link + '=', link + '/more', link + '?peerId=other', link + '#username',
  ]) assert.equal(linkKey(bad), null)
  for (const bad of [null, 1, [], ['abc'], '1234', 'A'.repeat(43) + '\n']) {
    assert.equal(publicKeyFromPath(bad), null)
  }
  assert.equal(contactLink(''), null)
})

test('internet invitations carry a relay route but no phone IP or alternate identity', () => {
  const key = Buffer.alloc(32, 123).toString('base64')
  const me = '12D3KooW' + 'a'.repeat(44)
  const relay = '12D3KooW' + 'b'.repeat(44)
  for (const prefix of ['/ip4/8.8.8.8/tcp/4001', '/ip4/8.8.8.8/tcp/443/wss', '/ip6/2606:4700:4700::1111/udp/4001/quic-v1']) {
    const path = prefix + '/p2p/' + relay + '/p2p-circuit'
    const addr = path + '/p2p/' + me
    const via = invitationRoute(['/ip4/192.168.1.23/tcp/9123',addr],me)
    assert.equal(relayAddress(via),path)
    const link = contactLink(key, via)
    assert.equal(linkRoute(link),via)
    assert.equal(publicKeyFromPath(linkKey(link)),key)
    assert.equal(invitationRoute([addr],relay),null)
    assert.equal(linkKey(link + '&user=x'),null)
    assert.equal(linkKey(link + '/p2p/' + me),null)
    assert.equal(linkKey(link + '?via=' + via),null)
  }
  const tail = '/p2p/' + relay + '/p2p-circuit/p2p/' + me
  const wss = '/ip4/8.8.8.8/tcp/443/wss' + tail
  assert.equal(invitationRoute(['/ip4/8.8.8.8/tcp/41417' + tail, wss], me), 'ip4-8.8.8.8-wss-443-' + relay)
  assert.equal(invitationRoute([wss.replace('/tcp/', '/udp/')], me), null)
  assert.equal(invitationRoute([wss.replace('/wss/', '/ws/')], me), null)
  assert.equal(linkRoute(contactLink(key)),null)
})

test('invitations reject loopback, LAN, metadata, reserved networks and malformed transports', () => {
  const suffix = '-tcp-4001-Qm' + 'A'.repeat(44)
  for (const bad of ['ip4-10.0.0.1','ip4-172.16.0.1','ip4-192.168.0.1','ip4-169.254.169.254',
    'ip4-127.0.0.1','ip4-100.64.1.2','ip4-198.18.0.1','ip4-0.0.0.0','ip4-01.02.03.04',
    'ip4-255.255.255.255','ip4-224.0.0.1','ip4-8.8.8.999','ip6-::1','ip6-::ffff:7f00:1',
    'ip6-fe80::1','ip6-fd00::1','ip6-2001:db8::1','dns4-localhost']) {
    assert.equal(relayAddress(bad+suffix),null)
  }
  for(const bad of ['tcp-0','udp-5000','quic-65536','tcp-5000/ws','tcp-+80','tcp-5000/p2p']) {
    assert.equal(relayAddress('ip4-8.8.8.8-'+bad+'-Qm'+'A'.repeat(44)),null)
  }
})
